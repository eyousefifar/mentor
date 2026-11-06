import { config } from "../config";
import { openDb } from "../db/client";
import { runMigrations } from "../db/migrate";
import { drainJobs } from "./queue";

/**
 * Ingest worker child used by the kill-and-resume test (docs/09 Phase 2):
 * a separate process so the test can SIGKILL it mid-ingest and prove the
 * checkpoint resume path. Usage:
 *
 *   bun src/jobs/dev-ingest-child.ts <dbPath>
 *
 * Set MENTOR_TEST_INGEST_DELAY_MS in the environment to slow down batch
 * writes (see the hook in handlers/ingest-source.ts).
 */
if (import.meta.main) {
  const dbPath = process.argv[2] ?? config.dbPath;
  runMigrations(dbPath);
  const handle = openDb(dbPath);
  try {
    const summary = await drainJobs(handle);
    console.log(
      `[child] drained ${summary.processed.length} job(s): ${summary.processed.map((p) => `${p.jobId.slice(0, 8)}=${p.state}`).join(",")}`,
    );
  } finally {
    handle.sqlite.close();
  }
}
