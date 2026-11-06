import type { SQLQueryBindings } from "bun:sqlite";
import type { DbHandle } from "../db/client";

/**
 * FTS5 channels (docs/04): bm25() over passages_fts and knus_fts, both
 * external-content projections kept in sync by triggers. bm25() in SQLite
 * FTS5 returns smaller (more negative) values for better matches, so the
 * SQL orders ascending and this module converts to 1-based ranks.
 * Pure functions over the db; no provider calls.
 */

/** Words that carry no retrieval signal for a situational corpus. */
const STOPWORDS = new Set([
  "a","an","and","are","as","at","be","been","but","by","can","did","do","does","for","from",
  "had","has","have","how","i","if","in","into","is","it","its","me","my","of","on","or","our",
  "she","should","so","some","that","the","their","them","then","there","these","they","this",
  "to","was","we","were","what","when","where","which","who","why","will","with","without",
  "would","you","your","am","about","about","after","all","also","any","because","being","did",
  "doing","during","each","few","he","her","here","him","his","himself","hers","just","more",
  "most","no","not","now","only","other","out","over","own","same","such","than","too","very",
  "up","down","out","again","further","once","get","got","one","two","really","very","us",
]);

export interface FtsHit {
  id: string;
  /** bm25 score as returned by SQLite (smaller/negative = better) */
  score: number;
}

/**
 * Build a safe FTS5 MATCH expression from free text: unicode word tokens,
 * stopword-filtered, deduped, each double-quoted, joined with OR so partial
 * facet matches still surface (bm25 ranks them). Returns null when nothing
 * searchable remains.
 */
export function ftsQueryFrom(text: string, opts: { maxTerms?: number } = {}): string | null {
  const maxTerms = opts.maxTerms ?? 12;
  const tokens = text
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
    ?.filter((token) => token.length >= 2 && !STOPWORDS.has(token)) ?? [];
  const unique = [...new Set(tokens)].slice(0, maxTerms);
  if (unique.length === 0) return null;
  return unique.map((token) => `"${token.replace(/"/g, "")}"`).join(" OR ");
}

function searchFts(
  handle: DbHandle,
  match: string | null,
  sql: string,
  params: SQLQueryBindings[],
  limit: number,
): FtsHit[] {
  if (!match) return [];
  // Placeholder order in every statement here: MATCH ? first, then the
  // optional source-filter's json_each(?), then LIMIT ?.
  const rows = handle.sqlite
    .query(sql)
    .all(match, ...params, limit) as unknown as { id: string; score: number }[];
  return rows.map((row) => ({ id: row.id, score: row.score }));
}

/** bm25-ranked current passages, optionally narrowed to source ids. */
export function ftsSearchPassages(
  handle: DbHandle,
  text: string,
  opts: { limit?: number; sourceIds?: string[] } = {},
): FtsHit[] {
  const limit = opts.limit ?? 50;
  const sources = opts.sourceIds ?? [];
  const filter = sources.length > 0 ? "AND p.source_id IN (SELECT value FROM json_each(?))" : "";
  const params = sources.length > 0 ? [JSON.stringify(sources)] : [];
  return searchFts(
    handle,
    ftsQueryFrom(text),
    `SELECT p.id AS id, bm25(passages_fts) AS score
     FROM passages_fts fts
     JOIN passages p ON p.rowid = fts.rowid
     WHERE passages_fts MATCH ? ${filter} AND p.is_current = 1
     ORDER BY score ASC
     LIMIT ?`,
    params,
    limit,
  );
}

/** bm25-ranked current KNU rows (fact + keywords + entities). */
export function ftsSearchKnus(
  handle: DbHandle,
  text: string,
  opts: { limit?: number; sourceIds?: string[] } = {},
): FtsHit[] {
  const limit = opts.limit ?? 50;
  const sources = opts.sourceIds ?? [];
  const filter = sources.length > 0 ? "AND k.source_id IN (SELECT value FROM json_each(?))" : "";
  const params = sources.length > 0 ? [JSON.stringify(sources)] : [];
  return searchFts(
    handle,
    ftsQueryFrom(text),
    `SELECT k.id AS id, bm25(knus_fts) AS score
     FROM knus_fts fts
     JOIN knowledge_units k ON k.rowid = fts.rowid
     WHERE knus_fts MATCH ? ${filter} AND k.is_current = 1
     ORDER BY score ASC
     LIMIT ?`,
    params,
    limit,
  );
}

/** Convert a bm25-ordered hit list into 1-based ranks for RRF fusion. */
export function ranksOf(hits: FtsHit[]): string[] {
  return hits.map((hit) => hit.id);
}
