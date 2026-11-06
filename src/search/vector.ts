import type { DbHandle } from "../db/client";
import { cosineSimilarity } from "../chunker/locate";

/**
 * Dense channel (docs/04): cosine KNN over the vector projections. The
 * *_fallback tables are the authoritative read store on every machine
 * (macOS Bun refuses extension loading; docs/02 documents brute-force
 * cosine as the fallback), so the search always reads them; the vec0
 * mirror is an index, never a separate source of rows.
 * Pure functions over the db; no provider calls.
 */

/**
 * Relevance floor: below this cosine a dense hit is noise, not evidence.
 * Keeps the thin-corpus detection honest (a random high-rank hit must not
 * make an uncovered question look covered).
 */
export const VECTOR_FLOOR = 0.25;

export interface VectorHit {
  id: string;
  sourceId: string;
  score: number;
}

export type VectorKind = "passage" | "knu";

const FALLBACK_TABLE: Record<VectorKind, string> = {
  passage: "passage_vec_fallback",
  knu: "knu_vec_fallback",
};

const ID_COLUMN: Record<VectorKind, string> = {
  passage: "passage_id",
  knu: "knu_id",
};

/**
 * Brute-force cosine over current rows of the given kind, optionally
 * narrowed to source ids, floor-filtered, best first.
 */
export function vectorSearch(
  handle: DbHandle,
  kind: VectorKind,
  opts: {
    vector: number[];
    sourceIds?: string[];
    limit?: number;
    floor?: number;
  },
): VectorHit[] {
  const limit = opts.limit ?? 50;
  const floor = opts.floor ?? VECTOR_FLOOR;
  if (opts.vector.length === 0) return [];
  const table = FALLBACK_TABLE[kind];
  const idColumn = ID_COLUMN[kind];
  const sources = opts.sourceIds ?? [];
  const rows = (sources.length > 0
    ? handle.sqlite
        .query(
          `SELECT ${idColumn} AS id, source_id AS sourceId, vector_json FROM ${table}
           WHERE source_id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify(sources))
    : handle.sqlite.query(`SELECT ${idColumn} AS id, source_id AS sourceId, vector_json FROM ${table}`).all()) as unknown as {
    id: string;
    sourceId: string;
    vector_json: string;
  }[];

  const hits: VectorHit[] = [];
  for (const row of rows) {
    let vector: number[];
    try {
      vector = JSON.parse(row.vector_json) as number[];
    } catch {
      continue;
    }
    const score = cosineSimilarity(opts.vector, vector);
    if (score >= floor) hits.push({ id: row.id, sourceId: row.sourceId, score });
  }
  hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return hits.slice(0, limit);
}

/** Dense-only-thin signal (docs/04): keyword channel empty, dense found some. */
export function denseOnlyThin(params: {
  ftsHitCount: number;
  vectorHitCount: number;
}): boolean {
  return params.ftsHitCount === 0 && params.vectorHitCount > 0;
}
