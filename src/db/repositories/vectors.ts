import type { DbHandle } from "../client";

/**
 * Vector projection store (docs/01, docs/03 stages 3 and 7). Every row is
 * derivable from truth text by re-embedding, so the whole store is a
 * rebuildable projection.
 *
 * - The plain `*_fallback` tables (raw SQL, projections.ts) are the read
 *   store: they exist on every machine, including macOS where Bun's SQLite
 *   refuses extension loading, and back the brute-force cosine path that
 *   docs/02 documents as the sqlite-vec fallback.
 * - The vec0 virtual tables (`passage_vec`, `knu_vec`) receive the same rows
 *   when the extension is available, so query-time MATCH KNN (phase 4) has
 *   its index. Mirroring is best-effort: a vec0 failure never fails ingest.
 */

export type VectorKind = "passage" | "knu";

interface VectorTableSpec {
  fallback: string;
  idColumn: string;
  vec0: string;
}

const TABLES: Record<VectorKind, VectorTableSpec> = {
  passage: { fallback: "passage_vec_fallback", idColumn: "passage_id", vec0: "passage_vec" },
  knu: { fallback: "knu_vec_fallback", idColumn: "knu_id", vec0: "knu_vec" },
};

export interface VectorUpsert {
  id: string;
  sourceId: string;
  vector: number[];
}

let vec0WarningShown = false;

function tableExists(handle: DbHandle, table: string): boolean {
  const row = handle.sqlite
    .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { name?: string } | null;
  return row?.name === table;
}

function mirrorVec0(
  handle: DbHandle,
  kind: VectorKind,
  rows: VectorUpsert[],
  dim: number,
): void {
  const spec = TABLES[kind];
  if (!tableExists(handle, spec.vec0)) return;
  try {
    for (const row of rows) {
      if (row.vector.length !== dim) continue;
      handle.sqlite
        .query(
          `INSERT OR REPLACE INTO ${spec.vec0}(${spec.idColumn}, embedding, source_id) VALUES (?, ?, ?)`,
        )
        .run(row.id, JSON.stringify(row.vector), row.sourceId);
    }
  } catch (error) {
    if (!vec0WarningShown) {
      vec0WarningShown = true;
      console.warn(
        `[db] vec0 mirror failed (${error instanceof Error ? error.message : String(error)}); fallback tables remain authoritative`,
      );
    }
  }
}

/** Upsert vector rows into the fallback store (and vec0 when present). */
export function upsertVectors(
  handle: DbHandle,
  kind: VectorKind,
  rows: VectorUpsert[],
  dim: number,
): void {
  if (rows.length === 0) return;
  const spec = TABLES[kind];
  const statement = handle.sqlite.query(
    `INSERT OR REPLACE INTO ${spec.fallback}(${spec.idColumn}, source_id, dim, vector_json) VALUES (?, ?, ?, ?)`,
  );
  for (const row of rows) {
    statement.run(row.id, row.sourceId, dim, JSON.stringify(row.vector));
  }
  mirrorVec0(handle, kind, rows, dim);
}

/**
 * Ids that already carry a projected vector (skip re-embed).
 * When `dim` is set, a row stored at a different dimension is a miss:
 * mixing dims silently zeroes cosine and must be re-embedded.
 */
export function hasVectors(
  handle: DbHandle,
  kind: VectorKind,
  ids: string[],
  dim?: number,
): Set<string> {
  const found = new Set<string>();
  if (ids.length === 0) return found;
  const spec = TABLES[kind];
  const statement =
    dim === undefined
      ? handle.sqlite.query(
          `SELECT ${spec.idColumn} AS id FROM ${spec.fallback} WHERE ${spec.idColumn} = ?`,
        )
      : handle.sqlite.query(
          `SELECT ${spec.idColumn} AS id FROM ${spec.fallback} WHERE ${spec.idColumn} = ? AND dim = ?`,
        );
  for (const id of ids) {
    const row = dim === undefined ? statement.get(id) : statement.get(id, dim);
    if (row !== null) found.add(id);
  }
  return found;
}

export interface SourceVectorRow {
  id: string;
  vector: number[];
}

/** All vectors of one source, for brute-force sibling/KNU search. */
export function listSourceVectors(
  handle: DbHandle,
  kind: VectorKind,
  sourceId: string,
): SourceVectorRow[] {
  const spec = TABLES[kind];
  const rows = handle.sqlite
    .query(
      `SELECT ${spec.idColumn} AS id, vector_json FROM ${spec.fallback} WHERE source_id = ?`,
    )
    .all(sourceId) as { id: string; vector_json: string }[];
  return rows.map((row) => ({ id: row.id, vector: JSON.parse(row.vector_json) as number[] }));
}

export function countSourceVectors(handle: DbHandle, kind: VectorKind, sourceId: string): number {
  const spec = TABLES[kind];
  const row = handle.sqlite
    .query(`SELECT COUNT(*) AS n FROM ${spec.fallback} WHERE source_id = ?`)
    .get(sourceId) as { n: number };
  return row.n;
}

/**
 * Projection cleanup at finalize: drop rows of the source whose ids are no
 * longer part of the current set (retired passages / stale KNUs).
 */
export function pruneSourceVectors(
  handle: DbHandle,
  kind: VectorKind,
  sourceId: string,
  keepIds: ReadonlySet<string>,
): number {
  const spec = TABLES[kind];
  const rows = handle.sqlite
    .query(`SELECT ${spec.idColumn} AS id FROM ${spec.fallback} WHERE source_id = ?`)
    .all(sourceId) as { id: string }[];
  const stale = rows.map((row) => row.id).filter((id) => !keepIds.has(id));
  const statement = handle.sqlite.query(
    `DELETE FROM ${spec.fallback} WHERE ${spec.idColumn} = ?`,
  );
  for (const id of stale) statement.run(id);
  if (stale.length > 0 && tableExists(handle, spec.vec0)) {
    try {
      const vecStatement = handle.sqlite.query(`DELETE FROM ${spec.vec0} WHERE ${spec.idColumn} = ?`);
      for (const id of stale) vecStatement.run(id);
    } catch {
      // best-effort index cleanup; the fallback store is authoritative
    }
  }
  return stale.length;
}
