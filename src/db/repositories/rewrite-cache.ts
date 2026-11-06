import { eq, sql } from "drizzle-orm";
import type { DbHandle } from "../client";
import { rewriteCache } from "../schema";
import type { SourceKind } from "../../ingest/types";

export interface CachedRewrite {
  facets: {
    conflict_type: string | null;
    emotional_state: string | null;
    stakeholders: string | null;
    user_goal: string | null;
  };
  subqueries: string[];
  filters: { mentor: string | null; kind: SourceKind | null };
  createdAt: string;
}

/** docs/04 rewrite cache TTL: 7 days in seconds. */
export const REWRITE_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;

function isFresh(createdAt: string, nowMs: number): boolean {
  const createdMs = Date.parse(createdAt);
  if (Number.isNaN(createdMs)) return false;
  return nowMs - createdMs < REWRITE_CACHE_TTL_SECONDS * 1000;
}

/** Fresh (non-expired) cache entry for the key, or null. */
export function getCachedRewrite(handle: DbHandle, key: string): CachedRewrite | null {
  const row = handle.db.select().from(rewriteCache).where(eq(rewriteCache.key, key)).all()[0];
  if (!row) return null;
  if (!isFresh(row.createdAt, Date.now())) return null;
  return {
    facets: JSON.parse(row.facetsJson) as CachedRewrite["facets"],
    subqueries: JSON.parse(row.subqueriesJson) as string[],
    filters: JSON.parse(row.filtersJson) as CachedRewrite["filters"],
    createdAt: row.createdAt,
  };
}

export function putCachedRewrite(
  handle: DbHandle,
  key: string,
  value: Omit<CachedRewrite, "createdAt">,
): void {
  handle.db
    .insert(rewriteCache)
    .values({
      key,
      facetsJson: JSON.stringify(value.facets),
      subqueriesJson: JSON.stringify(value.subqueries),
      filtersJson: JSON.stringify(value.filters),
    })
    .onConflictDoUpdate({
      target: rewriteCache.key,
      set: {
        facetsJson: sql`excluded.facets_json`,
        subqueriesJson: sql`excluded.subqueries_json`,
        filtersJson: sql`excluded.filters_json`,
        createdAt: sql`excluded.created_at`,
      },
    })
    .run();
}
