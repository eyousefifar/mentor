import { createSource, findSourceByHash } from "../db/repositories/sources";
import { enqueueJob } from "../db/repositories/jobs";
import { eq } from "drizzle-orm";
import { mentors } from "../db/schema";
import { config } from "../config";
import { detectKind } from "./adapters";
import type { SourceKind } from "./types";
import {
  ensureUploadDir,
  sha256Hex,
  uploadPathFor,
  writeUpload,
} from "./uploads";

export class RegisterError extends Error {
  readonly code: "kind_unknown" | "no_content" | "mentor_not_found";

  constructor(code: RegisterError["code"], message: string) {
    super(message);
    this.name = "RegisterError";
    this.code = code;
  }
}

export interface RegisterSourceInput {
  db: import("../db/client").DbHandle;
  mentorId: string;
  bytes?: Uint8Array;
  fileName?: string;
  url?: string;
  title?: string;
  kind?: SourceKind;
  /** override for tests; defaults to config.uploadDir */
  uploadDir?: string;
}

export interface RegisterSourceResult {
  sourceId: string;
  jobId: string | null;
  /** true when an identical ready source already existed (docs/01 idempotency) */
  deduped: boolean;
  status: string;
}

/** docs/03 hard budget: wall time per source; breach -> checkpoint + partial. */
const DEFAULT_BUDGET = { maxWallMs: 30 * 60 * 1000 };

/**
 * Register a source for ingestion (docs/01 POST /sources): dedupe by
 * content hash, persist the upload bytes, enqueue one ingest job. The same
 * function serves the HTTP route and direct test/service callers.
 */
export async function registerSource(input: RegisterSourceInput): Promise<RegisterSourceResult> {
  const kind: SourceKind | null =
    input.kind ?? detectKind(input.fileName, input.bytes) ?? (input.url ? "web_article" : null);
  if (!kind) {
    throw new RegisterError("kind_unknown", "cannot determine source kind; pass kind explicitly");
  }
  if (!input.bytes && !input.url) {
    throw new RegisterError("no_content", "a source needs uploaded bytes or a url");
  }
  const { db } = input;
  const mentorExists = db.db
    .select({ id: mentors.id })
    .from(mentors)
    .where(eq(mentors.id, input.mentorId))
    .all()[0];
  if (!mentorExists) {
    throw new RegisterError("mentor_not_found", `mentor ${input.mentorId} does not exist`);
  }

  const contentHash = input.bytes ? sha256Hex(input.bytes) : null;
  const uploadDir = input.uploadDir ?? config.uploadDir;

  if (contentHash) {
    const existing = findSourceByHash(db, input.mentorId, kind, contentHash);
    if (existing) {
      if (existing.status === "ready") {
        return { sourceId: existing.id, jobId: null, deduped: true, status: existing.status };
      }
      // pending/partial/indexing/failed: reuse the row; the job resumes or
      // retries from checkpoint (docs/01: partial -> resume, failed -> retry).
      ensureUploadDir(uploadDir);
      const uploadPath = uploadPathFor(uploadDir, existing.id, kind);
      await writeUpload(uploadPath, input.bytes as Uint8Array);
      const job = enqueueJob(db, {
        type: "ingest_source",
        payload: { sourceId: existing.id, uploadPath },
        budget: DEFAULT_BUDGET,
      });
      return { sourceId: existing.id, jobId: job.id, deduped: false, status: existing.status };
    }
  }

  const source = createSource(db, {
    mentorId: input.mentorId,
    kind,
    title: input.title ?? input.fileName ?? input.url ?? null,
    url: input.url ?? null,
    contentHash,
  });

  let payload: Record<string, unknown>;
  if (input.bytes) {
    ensureUploadDir(uploadDir);
    const uploadPath = uploadPathFor(uploadDir, source.id, kind);
    await writeUpload(uploadPath, input.bytes);
    payload = { sourceId: source.id, uploadPath };
  } else {
    payload = { sourceId: source.id, url: input.url };
  }
  const job = enqueueJob(db, { type: "ingest_source", payload, budget: DEFAULT_BUDGET });
  return { sourceId: source.id, jobId: job.id, deduped: false, status: source.status };
}
