import type { DbHandle } from "../client";

/**
 * Memory-fact vector projection (docs/01: memory_vec). Same split as the
 * passage/KNU stores: the plain fallback table (projections.ts, raw SQL) is
 * the authoritative read store on every machine; the vec0 virtual table is
 * a best-effort mirror when the sqlite-vec extension loads. Every row is
 * derivable from the fact content by re-embedding, so a rebuild is always
 * safe (re-embed happens lazily on the next injection build).
 */

let vec0WarningShown = false;

function memoryVec0Exists(handle: DbHandle): boolean {
  const row = handle.sqlite
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_vec'")
    .get() as { name?: string } | null;
  return row?.name === "memory_vec";
}

function mirrorVec0(handle: DbHandle, id: string, vector: number[], dim: number): void {
  if (!memoryVec0Exists(handle)) return;
  if (vector.length !== dim) return;
  try {
    handle.sqlite
      .query("INSERT OR REPLACE INTO memory_vec(memory_fact_id, embedding) VALUES (?, ?)")
      .run(id, JSON.stringify(vector));
  } catch (error) {
    if (!vec0WarningShown) {
      vec0WarningShown = true;
      console.warn(
        `[db] memory_vec mirror failed (${error instanceof Error ? error.message : String(error)}); fallback table remains authoritative`,
      );
    }
  }
}

export function upsertMemoryVector(
  handle: DbHandle,
  id: string,
  vector: number[],
  dim: number,
): void {
  handle.sqlite
    .query(
      "INSERT OR REPLACE INTO memory_vec_fallback(memory_fact_id, dim, vector_json) VALUES (?, ?, ?)",
    )
    .run(id, dim, JSON.stringify(vector));
  mirrorVec0(handle, id, vector, dim);
}

export function listMemoryVectors(handle: DbHandle, ids: string[]): Map<string, number[]> {
  const found = new Map<string, number[]>();
  if (ids.length === 0) return found;
  const rows = handle.sqlite
    .query(
      "SELECT memory_fact_id AS id, vector_json FROM memory_vec_fallback WHERE memory_fact_id IN (SELECT value FROM json_each(?))",
    )
    .all(JSON.stringify(ids)) as { id: string; vector_json: string }[];
  for (const row of rows) {
    try {
      found.set(row.id, JSON.parse(row.vector_json) as number[]);
    } catch {
      // corrupted projection row: re-embed on next build
    }
  }
  return found;
}

export function deleteMemoryVector(handle: DbHandle, id: string): void {
  handle.sqlite.query("DELETE FROM memory_vec_fallback WHERE memory_fact_id = ?").run(id);
  if (memoryVec0Exists(handle)) {
    try {
      handle.sqlite.query("DELETE FROM memory_vec WHERE memory_fact_id = ?").run(id);
    } catch {
      // best-effort index cleanup; fallback store is authoritative
    }
  }
}
