import { eq } from "drizzle-orm";
import { enqueueJob } from "../../db/repositories/jobs";
import { knowledgeUnits, pages, passages, sources } from "../../db/schema";
import { drainJobs } from "../../jobs/queue";
import { registerSource } from "../../ingest/register";
import { detectKind } from "../../ingest/adapters";
import { existingUploadPath, uploadPathFor } from "../../ingest/uploads";
import { readFixture, type TestDb } from "../../test-support";
import type { EvalScores } from "../record";

/**
 * Idempotency suite (docs/08, binary): ingest the same file twice -> 0 new
 * truth rows; reindex with an unchanged content hash -> the handler reports
 * a no-op. Truth-row counts (sources/pages/passages/KNUs/jobs) are the
 * receipt.
 */

export interface IdempotencyScores extends EvalScores {
  suite: "idempotency";
  checks: { name: string; pass: boolean; detail: string }[];
  passed: number;
  total: number;
  ratio: number;
}

interface RowCounts {
  sources: number;
  pages: number;
  passages: number;
  knus: number;
  jobs: number;
}

function rowCounts(db: TestDb): RowCounts {
  return {
    sources: db.handle.db.select().from(sources).all().length,
    pages: db.handle.db.select().from(pages).all().length,
    passages: db.handle.db.select().from(passages).all().length,
    knus: db.handle.db.select().from(knowledgeUnits).all().length,
    jobs: (db.handle.sqlite.query("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n,
  };
}

function sameRows(a: RowCounts, b: RowCounts): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export async function runIdempotencySuite(
  db: TestDb,
  notesFixtureSourceId: string,
): Promise<IdempotencyScores> {
  const checks: { name: string; pass: boolean; detail: string }[] = [];
  const record = (name: string, pass: boolean, detail: string): void => {
    checks.push({ name, pass, detail: pass ? "" : detail });
  };

  // ---- re-ingest of identical bytes is a full no-op. ----
  const before = rowCounts(db);
  const bytes = await readFixture("notes.md");
  const again = await registerSource({
    db: db.handle,
    mentorId: "m_sun",
    bytes,
    fileName: "notes.md",
    uploadDir: db.uploadDir,
  });
  const afterRegister = rowCounts(db);
  record(
    "same_file_registers_deduped",
    again.deduped === true && again.jobId === null,
    `duplicate register was not a dedupe no-op (deduped=${again.deduped}, jobId=${again.jobId})`,
  );
  const afterAll = rowCounts(db);
  record(
    "same_file_zero_new_truth_rows",
    sameRows(afterRegister, before) && sameRows(afterAll, before),
    `truth rows changed on duplicate ingest: ${JSON.stringify(before)} -> ${JSON.stringify(afterAll)}`,
  );

  // ---- reindex with unchanged hash: handler reports noop, no new rows. ----
  const source = db.handle.db
    .select()
    .from(sources)
    .where(eq(sources.id, notesFixtureSourceId))
    .all()[0];
  if (!source) throw new Error(`idempotency fixture source ${notesFixtureSourceId} missing`);
  const kind = detectKind("notes.md", bytes) ?? "markdown";
  const uploadPath =
    existingUploadPath(db.uploadDir, notesFixtureSourceId, kind) ??
    uploadPathFor(db.uploadDir, notesFixtureSourceId, kind);
  const job = enqueueJob(db.handle, {
    type: "ingest_source",
    payload: { sourceId: notesFixtureSourceId, uploadPath },
    budget: { maxWallMs: 30 * 60 * 1000 },
  });
  const beforeReindex = rowCounts(db);
  const summary = await drainJobs(db.handle);
  const processed = summary.processed.find((entry) => entry.jobId === job.id);
  const afterReindex = rowCounts(db);
  record(
    "reindex_unchanged_hash_noop",
    processed?.state === "done" && processed?.noop === true,
    `reindex job was not a noop (state=${processed?.state}, noop=${String(processed?.noop)})`,
  );
  record(
    "reindex_zero_new_truth_rows",
    sameRows(beforeReindex, afterReindex),
    `truth rows changed on unchanged-hash reindex: ${JSON.stringify(beforeReindex)} -> ${JSON.stringify(afterReindex)}`,
  );

  const passed = checks.filter((check) => check.pass).length;
  return {
    suite: "idempotency",
    checks,
    passed,
    total: checks.length,
    ratio: checks.length === 0 ? 0 : passed / checks.length,
  };
}
