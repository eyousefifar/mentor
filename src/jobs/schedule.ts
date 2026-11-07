import type { DbHandle } from "../db/client";
import { enqueueJob, listJobs } from "../db/repositories/jobs";
import { latestReflection } from "../db/repositories/reflections";
import { listMemoryFacts } from "../db/repositories/memory-facts";
import { config } from "../config";

/**
 * Weekly reflection cadence (docs/05 "croner, weekly by default"). Stands
 * in for croner with a restart-safe rule instead of wall-clock cron: a run
 * is due when the newest reflection is older than REFLECT_INTERVAL_DAYS
 * (or there has never been one but facts exist that are at least that
 * old). The SQLite `jobs` table keeps the schedule honest across restarts,
 * and POST /reflect bypasses the due-check for manual runs.
 */

const POLL_MS = 10 * 60 * 1000;

const DAY_MS = 86_400_000;

/** True when a weekly reflection should be enqueued right now. */
export function reflectionDue(handle: DbHandle, now: Date = new Date()): boolean {
  const activeQueued = listJobs(handle, 100).find(
    (job) => job.type === "reflect_weekly" && (job.state === "queued" || job.state === "running"),
  );
  if (activeQueued) return false;
  const intervalMs = config.reflectIntervalDays * DAY_MS;
  const last = latestReflection(handle);
  if (last) {
    const created = Date.parse(last.createdAt);
    return Number.isNaN(created) || now.getTime() - created >= intervalMs;
  }
  // never reflected: due once durable facts are old enough to be worth a pass
  const oldest = listMemoryFacts(handle, { limit: 1 });
  if (oldest.length === 0) return false;
  const created = Date.parse(oldest[0].createdAt);
  return !Number.isNaN(created) && now.getTime() - created >= intervalMs;
}

export function enqueueReflection(handle: DbHandle, trigger: "schedule" | "manual"): string {
  const job = enqueueJob(handle, {
    type: "reflect_weekly",
    payload: { trigger },
    budget: { maxWallMs: 10 * 60 * 1000 },
  });
  return job.id;
}

export function startReflectionSchedule(
  handle: DbHandle,
  opts: { pollMs?: number } = {},
): { stop: () => void } {
  const pollMs = opts.pollMs ?? POLL_MS;
  const tick = (): void => {
    try {
      if (reflectionDue(handle)) enqueueReflection(handle, "schedule");
    } catch (error) {
      console.error(
        "[reflect] schedule tick failed:",
        error instanceof Error ? error.message : String(error),
      );
    }
  };
  const timer = setInterval(tick, pollMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
