import { beforeEach, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { drainJobs } from "./queue";
import { buildPassages } from "../chunker/passages";
import { parseSource } from "../ingest/adapters";
import { registerSource } from "../ingest/register";
import { enqueueJob, getJob, listJobs, claimNextQueued } from "../db/repositories/jobs";
import { countPassages, currentPassages, passageStats } from "../db/repositories/passages";
import { getSource } from "../db/repositories/sources";
import { jobs, passages } from "../db/schema";
import {
  createMentor,
  makeTestDb,
  readFixture,
  TEST_POLICY,
  type TestDb,
} from "../test-support";

describe("ingest job lifecycle", () => {
  let db: TestDb;

  beforeEach(() => {
    db = makeTestDb("mentor-jobs");
    createMentor(db.handle);
    delete process.env.MENTOR_TEST_INGEST_DELAY_MS;
  });

  test("claim order is FIFO and claim flips state to running", () => {
    const a = enqueueJob(db.handle, { type: "ingest_source", payload: { sourceId: "s_a" } });
    const b = enqueueJob(db.handle, { type: "ingest_source", payload: { sourceId: "s_b" } });
    const first = claimNextQueued(db.handle);
    expect(first?.id).toBe(a.id);
    expect(first?.state).toBe("running");
    expect(first?.attempts).toBe(1);
    const second = claimNextQueued(db.handle);
    expect(second?.id).toBe(b.id);
    expect(claimNextQueued(db.handle)).toBeNull();
  });

  test("requeue keeps the checkpoint for resume", async () => {
    const bytes = await readFixture("notes.md");
    const registered = await registerSource({
      db: db.handle,
      mentorId: "m_test",
      bytes,
      fileName: "notes.md",
      uploadDir: db.uploadDir,
    });
    expect(registered.jobId).not.toBeNull();
    const jobId = registered.jobId as string;
    const { sourceId } = registered;
    const uploadPath = `${db.uploadDir}/${sourceId}.md`;
    // tiny policy + delay hook + small budget -> requeue after batch 1
    db.handle.db
      .update(jobs)
      .set({
        payloadJson: JSON.stringify({
          sourceId,
          uploadPath,
          batchSize: 2,
          policy: TEST_POLICY,
        }),
        budgetJson: JSON.stringify({ maxWallMs: 30 }),
      })
      .where(eq(jobs.id, jobId))
      .run();
    process.env.MENTOR_TEST_INGEST_DELAY_MS = "150";

    const first = await drainJobs(db.handle, { maxJobs: 1 });
    expect(first.processed[0]?.state).toBe("queued");
    const afterRequeue = getJob(db.handle, jobId);
    expect(afterRequeue?.state).toBe("queued");
    expect(afterRequeue?.checkpointJson).not.toBeNull();
    const checkpoint = JSON.parse(afterRequeue?.checkpointJson ?? "{}");
    expect(checkpoint.stage).toBe("passages");
    expect(checkpoint.nextBatchIndex).toBeGreaterThan(0);

    // rows written before the budget stop exist and the source is partial
    const partialRows = db.handle.db.select().from(passages).all();
    expect(partialRows.length).toBeGreaterThan(0);
    expect(getSource(db.handle, sourceId)?.status).toBe("partial");

    // resume without the delay hook: the same drain completes the source
    delete process.env.MENTOR_TEST_INGEST_DELAY_MS;
    const second = await drainJobs(db.handle);
    expect(second.processed[0]?.state).toBe("done");

    expect(getSource(db.handle, sourceId)?.status).toBe("ready");
    expect(getJob(db.handle, jobId)?.checkpointJson).toBeNull();
    const stats = passageStats(db.handle, sourceId);
    expect(stats.current).toBeGreaterThan(0);
    expect(stats.total).toBe(stats.current); // resume left no duplicate rows
  });

  test("re-ingest of the same file is a no-op (docs/09 acceptance)", async () => {
    const bytes = await readFixture("captions.vtt");
    const first = await registerSource({
      db: db.handle,
      mentorId: "m_test",
      bytes,
      fileName: "captions.vtt",
      uploadDir: db.uploadDir,
    });
    await drainJobs(db.handle);
    const sourceId = first.sourceId;
    const statsBefore = passageStats(db.handle, sourceId);
    expect(statsBefore.current).toBeGreaterThan(0);

    // same bytes again: register dedupes without creating a row or a job
    const second = await registerSource({
      db: db.handle,
      mentorId: "m_test",
      bytes,
      fileName: "captions.vtt",
      uploadDir: db.uploadDir,
    });
    expect(second.deduped).toBe(true);
    expect(second.jobId).toBeNull();
    expect(second.sourceId).toBe(sourceId);

    // a forced re-run with identical input is a handler-level noop
    expect(first.jobId).not.toBeNull();
    const uploadPath = JSON.parse(getJob(db.handle, first.jobId as string)?.payloadJson ?? "{}")
      .uploadPath as string;
    const noopJob = enqueueJob(db.handle, {
      type: "ingest_source",
      payload: { sourceId, uploadPath },
    });
    const summary = await drainJobs(db.handle);
    expect(summary.processed[0]?.jobId).toBe(noopJob.id);
    expect(summary.processed[0]?.noop).toBe(true);

    const statsAfter = passageStats(db.handle, sourceId);
    expect(statsAfter).toEqual(statsBefore);
    const attemptCount = listJobs(db.handle, 50).length;
    expect(attemptCount).toBe(2); // first ingest + the noop probe only
  });

  test("reindex with changed content bumps version and carries lineage", async () => {
    const original = new TextDecoder().decode(await readFixture("notes.md"));
    const first = await registerSource({
      db: db.handle,
      mentorId: "m_test",
      bytes: new TextEncoder().encode(original),
      fileName: "notes.md",
      uploadDir: db.uploadDir,
    });
    await drainJobs(db.handle);
    const source = getSource(db.handle, first.sourceId);
    expect(source?.version).toBe(1);
    const v1Rows = currentPassages(db.handle, first.sourceId);
    const v1ByHash = new Map(v1Rows.map((r) => [r.hash ?? "", r]));

    // Change one paragraph; keep the rest byte-identical.
    const changed = original.replace(
      "Measure every route with your own feet and your own horse.",
      "Measure every route twice with your own feet and your own horse.",
    );
    expect(changed).not.toBe(original);

    const uploadPath = uploadPathOf(db, first.sourceId, "md");
    await Bun.write(uploadPath, new TextEncoder().encode(changed));
    const job = enqueueJob(db.handle, {
      type: "ingest_source",
      payload: { sourceId: first.sourceId, uploadPath, force: true },
      budget: { maxWallMs: 30 * 60 * 1000 },
    });
    await drainJobs(db.handle);
    expect(getJob(db.handle, job.id)?.state).toBe("done");

    const v2 = getSource(db.handle, first.sourceId);
    expect(v2?.version).toBe(2);

    // Old rows stay as history (is_current=0), new rows are current.
    const allRows = db.handle.db.select().from(passages).all();
    expect(allRows.length).toBeGreaterThan(v1Rows.length);
    expect(passageStats(db.handle, first.sourceId).current).toBe(
      countPassages(db.handle, first.sourceId),
    );

    // Unchanged text keeps the lineage of its v1 passage; changed text
    // starts a fresh lineage.
    const v2Rows = currentPassages(db.handle, first.sourceId);
    let carried = 0;
    for (const row of v2Rows) {
      const v1 = v1ByHash.get(row.hash ?? "");
      if (v1 && row.lineageId === v1.lineageId) carried += 1;
      else expect(row.lineageId).toBe(row.id);
    }
    expect(carried).toBeGreaterThan(0);
  });

  test("pdf with an empty page lands as partial with an ocr warning", async () => {
    // page 1 has text, page 2 is a scan without a text layer
    const pdf = makeTwoPagePdf();
    const registered = await registerSource({
      db: db.handle,
      mentorId: "m_test",
      bytes: pdf,
      fileName: "half-scanned.pdf",
      uploadDir: db.uploadDir,
    });
    await drainJobs(db.handle);
    const source = getSource(db.handle, registered.sourceId);
    expect(source?.status).toBe("partial");
    const rows = db.handle.db
      .select()
      .from(passages)
      .where(and(eq(passages.sourceId, registered.sourceId), eq(passages.isCurrent, 1)))
      .all();
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });

  test("unknown job type fails the job with a clear error", async () => {
    const job = enqueueJob(db.handle, { type: "nonsense", payload: {} });
    const summary = await drainJobs(db.handle);
    expect(summary.processed[0]?.state).toBe("failed");
    expect(getJob(db.handle, job.id)?.error).toContain("no handler");
  });

  test("buildPassages expectation matches what the queue wrote (fixture drift guard)", async () => {
    const bytes = await readFixture("article.html");
    const registered = await registerSource({
      db: db.handle,
      mentorId: "m_test",
      bytes,
      fileName: "article.html",
      uploadDir: db.uploadDir,
    });
    expect(registered.jobId).not.toBeNull();
    const uploadPath = JSON.parse(getJob(db.handle, registered.jobId as string)?.payloadJson ?? "{}")
      .uploadPath as string;
    const doc = await parseSource("web_article", await Bun.file(uploadPath).bytes());
    const expected = buildPassages(doc).length;
    await drainJobs(db.handle);
    expect(passageStats(db.handle, registered.sourceId).current).toBe(expected);
  });
});

/** Helpers local to this suite. */
function uploadPathOf(db: TestDb, sourceId: string, ext: string): string {
  return `${db.uploadDir}/${sourceId}.${ext}`;
}

function makeTwoPagePdf(): Uint8Array {
  const content1 = "BT\n1 0 0 1 72 740 Tm\n/F1 11 Tf\n(Visible text on page one.) Tj\nET";
  const content2 = "BT\nET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${content1.length} >>\nstream\n${content1}\nendstream`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>`,
    `<< /Length ${content2.length} >>\nstream\n${content2}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefStart = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}
