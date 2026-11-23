import { createHash } from "node:crypto";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { buildPassages, type PassageDraft } from "../../chunker/passages";
import {
  CHUNK_POLICY,
  composePolicyVersion,
  type ChunkPolicy,
} from "../../chunker/policy";
import {
  buildKnuDrafts,
  mergeKnuDrafts,
  type KnuDraftContext,
} from "../../chunker/knus";
import { extractPassageBatch } from "../../chunker/extract-batch";
import { siblingsFromRows, type SiblingHit } from "../../chunker/siblings";
import { pageLineCounts, type PassageSpan } from "../../chunker/locate";
import { parseSource } from "../../ingest/adapters";
import type { SourceDoc, SourceKind } from "../../ingest/types";
import {
  CONTEXTUALIZE_EXTRACT_PROMPT_VERSION,
  type ContextualizeDocContext,
  type PromptPassage,
} from "../../prompts/contextualize-extract";
import { config } from "../../config";
import type { DbHandle } from "../../db/client";
import { mentors, passages } from "../../db/schema";
import { replacePages } from "../../db/repositories/pages";
import {
  currentKnus,
  applyResolvedRelations,
  factHash,
  markStaleKnus,
  upsertKnowledgeUnits,
  type KnuWriteRow,
  type RelatedEdge,
} from "../../db/repositories/knowledge-units";
import {
  hasVectors,
  listSourceVectors,
  pruneSourceVectors,
  upsertVectors,
} from "../../db/repositories/vectors";
import { embed } from "../../providers/embed";
import {
  BudgetTracker,
  reviveBudgetStats,
  resolveChunkerBudget,
  splitByInputBudget,
  tokensOf,
  type BudgetStats,
} from "../budget";
import { getJob, requeueJob, saveCheckpoint, type JobRow } from "../../db/repositories/jobs";
import {
  setSourceStatus,
  getSource,
  updateSourceIngestMeta,
} from "../../db/repositories/sources";
import {
  currentPassages,
  insertPassageBatch,
  passageId,
  setCurrentFlags,
  type PassageDraftRow,
} from "../../db/repositories/passages";
import type { JobHandlerResult } from "../queue";

