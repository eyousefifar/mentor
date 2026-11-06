import { createHash } from "node:crypto";
import { z } from "zod";
import { buildPassages } from "../../chunker/passages";
import { CHUNK_POLICY, type ChunkPolicy } from "../../chunker/policy";
import { parseSource } from "../../ingest/adapters";
import type { DbHandle } from "../../db/client";
import { replacePages } from "../../db/repositories/pages";
import {
  currentPassages,
  insertPassageBatch,
  passageId,
  setCurrentFlags,
  type PassageDraftRow,
} from "../../db/repositories/passages";
import { requeueJob, saveCheckpoint, type JobRow } from "../../db/repositories/jobs";
import { setSourceStatus, getSource, updateSourceIngestMeta } from "../../db/repositories/sources";
import type { SourceKind } from "../../ingest/types";
import type { JobHandlerResult } from "../queue";

export const ingestPayloadSchema = z.object({
  sourceId: z.string().min(1),
  /** saved upload file; either this or `url` must be present */
  uploadPath: z.string().min(1).optional(),
  url: z.string().optional(),
  batchSize: z.number().int().positive().max(500).default(50),
  /** policy override (tests / future reindex policies) */
  policy: z
    .object({
      version: z.string().min(1),
      targetTokens: z.number().int().positive().optional(),
      minTokens: z.number().int().nonnegative().optional(),
      softMaxTokens: z.number().int().positive().optional(),
      hardMaxTokens: z.number().int().positive().optional(),
      overlapRatio: z.number().min(0).max(0.5).optional(),
    })
    .optional(),
  /** reindex: rerun even when the stored row looks current */
  force: z.boolean().default(false),
});

export const ingestCheckpointSchema = z.object({
  stage: z.literal("passages"),
  nextBatchIndex: z.number().int().nonnegative(),
  stats: z.object({ total: z.number().int().nonnegative() }),
});

const jobBudgetSchema = z.object({ maxWallMs: z.number().int().positive() }).partial();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Test hook (docs/09 Phase 2 kill-and-resume gate): sleeps between passage
 * write batches so a parent process can SIGKILL the worker mid-ingest.
 * Never set in production; the e2e/chaos phases may formalize it.
 */
async function testBatchDelayHook(): Promise<void> {
  const raw = process.env.MENTOR_TEST_INGEST_DELAY_MS;
  const ms = raw ? Number(raw) : 0;
  if (Number.isFinite(ms) && ms > 0) await sleep(ms);
}

function resolvePolicy(override: z.infer<typeof ingestPayloadSchema>["policy"]): ChunkPolicy {
  if (!override) return CHUNK_POLICY;
  return {
    name: "chunk_policy",
    version: override.version,
    targetTokens: override.targetTokens ?? CHUNK_POLICY.targetTokens,
    minTokens: override.minTokens ?? CHUNK_POLICY.minTokens,
    softMaxTokens: override.softMaxTokens ?? CHUNK_POLICY.softMaxTokens,
    hardMaxTokens: override.hardMaxTokens ?? CHUNK_POLICY.hardMaxTokens,
    overlapRatio: override.overlapRatio ?? CHUNK_POLICY.overlapRatio,
  };
}

/**
 * Deterministic ingestion job (docs/01 data flow, docs/03 stages 1-2,8):
 * parse -> pages -> passages (checkpointed batches) -> finalize. Resume
 * continues from `checkpoint.next_batch_index`; passage ids are
 * deterministic so replayed batches upsert rather than duplicate.
 */
