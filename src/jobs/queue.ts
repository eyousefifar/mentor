import type { DbHandle } from "../db/client";
import {
  claimNextQueued,
  completeJob,
  failJob,
  reclaimRunningJobs,
  type JobRow,
} from "../db/repositories/jobs";
import { noteIngestFailure, runIngestJob } from "./handlers/ingest-source";
import { runReflectJob } from "./handlers/reflect-weekly";

export interface JobHandlerResult {
  outcome: "done" | "requeued";
  /** true when the job finished without doing any work (idempotent no-op) */
  noop?: boolean;
}

export type JobHandler = (handle: DbHandle, job: JobRow) => Promise<JobHandlerResult>;

/**
 * Job registry (docs/03). Phase 2 ships the deterministic ingest lane;
 * Phase 3 adds the agentic chunker stages behind the same contract;
 * Phase 5 adds the weekly reflection lane (docs/05).
 */
const HANDLERS: Record<string, JobHandler> = {
  ingest_source: runIngestJob,
  reflect_weekly: runReflectJob,
};

export interface DrainSummary {
  processed: { jobId: string; type: string; state: string; noop?: boolean }[];
  /** true when another drain is already running (single LLM lane) */
  busy: boolean;
}

let draining = false;

/**
 * Serial worker drain: reclaim jobs orphaned by a dead process, then run
 * queued jobs one at a time until the queue is empty. Re-queued jobs (budget
 * breach) are picked up again by the same or a later drain and resume from
 * their checkpoint.
 */
export async function drainJobs(
  handle: DbHandle,
  opts: { maxJobs?: number } = {},
): Promise<DrainSummary> {
  if (draining) return { processed: [], busy: true };
  draining = true;
  const processed: DrainSummary["processed"] = [];
  try {
    reclaimRunningJobs(handle);
    let count = 0;
    for (;;) {
      if (opts.maxJobs !== undefined && count >= opts.maxJobs) break;
      const job = claimNextQueued(handle);
      if (!job) break;
      count += 1;
      const handler = HANDLERS[job.type];
      if (!handler) {
        failJob(handle, job.id, `no handler for job type "${job.type}"`);
        processed.push({ jobId: job.id, type: job.type, state: "failed" });
        continue;
      }
      try {
        const result = await handler(handle, job);
        if (result.outcome === "done") {
          completeJob(handle, job.id);
          processed.push({
            jobId: job.id,
            type: job.type,
            state: "done",
            noop: result.noop ?? false,
          });
        } else {
          // handler already requeued the job (checkpoint kept)
          processed.push({ jobId: job.id, type: job.type, state: "queued" });
        }
      } catch (error) {
        if (job.type === "ingest_source") noteIngestFailure(handle, job);
        failJob(handle, job.id, error instanceof Error ? error.message : String(error));
        processed.push({ jobId: job.id, type: job.type, state: "failed" });
      }
    }
  } finally {
    draining = false;
  }
  return { processed, busy: false };
}

export function startWorker(
  handle: DbHandle,
  opts: { pollMs?: number } = {},
): { stop: () => void } {
  const pollMs = opts.pollMs ?? 2000;
  const timer = setInterval(() => {
    void drainJobs(handle).catch((error) => {
      console.error("[jobs] drain failed:", error);
    });
  }, pollMs);
  timer.unref?.();
  void drainJobs(handle).catch((error) => {
    console.error("[jobs] drain failed:", error);
  });
  return { stop: () => clearInterval(timer) };
}
