import { afterAll, describe, expect, test } from "bun:test";
import path from "node:path";
import { eq } from "drizzle-orm";
import { drainJobs } from "./queue";
import { buildPassages } from "../chunker/passages";
import { parseSource } from "../ingest/adapters";
import { registerSource } from "../ingest/register";
import { getJob } from "../db/repositories/jobs";
import { passageStats } from "../db/repositories/passages";
import { getSource } from "../db/repositories/sources";
import { passages, jobs } from "../db/schema";
import { createMentor, makeTestDb, TEST_POLICY, type TestDb } from "../test-support";

const CHILD = path.resolve(import.meta.dir, "dev-ingest-child.ts");

/**
 * Kill-and-resume gate (docs/09 Phase 2): a child process ingests a
 * multi-batch fixture; the test waits until the first batch is checkpointed,
 * SIGKILLs the child, then resumes in-process and proves the result is
 * complete, duplicate-free, and reached `ready` from the checkpoint.
 */
describe("kill -9 mid-ingest resumes from checkpoint", () => {
  const db: TestDb = makeTestDb("mentor-kill");
  createMentor(db.handle);

  afterAll(() => db.close());

  test("child dies mid-ingest, resume completes without restart damage", async () => {
    // Deterministic stress fixture: 24 short paragraphs -> several passages
    // -> several checkpointed batches under the test policy.
    const paragraphs = Array.from(
      { length: 24 },
      (_, i) =>
        `Paragraph ${i + 1} of the stress fixture. ${"Steady ground word ".repeat(6)}${i + 1}.`,
    );
    const stressMd = `# Stress Fixture\n\n${paragraphs.join("\n\n")}\n`;
    const bytes = new TextEncoder().encode(stressMd);

    const registered = await registerSource({
      db: db.handle,
      mentorId: "m_test",
      bytes,
      fileName: "stress-fixture.md",
      uploadDir: db.uploadDir,
    });
    expect(registered.jobId).not.toBeNull();
    const jobId = registered.jobId as string;
    const { sourceId } = registered;
    const uploadPath = `${db.uploadDir}/${sourceId}.md`;

    // Narrow the job to the test policy + 1 passage per batch so there are
    // multiple checkpointed batches to interrupt.
    db.handle.db
      .update(jobs)
      .set({
        payloadJson: JSON.stringify({
          sourceId,
          uploadPath,
          batchSize: 1,
          policy: TEST_POLICY,
        }),
      })
      .where(eq(jobs.id, jobId))
      .run();

    const expectedDrafts = buildPassages(await parseSource("markdown", bytes), {
      policy: TEST_POLICY,
    });
    expect(expectedDrafts.length).toBeGreaterThanOrEqual(4);

    const child = Bun.spawn(["bun", CHILD, path.join(db.dir, "test.sqlite")], {
      env: {
        ...process.env,
        MENTOR_DB_PATH: path.join(db.dir, "test.sqlite"),
        MENTOR_TEST_INGEST_DELAY_MS: "300",
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    // Wait for the first checkpointed batch, then kill -9.
    const deadline = Date.now() + 15_000;
    let killed = false;
    while (Date.now() < deadline) {
      const job = getJob(db.handle, jobId);
      const checkpoint = job?.checkpointJson ? JSON.parse(job.checkpointJson) : null;
      const written = db.handle.db.select().from(passages).all().length;
      if (checkpoint?.stage === "passages" && checkpoint.nextBatchIndex >= 1 && written >= 1) {
        child.kill("SIGKILL");
        killed = true;
        break;
      }
      if (job?.state === "done" || job?.state === "failed") break; // raced ahead
      await Bun.sleep(20);
    }
    await child.exited;
    const childOutput = await new Response(child.stderr).text();
    expect(killed, `child finished before kill; stderr: ${childOutput}`).toBe(true);

    // Crash state on disk: job running (stale), source indexing, partial rows.
    const crashedJob = getJob(db.handle, jobId);
    expect(crashedJob?.state).toBe("running");
    expect(getSource(db.handle, sourceId)?.status).toBe("indexing");
    const writtenBeforeResume = db.handle.db.select().from(passages).all().length;
    expect(writtenBeforeResume).toBeGreaterThanOrEqual(1);
    expect(writtenBeforeResume).toBeLessThan(expectedDrafts.length);

    // Resume in-process: reclaim + checkpoint continuation.
    const summary = await drainJobs(db.handle);
    expect(summary.processed.some((p) => p.jobId === jobId && p.state === "done")).toBe(true);

    const source = getSource(db.handle, sourceId);
    expect(source?.status).toBe("ready");
    expect(getJob(db.handle, jobId)?.checkpointJson).toBeNull();

    // Full set, no duplicates, all current.
    const stats = passageStats(db.handle, sourceId);
    expect(stats.total).toBe(expectedDrafts.length);
    expect(stats.current).toBe(expectedDrafts.length);
    const ids = db.handle.db
      .select({ id: passages.id })
      .from(passages)
      .where(eq(passages.sourceId, sourceId))
      .all()
      .map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  }, 30_000);
});
