import { config } from "../config";
import { runMigrations } from "../db/migrate";
import { openDb } from "../db/client";
import { getJob } from "../db/repositories/jobs";
import { latestReflection } from "../db/repositories/reflections";
import { enqueueReflection } from "../jobs/schedule";
import { drainJobs } from "../jobs/queue";

/**
 * CLI reflect (README quickstart): enqueue and run the weekly reflection
 * job once, in this process. Bypasses the cadence due-check (manual
 * trigger), exactly like POST /reflect.
 *
 *   bun run reflect
 */

async function main(): Promise<void> {
  runMigrations(config.dbPath);
  const handle = openDb(config.dbPath);
  const jobId = enqueueReflection(handle, "manual");

  for (let pass = 0; pass < 20; pass += 1) {
    await drainJobs(handle);
    const job = getJob(handle, jobId);
    if (job && job.state !== "queued" && job.state !== "running") break;
  }

  const job = getJob(handle, jobId);
  if (job?.state !== "done") {
    console.error(`[reflect] job ${jobId} ended as ${job?.state ?? "?"}: ${job?.error ?? "unknown error"}`);
    process.exit(1);
  }
  const latest = latestReflection(handle);
  if (!latest) {
    console.log("[reflect] done; no reflection was written (nothing due yet)");
    return;
  }
  console.log(`[reflect] done: reflection ${latest.id} for ${latest.periodStart} .. ${latest.periodEnd}`);
  console.log(latest.digest);
}

try {
  await main();
} catch (error) {
  console.error(`[reflect] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
