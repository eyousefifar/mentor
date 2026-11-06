import { nanoid } from "nanoid";
import { and, desc, eq, sql } from "drizzle-orm";
import type { DbHandle } from "../client";
import { jobs } from "../schema";

export type JobRow = typeof jobs.$inferSelect;

const nowIso = () => new Date().toISOString();

export interface EnqueueJobInput {
  type: string;
  payload: unknown;
  budget?: unknown;
}

export function enqueueJob(handle: DbHandle, input: EnqueueJobInput): JobRow {
  const row = {
    id: `j_${nanoid(12)}`,
    type: input.type,
    state: "queued",
    payloadJson: JSON.stringify(input.payload),
    budgetJson: input.budget === undefined ? null : JSON.stringify(input.budget),
    attempts: 0,
  };
  handle.db.insert(jobs).values(row).run();
  return getJob(handle, row.id) as JobRow;
}

export function getJob(handle: DbHandle, id: string): JobRow | null {
  return handle.db.select().from(jobs).where(eq(jobs.id, id)).all()[0] ?? null;
}

export function listJobs(handle: DbHandle, limit = 50): JobRow[] {
  return handle.db.select().from(jobs).orderBy(desc(jobs.createdAt), desc(jobs.id)).limit(limit)
    .all();
}

export function listJobsForSource(handle: DbHandle, sourceId: string, limit = 5): JobRow[] {
  const rows = listJobs(handle, 200);
  return rows
    .filter((row) => {
      try {
        const payload = JSON.parse(row.payloadJson ?? "{}") as { sourceId?: string };
        return payload.sourceId === sourceId;
      } catch {
        return false;
      }
    })
    .slice(0, limit);
}

/** Claim the oldest queued job (single-lane queue; no contention). */
export function claimNextQueued(handle: DbHandle): JobRow | null {
  const candidate = handle.db
    .select()
    .from(jobs)
    .where(eq(jobs.state, "queued"))
    // rowid breaks created_at ties in strict insert order (FIFO).
    .orderBy(jobs.createdAt, sql`rowid`)
    .all()[0];
  if (!candidate) return null;
  handle.db
    .update(jobs)
    .set({ state: "running", attempts: candidate.attempts + 1, updatedAt: nowIso() })
    .where(and(eq(jobs.id, candidate.id), eq(jobs.state, "queued")))
    .run();
  return getJob(handle, candidate.id);
}

export function saveCheckpoint(handle: DbHandle, id: string, checkpoint: unknown): void {
  handle.db
    .update(jobs)
    .set({
      checkpointJson: checkpoint === null ? null : JSON.stringify(checkpoint),
      updatedAt: nowIso(),
    })
    .where(eq(jobs.id, id))
    .run();
}

export function completeJob(handle: DbHandle, id: string): void {
  handle.db
    .update(jobs)
    .set({ state: "done", error: null, checkpointJson: null, updatedAt: nowIso() })
    .where(eq(jobs.id, id))
    .run();
}

export function failJob(handle: DbHandle, id: string, error: string): void {
  handle.db
    .update(jobs)
    .set({ state: "failed", error: error.slice(0, 2000), updatedAt: nowIso() })
    .where(eq(jobs.id, id))
    .run();
}

/** Budget breach / graceful stop: back to the queue, checkpoint preserved. */
export function requeueJob(handle: DbHandle, id: string): void {
  handle.db
    .update(jobs)
    .set({ state: "queued", updatedAt: nowIso() })
    .where(eq(jobs.id, id))
    .run();
}

/**
 * Startup recovery for the single-process app (docs/03): any job still
 * `running` belongs to a dead previous process; put it back in the queue.
 * Resume continues from its checkpoint, not from scratch.
 */
export function reclaimRunningJobs(handle: DbHandle): number {
  const stale = handle.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.state, "running"))
    .all();
  if (stale.length === 0) return 0;
  handle.db
    .update(jobs)
    .set({ state: "queued", updatedAt: nowIso() })
    .where(eq(jobs.state, "running"))
    .run();
  return stale.length;
}