export const ingestPayloadSchema = z.object({
  sourceId: z.string().min(1),
  /** saved upload file; either this or `url` must be present */
  uploadPath: z.string().min(1).optional(),
  url: z.string().optional(),
  batchSize: z.number().int().positive().max(500).default(50),
  /** stage 5 extraction batch size (docs/03: 8-12 passages per call) */
  extractionBatchSize: z.number().int().min(1).max(24).default(10),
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

/** Flat stats bag: totals plus the BudgetStats that ride the checkpoint. */
const statsSchema = z
  .object({
    total: z.number().int().nonnegative(),
    embedded: z.number().int().nonnegative(),
    cloudCostUsd: z.number().min(0),
    cloudCapped: z.boolean(),
    extractionRounds: z.number().int().nonnegative(),
    partialBatches: z.number().int().nonnegative(),
    unitsDropped: z.number().int().nonnegative(),
    knusCreated: z.number().int().nonnegative(),
    knusMergedExact: z.number().int().nonnegative(),
    knusMergedNear: z.number().int().nonnegative(),
    pendingRelated: z.array(
      z.object({
        knuId: z.string().min(1),
        passageId: z.string().min(1),
        rel: z.string().min(1),
      }),
    ),
  })
  .loose();

export const ingestCheckpointSchema = z.discriminatedUnion("stage", [
  z.object({ stage: z.literal("passages"), nextBatchIndex: z.number().int().nonnegative(), stats: statsSchema }),
  z.object({ stage: z.literal("embed"), nextBatchIndex: z.number().int().nonnegative(), stats: statsSchema }),
  z.object({ stage: z.literal("extract"), nextBatchIndex: z.number().int().nonnegative(), stats: statsSchema }),
  z.object({ stage: z.literal("project"), nextBatchIndex: z.number().int().nonnegative(), stats: statsSchema }),
]);

type IngestCheckpoint = z.infer<typeof ingestCheckpointSchema>;

const jobBudgetSchema = z
  .object({ maxWallMs: z.number().int().positive(), maxCloudCostUsd: z.number().min(0) })
  .partial();

function parseJobBudget(raw: string | null): { maxWallMs?: number; maxCloudCostUsd?: number } {
  if (!raw) return {};
  try {
    const parsed = jobBudgetSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/** docs/03 stage 3: 32-64 texts per embedding call. */
const EMBED_WINDOW = 32;

/**
 * One embed request at a time. The local MLX server handles a single batch;
 * a wider pool stacks timeouts on top of each other.
 */
function embedPoolSize(): number {
  return 1;
}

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

/** Checkpoint doc for the agentic stages: stage, cursor, flat stats bag. */
function checkpointDoc(
  stage: "embed" | "extract" | "project",
  nextBatchIndex: number,
  stats: BudgetStats,
  total: number,
): Record<string, unknown> {
  return { stage, nextBatchIndex, stats: { ...stats, total } };
}

/**
 * Full ingestion pipeline (docs/03 stages 1-8), checkpointed per batch and
 * per stage: parse -> passages -> embed -> sibling search + extract ->
 * project -> finalize. Resume continues from `checkpoint`; a wall-time
 * breach checkpoints, marks the source partial, and requeues (resumable,
 * never failed).
 */
/**
 * A thrown ingest leaves the source failed, or partial when a checkpoint
 * was saved (resume, not a stuck `indexing` row). `ready` is never downgraded.
 */
export function noteIngestFailure(handle: DbHandle, job: JobRow): void {
  let sourceId: string | null = null;
  try {
    const payload = JSON.parse(job.payloadJson ?? "{}") as { sourceId?: string };
    sourceId = typeof payload.sourceId === "string" ? payload.sourceId : null;
  } catch {
    return;
  }
  if (!sourceId) return;
  const source = getSource(handle, sourceId);
  // `failed` is explicit (no passages). A project checkpoint exists by then;
  // treating it as resumable would flip the row back to partial and loop.
  if (!source || source.status === "ready" || source.status === "failed") return;
  const current = getJob(handle, job.id);
  const resumable = Boolean(current?.checkpointJson ?? job.checkpointJson);
  setSourceStatus(handle, sourceId, resumable ? "partial" : "failed");
}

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

  // Idempotency contract (docs/01): same content + ready + same policy
  // composite (chunk + embed model + prompt) is a no-op; `partial`
  // resumable sources re-run from their checkpoint.
  const plannedPolicyVersion = composePolicyVersion(
    policy.version,
    config.models.embed,
    config.embedDim,
    CONTEXTUALIZE_EXTRACT_PROMPT_VERSION,
  );
  const isNoop =
    !payload.force &&
    source.contentHash === hash &&
    source.status === "ready" &&
    (source.policyVersion ?? "") === plannedPolicyVersion;
  if (isNoop) return { outcome: "done", noop: true };

  const version =
    source.contentHash && source.contentHash !== hash ? source.version + 1 : source.version;

  const checkpoint: IngestCheckpoint | null = job.checkpointJson
    ? (ingestCheckpointSchema.parse(JSON.parse(job.checkpointJson)) as IngestCheckpoint)
    : null;
  const budget = resolveChunkerBudget(parseJobBudget(job.budgetJson));
  const tracker = new BudgetTracker(budget, {
    stats: reviveBudgetStats(checkpoint?.stats),
  });
  const startedAt = Date.now();

  // A delete during fetch/parse must not recreate the row.
  if (!getSource(handle, source.id)) return { outcome: "done", noop: true };
  setSourceStatus(handle, source.id, "indexing");

  // Stage 1: parse (deterministic; re-parsing on resume is cheap and keeps
  // locators exact). Stage 2 output (passages) is pure over the doc.
  const doc = await parseSource(source.kind as SourceKind, bytes, {
    title: source.title ?? undefined,
  });
  if (!getSource(handle, source.id)) return { outcome: "done", noop: true };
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

  const checkpointIndex = (stage: IngestCheckpoint["stage"]): number =>
    checkpoint && checkpoint.stage === stage ? checkpoint.nextBatchIndex : 0;
  const wallBreached = (): boolean => Date.now() - startedAt > budget.maxWallMs;
  const suspend = (): JobHandlerResult => {
    // Hard budget (docs/03): checkpoint + partial, resumable, not failed.
    setSourceStatus(handle, source.id, "partial");
    requeueJob(handle, job.id);
    return { outcome: "requeued" };
  };

  // ---- stage 2: passages ------------------------------------------------
  if (!checkpoint || checkpoint.stage === "passages") {
    const batchSize = payload.batchSize;
    const startIndex = Math.min(checkpointIndex("passages"), drafts.length);
    for (let i = startIndex; i < drafts.length; i += batchSize) {
      await testBatchDelayHook();
      // Delete can land on this await. Later inserts would violate the source FK.
      if (!getSource(handle, source.id)) return { outcome: "done", noop: true };
      const batch: PassageDraftRow[] = drafts.slice(i, i + batchSize).map((draft) => {
        const id = passageId(
          source.id,
          version,
          policy.version,
          draft.charStart,
          draft.charEnd,
          draft.hash,
        );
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
        stats: { ...tracker.stats, total: drafts.length },
      });
      if (wallBreached()) return suspend();
    }
  }
  setCurrentFlags(handle, source.id, currentIds);

  const mentorName =
    handle.db
      .select({ name: mentors.name })
      .from(mentors)
      .where(eq(mentors.id, source.mentorId))
      .all()[0]?.name ?? "the mentor";
  const docContext: ContextualizeDocContext = {
    title: doc.title,
    mentorName,
    outlineLines: buildOutlineLines(drafts),
  };

  // ---- stage 3: embed passages ------------------------------------------
  if (!checkpoint || checkpoint.stage === "passages" || checkpoint.stage === "embed") {
    const embedOutcome = await runEmbedStage(handle, job, {
      sourceId: source.id,
      drafts,
      currentIds,
      tracker,
      startWindow: checkpointIndex("embed"),
      isWallBreached: wallBreached,
    });
    if (embedOutcome === "wall") return suspend();
    if (!getSource(handle, source.id)) return { outcome: "done", noop: true };
  }

  // ---- stages 4-6: sibling search + extract + merge ----------------------
  if (!checkpoint || checkpoint.stage === "passages" || checkpoint.stage === "embed" || checkpoint.stage === "extract") {
    const extractOutcome = await runExtractStage(handle, job, {
      sourceId: source.id,
      doc,
      docContext,
      drafts,
      currentIds,
      tracker,
      batchSize: payload.extractionBatchSize,
      startBatch: checkpointIndex("extract"),
      checkpoint: (next) =>
        saveCheckpoint(handle, job.id, checkpointDoc("extract", next, tracker.stats, drafts.length)),
      isWallBreached: wallBreached,
    });
    if (extractOutcome === "wall") return suspend();
    if (!getSource(handle, source.id)) return { outcome: "done", noop: true };
  }

  // ---- stage 7: project KNU vectors; retire stale rows -------------------
  markStaleKnus(handle, source.id, new Set(currentIds));
  await runProjectStage(handle, { sourceId: source.id, tracker });
  if (!getSource(handle, source.id)) return { outcome: "done", noop: true };
  saveCheckpoint(handle, job.id, checkpointDoc("project", 1, tracker.stats, drafts.length));

  // ---- stage 8: finalize -------------------------------------------------
  setCurrentFlags(handle, source.id, currentIds);
  resolvePendingRelations(handle, source.id, tracker.stats.pendingRelated);

  const status =
    drafts.length === 0
      ? "failed"
      : doc.warnings.length > 0 || tracker.stats.partialBatches > 0
        ? "partial"
        : "ready";
  if (status === "failed") {
    updateSourceIngestMeta(handle, source.id, {
      contentHash: hash,
      policyVersion: plannedPolicyVersion,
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
    policyVersion: plannedPolicyVersion,
    version,
    title: source.title ?? doc.title,
  });
  setSourceStatus(handle, source.id, status);
  saveCheckpoint(handle, job.id, null);
  return { outcome: "done", noop: false };
}

/**
 * Embed stage (docs/03 stage 3): windows of EMBED_WINDOW passages per call,
 * pooled min(cores-2, 4) wide, checkpointed at the contiguous watermark.
 * Unchanged passages (already projected) skip re-embedding (docs/03).
 */
async function runEmbedStage(
  handle: DbHandle,
  job: JobRow,
  ctx: {
    sourceId: string;
    drafts: PassageDraft[];
    currentIds: string[];
    tracker: BudgetTracker;
    startWindow: number;
    isWallBreached: () => boolean;
  },
): Promise<"ok" | "wall"> {
  const have = hasVectors(handle, "passage", ctx.currentIds, config.embedDim);
  const missing = ctx.drafts
    .map((draft, index) => ({ draft, id: ctx.currentIds[index] }))
    .filter((item) => !have.has(item.id));
  if (missing.length === 0) return "ok";

  const windows: { id: string; text: string }[][] = [];
  for (let i = 0; i < missing.length; i += EMBED_WINDOW) {
    windows.push(
      missing
        .slice(i, i + EMBED_WINDOW)
        .map((item) => ({ id: item.id, text: item.draft.text })),
    );
  }

  // Resume is "ids still missing", not an index into a previous window list.
  // A stale nextBatchIndex would skip the tail and still let the source go ready.
  const startWindow = 0;
  const pool = embedPoolSize();
  let cursor = startWindow;
  const completed = new Set<number>();
  let breached = false;

  const runWindow = async (index: number): Promise<void> => {
    const window = windows[index];
    const result = await embed({
      db: handle,
      role: "document",
      texts: window.map((item) => item.text),
    });
    if (!getSource(handle, ctx.sourceId)) return;
    upsertVectors(
      handle,
      "passage",
      window.map((item, position) => ({
        id: item.id,
        sourceId: ctx.sourceId,
        vector: result.vectors[position],
      })),
      result.dim,
    );
    ctx.tracker.stats.embedded += window.length;
    completed.add(index);
    // Contiguous watermark from the stage start: a resume never skips an
    // unfinished window, even when windows settle out of order.
    let watermark = startWindow;
    while (completed.has(watermark)) watermark += 1;
    saveCheckpoint(handle, job.id, {
      stage: "embed",
      nextBatchIndex: watermark,
      stats: { ...ctx.tracker.stats, total: ctx.drafts.length },
    });
  };

  const worker = async (): Promise<void> => {
    for (;;) {
      if (breached) return;
      const index = cursor;
      if (index >= windows.length) return;
      cursor += 1;
      await runWindow(index);
      if (ctx.isWallBreached()) breached = true;
    }
  };
  await Promise.all(Array.from({ length: Math.min(pool, windows.length - startWindow) }, worker));

  return breached ? "wall" : "ok";
}

/**
 * Extraction stage (docs/03 stages 4-6): per batch of passages - sibling
 * KNN over the current version only, one contextualize+extract call,
 * then merge/dedup writes against same-source KNUs.
 */
async function runExtractStage(
  handle: DbHandle,
  job: JobRow,
  ctx: {
    sourceId: string;
    doc: SourceDoc;
    docContext: ContextualizeDocContext;
    drafts: PassageDraft[];
    currentIds: string[];
    tracker: BudgetTracker;
    batchSize: number;
    startBatch: number;
    checkpoint: (nextBatchIndex: number) => void;
    isWallBreached: () => boolean;
  },
): Promise<"ok" | "wall"> {
  if (ctx.drafts.length === 0) return "ok";

  const items = ctx.drafts
    .map((draft, index) => ({ draft, id: ctx.currentIds[index] }))
    .filter((item) => item.draft.text.trim().length > 0);

  const spanById = new Map<string, PassageSpan>(
    items.map(({ draft, id }) => [
      id,
      {
        pageFrom: draft.pageFrom,
        lineFrom: draft.lineFrom,
        pageTo: draft.pageTo,
        lineTo: draft.lineTo,
        charStart: draft.charStart,
        charEnd: draft.charEnd,
      },
    ]),
  );
  const lineCounts = pageLineCounts(ctx.doc.pages);

  // Sibling search is same-source and current-version only. Retired rows
  // keep their vectors until project-time prune, so an unfiltered list
  // spends the neighbor budget on the previous version during a reindex.
  const currentIdSet = new Set(ctx.currentIds);
  const vectorRows = listSourceVectors(handle, "passage", ctx.sourceId).filter((row) =>
    currentIdSet.has(row.id),
  );
  const vectorById = new Map(vectorRows.map((row) => [row.id, row.vector]));
  const textById = new Map(
    handle.db
      .select({ id: passages.id, text: passages.text })
      .from(passages)
      .where(and(eq(passages.sourceId, ctx.sourceId), eq(passages.isCurrent, 1)))
      .all()
      .map((row) => [row.id, row.text] as const),
  );
  const siblingRows = vectorRows.map((row) => ({
    id: row.id,
    vector: row.vector,
    text: textById.get(row.id) ?? "",
  }));

  // Prior KNUs of this source (evidence accumulates across batches/runs).
  const prior: KnuWriteRow[] = currentKnus(handle, ctx.sourceId).map(rowToWrite);

  const batches: typeof items[] = [];
  for (let i = 0; i < items.length; i += ctx.batchSize) {
    batches.push(items.slice(i, i + ctx.batchSize));
  }

  for (let b = Math.min(ctx.startBatch, batches.length); b < batches.length; b++) {
    const batch = batches[b];

    // Input-token budget (docs/03): a batch whose estimated prompt exceeds
    // the per-run cap splits in half until every group fits (approximate
    // linear estimate over the batch's own text; scaffolding is shared).
    const fullTokens = tokensOf(
      batch.map(({ draft }) => draft.text).join("\n") +
        "\n" +
        ctx.docContext.outlineLines.join("\n"),
    );
    const groups = splitByInputBudget(
      batch,
      (group) => Math.ceil((fullTokens * group.length) / Math.max(1, batch.length)),
      ctx.tracker.budget.maxInputTokensPerRun,
    );

    for (const group of groups) {
      const promptPassages: PromptPassage[] = group.map(({ draft, id }) => {
        const vector = vectorById.get(id);
        const siblings: SiblingHit[] = vector
          ? siblingsFromRows(siblingRows, {
              excludeId: id,
              vector,
              k: ctx.tracker.budget.siblingSearchesPerPassage,
            })
          : [];
        return {
          id,
          nodePath: draft.nodePath,
          pageFrom: draft.pageFrom,
          lineFrom: draft.lineFrom,
          pageTo: draft.pageTo,
          lineTo: draft.lineTo,
          text: draft.text,
          siblings: siblings.map((sibling) => ({
            passageId: sibling.passageId,
            score: sibling.score,
            snippet: sibling.snippet,
          })),
        };
      });

      const outcome = await extractPassageBatch({
        db: handle,
        doc: ctx.docContext,
        passages: promptPassages,
        batchKey: b,
        maxOutputTokens: ctx.tracker.budget.maxOutputTokensPerRun,
        budget: ctx.tracker,
      });
      if (!getSource(handle, ctx.sourceId)) return "ok";

      if (outcome.cloudCapped) ctx.tracker.stats.cloudCapped = true;
      if (!outcome.output) {
        // Every round failed: the batch contributes nothing and is partial.
        if (outcome.rounds > 0) ctx.tracker.markPartialBatch();
        continue;
      }
      if (outcome.assessment.usable.length === 0) continue; // nothing writable

      const draftCtx: KnuDraftContext = {
        sourceId: ctx.sourceId,
        model: outcome.model,
        promptVersion: CONTEXTUALIZE_EXTRACT_PROMPT_VERSION,
        usage: outcome.usage,
        spanById,
        pageLineCounts: lineCounts,
        contextByPassage: new Map(
          outcome.output.contexts.map((entry) => [entry.passage_id, entry.context]),
        ),
      };
      const { drafts: knuDrafts, droppedUnknown } = buildKnuDrafts(
        outcome.assessment.usable,
        draftCtx,
      );
      ctx.tracker.stats.unitsDropped += droppedUnknown;
      if (outcome.partial) ctx.tracker.markPartialBatch();

      // Near-dup vectors: facts of this batch plus prior KNUs (cache hits
      // for anything seen before; docs/03 stage 6 cosine >= 0.92).
      const factByHash = new Map<string, string>();
      for (const draft of knuDrafts) factByHash.set(draft.hash, draft.fact);
      for (const row of prior) factByHash.set(row.hash, row.fact);
      const vectorsByHash = await vectorsForFacts(handle, factByHash);
      if (!getSource(handle, ctx.sourceId)) return "ok";

      const plan = mergeKnuDrafts(knuDrafts, prior, draftCtx, { vectorsByHash });
      upsertKnowledgeUnits(handle, plan.upserts);
      ctx.tracker.stats.knusCreated += plan.created;
      ctx.tracker.stats.knusMergedExact += plan.mergedExact;
      ctx.tracker.stats.knusMergedNear += plan.mergedNear;
      ctx.tracker.stats.pendingRelated.push(...plan.pendingRelated);

      // In-memory prior mirrors the writes for the next batch.
      for (const upsert of plan.upserts) {
        const index = prior.findIndex((row) => row.id === upsert.id);
        if (index >= 0) prior[index] = upsert;
        else prior.push(upsert);
      }
    }

    ctx.checkpoint(b + 1);
    if (ctx.isWallBreached()) return "wall";
  }
  return "ok";
}

/**
 * Stage 7 (docs/03): embed current KNU facts into knu projections (skipping
 * rows already projected) and prune vectors of retired passages/KNUs. FTS is
 * trigger-maintained over passage upserts (src/db/projections.ts), so the
 * keyword projection is already current here.
 */
async function runProjectStage(
  handle: DbHandle,
  ctx: { sourceId: string; tracker: BudgetTracker },
): Promise<void> {
  const knus = currentKnus(handle, ctx.sourceId);
  const have = hasVectors(
    handle,
    "knu",
    knus.map((knu) => knu.id),
    config.embedDim,
  );
  const missing = knus.filter((knu) => !have.has(knu.id));
  for (let i = 0; i < missing.length; i += EMBED_WINDOW) {
    const window = missing.slice(i, i + EMBED_WINDOW);
    const result = await embed({
      db: handle,
      role: "document",
      texts: window.map((knu) => knu.fact),
    });
    if (!getSource(handle, ctx.sourceId)) return;
    upsertVectors(
      handle,
      "knu",
      window.map((knu, position) => ({
        id: knu.id,
        sourceId: ctx.sourceId,
        vector: result.vectors[position],
      })),
      result.dim,
    );
    ctx.tracker.stats.embedded += window.length;
  }
  // Retired passages (superseded by a reindex) lose their projection rows.
  const keepPassages = new Set(
    handle.db
      .select({ id: passages.id, isCurrent: passages.isCurrent })
      .from(passages)
      .where(eq(passages.sourceId, ctx.sourceId))
      .all()
      .filter((row) => row.isCurrent === 1)
      .map((row) => row.id),
  );
  pruneSourceVectors(handle, "passage", ctx.sourceId, keepPassages);
  const keepKnus = new Set(knus.map((knu) => knu.id));
  pruneSourceVectors(handle, "knu", ctx.sourceId, keepKnus);
}

/**
 * Fact embeddings keyed by normalized-fact hash, for near-dup merging.
 * Embedding input is the raw fact text (documents are raw, ANCHOR 7); the
 * cache makes repeats (prior KNUs, resumed runs) free.
 */
async function vectorsForFacts(
  handle: DbHandle,
  factByHash: Map<string, string>,
): Promise<Map<string, number[]>> {
  const hashes = [...factByHash.keys()];
  if (hashes.length === 0) return new Map();
  const result = await embed({
    db: handle,
    role: "document",
    texts: hashes.map((hash2) => factByHash.get(hash2) as string),
  });
  const map = new Map<string, number[]>();
  hashes.forEach((hash2, index) => map.set(hash2, result.vectors[index]));
  return map;
}

type KnuTableRow = Awaited<ReturnType<typeof currentKnus>>[number];

function rowToWrite(row: KnuTableRow): KnuWriteRow {
  return {
    id: row.id,
    sourceId: row.sourceId,
    passageIds: parseJson(row.passageIds, [] as string[]),
    fact: row.fact,
    summary: row.summary,
    keywords: parseJson(row.keywords, [] as string[]),
    entities: parseJson(row.entities, [] as string[]),
    locators: parseJson(row.locators, [] as unknown[]),
    related: parseJson(row.related, [] as RelatedEdge[]),
    model: row.model ?? "",
    promptVersion: row.promptVersion ?? "",
    usage: parseJson(row.usage, { in: 0, out: 0 } as { in: number; out: number }),
    hash: row.hash ?? factHash(row.fact),
  };
}

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/**
 * Passage-level relation edges from extraction become KNU-level edges at
 * finalize (docs/01 related shape): each edge targets the first current KNU
 * that cites the referenced passage. Edges to unknown passages are dropped.
 */
function resolvePendingRelations(
  handle: DbHandle,
  sourceId: string,
  pending: { knuId: string; passageId: string; rel: string }[],
): number {
  if (pending.length === 0) return 0;
  const knus = currentKnus(handle, sourceId);
  const knuIdsByPassage = new Map<string, string[]>();
  for (const knu of knus) {
    for (const pid of parseJson<string[]>(knu.passageIds, [])) {
      const list = knuIdsByPassage.get(pid) ?? [];
      list.push(knu.id);
      knuIdsByPassage.set(pid, list);
    }
  }
  const updates = new Map<string, RelatedEdge[]>();
  let resolved = 0;
  for (const edge of pending) {
    const target = (knuIdsByPassage.get(edge.passageId) ?? []).find(
      (knuId) => knuId !== edge.knuId,
    );
    if (!target) continue;
    const list = updates.get(edge.knuId) ?? [];
    list.push({ knu_id: target, rel: edge.rel, note: null });
    updates.set(edge.knuId, list);
    resolved += 1;
  }
  applyResolvedRelations(
    handle,
    [...updates].map(([knuId, edges]) => ({ knuId, edges })),
  );
  return resolved;
}

/** Outline for the extraction prompt: heading paths with page ranges. */
function buildOutlineLines(drafts: PassageDraft[]): string[] {
  const sections = new Map<string, { first: number; last: number }>();
  for (const draft of drafts) {
    const heading = headingPrefixOf(draft.nodePath);
    const entry = sections.get(heading);
    if (!entry) {
      sections.set(heading, { first: draft.pageFrom, last: draft.pageTo });
      continue;
    }
    entry.first = Math.min(entry.first, draft.pageFrom);
    entry.last = Math.max(entry.last, draft.pageTo);
  }
  return [...sections].map(
    ([heading, range]) => `${heading}  (pages ${range.first}-${range.last})`,
  );
}

/** "h1[1]/h2[1]/p[3-4]" -> "h1[1]/h2[1]"; bare structural paths pass through. */
function headingPrefixOf(nodePath: string): string {
  const index = nodePath.lastIndexOf("/");
  if (index === -1) return nodePath;
  const last = nodePath.slice(index + 1);
  if (/^(p|cue)\[/.test(last)) return nodePath.slice(0, index);
  return nodePath;
}