export async function runIngestJob(handle: DbHandle, job: JobRow): Promise<JobHandlerResult> {
  const payload = ingestPayloadSchema.parse(JSON.parse(job.payloadJson ?? "{}"));
  const source = getSource(handle, payload.sourceId);
  if (!source) throw new Error(`source ${payload.sourceId} not found`);
  const policy = resolvePolicy(payload.policy);

  let bytes: Uint8Array;
  if (payload.uploadPath) {
    bytes = await Bun.file(payload.uploadPath).bytes();
  } else if (payload.url) {
    // Live URL fetch for registered web articles (manual smoke path; the
    // committed-fixture gate never exercises the network).
    const response = await fetch(payload.url);
    if (!response.ok) throw new Error(`fetch ${payload.url} failed: ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
  } else {
    throw new Error("ingest payload has neither uploadPath nor url");
  }

  const hash = createHash("sha256").update(bytes).digest("hex");

  // Idempotency contract (docs/01): same content + ready + same policy is a
  // no-op; `partial` resumable sources re-run from their checkpoint.
  const isNoop =
    !payload.force &&
    source.contentHash === hash &&
    source.status === "ready" &&
    (source.policyVersion ?? "") === policy.version;
  if (isNoop) return { outcome: "done", noop: true };

  const version = source.contentHash && source.contentHash !== hash
    ? source.version + 1
    : source.version;

  const checkpoint = job.checkpointJson
    ? ingestCheckpointSchema.parse(JSON.parse(job.checkpointJson))
    : null;
  const budget = job.budgetJson ? jobBudgetSchema.parse(JSON.parse(job.budgetJson)) : {};
  const startedAt = Date.now();

  setSourceStatus(handle, source.id, "indexing");

  // Stage 1: parse (deterministic; re-parsing on resume is cheap and keeps
  // locators exact). Stage 2 output (passages) is pure over the doc.
  const doc = await parseSource(source.kind as SourceKind, bytes, {
    title: source.title ?? undefined,
  });
  replacePages(handle, source.id, doc.pages);
  const drafts = buildPassages(doc, { policy });

  // Lineage carry (docs/03 reindex policy): unchanged text regions keep the
  // lineage of the previous version's passage.
  const lineageByHash = new Map<string, string>(
    currentPassages(handle, source.id).map((row) => [row.hash ?? "", row.lineageId ?? row.id]),
  );

  // All ids for the final current-version set, computed up front so a
  // resumed attempt (which skips already-written batches) still finalizes
  // the complete flag set.
  const currentIds = drafts.map(
    (draft) =>
      passageId(source.id, version, policy.version, draft.charStart, draft.charEnd, draft.hash),
  );
  const batchSize = payload.batchSize;
  const startIndex =
    checkpoint && checkpoint.stage === "passages" && checkpoint.nextBatchIndex <= drafts.length
      ? checkpoint.nextBatchIndex
      : 0;

  for (let i = Math.min(startIndex, drafts.length); i < drafts.length; i += batchSize) {
    await testBatchDelayHook();
    const batch: PassageDraftRow[] = drafts.slice(i, i + batchSize).map((draft) => {
      const id = passageId(source.id, version, policy.version, draft.charStart, draft.charEnd, draft.hash);
      return {
        ...draft,
        id,
        sourceId: source.id,
        lineageId: lineageByHash.get(draft.hash) ?? id,
        policyVersion: policy.version,
        isCurrent: 1,
      };
    });
    insertPassageBatch(handle, batch);
    saveCheckpoint(handle, job.id, {
      stage: "passages",
      nextBatchIndex: Math.min(i + batchSize, drafts.length),
      stats: { total: drafts.length },
    });
    if (budget.maxWallMs !== undefined && Date.now() - startedAt > budget.maxWallMs) {
      // Hard budget (docs/03): checkpoint + partial, resumable, not failed.
      setSourceStatus(handle, source.id, "partial");
      requeueJob(handle, job.id);
      return { outcome: "requeued" };
    }
  }

  // Finalize: current flags, coverage-driven status, source metadata.
  setCurrentFlags(handle, source.id, currentIds);
  const status = drafts.length === 0 ? "failed" : doc.warnings.length > 0 ? "partial" : "ready";
  if (status === "failed") {
    updateSourceIngestMeta(handle, source.id, {
      contentHash: hash,
      policyVersion: policy.version,
      version,
      title: source.title ?? doc.title,
    });
    setSourceStatus(handle, source.id, "failed");
    throw new Error(
      `ingest produced no passages for ${source.id}` +
        (doc.warnings.length > 0 ? ` (warnings: ${doc.warnings.join(", ")})` : ""),
    );
  }

  updateSourceIngestMeta(handle, source.id, {
    contentHash: hash,
    policyVersion: policy.version,
    version,
    title: source.title ?? doc.title,
  });
  setSourceStatus(handle, source.id, status);
  saveCheckpoint(handle, job.id, null);
  return { outcome: "done", noop: false };
}
