import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { DbHandle } from "../client";
import { passages } from "../schema";
import type { PassageDraft } from "../../chunker/passages";

export type PassageRow = typeof passages.$inferSelect;

/**
 * Deterministic passage id (id includes version + policy so a content or
 * policy change yields fresh rows while the same input replays the same
 * id): idempotent batch writes under kill-and-resume.
 */
export function passageId(
  sourceId: string,
  version: number,
  policyVersion: string,
  charStart: number,
  charEnd: number,
  hash: string,
): string {
  const key = `${sourceId}|${version}|${policyVersion}|${charStart}|${charEnd}|${hash}`;
  return `p_${createHash("sha256").update(key).digest("hex").slice(0, 20)}`;
}

export interface PassageDraftRow extends PassageDraft {
  id: string;
  sourceId: string;
  lineageId: string;
  policyVersion: string;
  isCurrent: number;
}

/** Upsert one batch: resume replays are no-ops for already-written rows. */
export function insertPassageBatch(handle: DbHandle, rows: PassageDraftRow[]): void {
  if (rows.length === 0) return;
  handle.db
    .insert(passages)
    .values(rows)
    .onConflictDoUpdate({
      target: passages.id,
      set: {
        sourceId: sql`excluded.source_id`,
        nodePath: sql`excluded.node_path`,
        pageFrom: sql`excluded.page_from`,
        lineFrom: sql`excluded.line_from`,
        pageTo: sql`excluded.page_to`,
        lineTo: sql`excluded.line_to`,
        charStart: sql`excluded.char_start`,
        charEnd: sql`excluded.char_end`,
        text: sql`excluded.text`,
        tokenCount: sql`excluded.token_count`,
        policyVersion: sql`excluded.policy_version`,
        lineageId: sql`excluded.lineage_id`,
        hash: sql`excluded.hash`,
        isCurrent: sql`excluded.is_current`,
      },
    })
    .run();
}

export interface PassageIdentity {
  id: string;
  lineageId: string | null;
  hash: string | null;
}

/** Current-version rows of a source, for lineage carry across reindexes. */
export function currentPassages(handle: DbHandle, sourceId: string): PassageIdentity[] {
  return handle.db
    .select({ id: passages.id, lineageId: passages.lineageId, hash: passages.hash })
    .from(passages)
    .where(and(eq(passages.sourceId, sourceId), eq(passages.isCurrent, 1)))
    .all();
}

export function countPassages(handle: DbHandle, sourceId: string, currentOnly = true): number {
  const where = currentOnly
    ? and(eq(passages.sourceId, sourceId), eq(passages.isCurrent, 1))
    : eq(passages.sourceId, sourceId);
  return handle.db.select({ id: passages.id }).from(passages).where(where).all().length;
}

export function passageStats(handle: DbHandle, sourceId: string): {
  current: number;
  total: number;
  tokens: number;
} {
  const rows = handle.db
    .select({
      id: passages.id,
      isCurrent: passages.isCurrent,
      tokenCount: passages.tokenCount,
    })
    .from(passages)
    .where(eq(passages.sourceId, sourceId))
    .all();
  return {
    current: rows.filter((r) => r.isCurrent === 1).length,
    total: rows.length,
    tokens: rows.filter((r) => r.isCurrent === 1).reduce((sum, r) => sum + (r.tokenCount ?? 0), 0),
  };
}

/**
 * Finalize the current-version flag set: supersede every row of the source,
 * then restore the current ids. Runs once at finalize (not per batch) so a
 * killed attempt never leaves mixed flags.
 */
export function setCurrentFlags(handle: DbHandle, sourceId: string, currentIds: string[]): void {
  handle.db.transaction((tx) => {
    tx.update(passages).set({ isCurrent: 0 }).where(eq(passages.sourceId, sourceId)).run();
    for (let i = 0; i < currentIds.length; i += 500) {
      tx.update(passages)
        .set({ isCurrent: 1 })
        .where(inArray(passages.id, currentIds.slice(i, i + 500)))
        .run();
    }
  });
}
