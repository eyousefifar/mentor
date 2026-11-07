import { Cron } from "croner";
import type { DbHandle } from "../db/client";
import { enqueueJob, listJobs } from "../db/repositories/jobs";
import { latestReflection } from "../db/repositories/reflections";
import { listMemoryFacts } from "../db/repositories/memory-facts";
import { config } from "../config";

/**
 * Weekly reflection cadence (docs/02 stack pin: croner 11.0.0; docs/05
 * "croner, weekly by default"). Croner fires the weekly cron; the tick
 * still runs the restart-safe due-check (newest reflection older than
 * REFLECT_INTERVAL_DAYS, or never reflected but facts old enough) so a
 * server that was down at fire time catches up on startup instead of
 * waiting a full week. POST /reflect bypasses the due-check for manual runs.
 */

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
  opts: { schedule?: string } = {},
): { stop: () => void } {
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

  // Weekly cron (docs/05 default); REFLECT_INTERVAL_DAYS only tightens the
  // due-check. A 7-day cadence fires Mondays 03:00 local time.
  const pattern = opts.schedule ?? (config.reflectIntervalDays >= 7 ? "0 3 * * 1" : "0 3 * * *");
  const job = new Cron(pattern, { name: "reflect-weekly" }, tick);
  // Restart catch-up: croner does not fire retroactively, so a server that
  // starts after its scheduled slot checks due-ness once immediately.
  tick();
  return {
    stop: () => job.stop(),
  };
}
