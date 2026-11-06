import { eq } from "drizzle-orm";
import type { DbHandle } from "../db/client";
import { passages } from "../db/schema";
import { listSourceVectors, type SourceVectorRow } from "../db/repositories/vectors";
import { cosineSimilarity } from "./locate";

/**
 * Stage 4 sibling correlation (docs/03): deterministic same-source KNN over
 * the passage vector projection. No LLM. The k cap IS the sibling-search
 * budget (8 per passage); the search degrades to "proceed with what exists"
 * when fewer candidates are available.
 */

export const SIBLING_SEARCH_K = 8;

export interface SiblingHit {
  passageId: string;
  score: number;
  snippet: string;
}

function snippetOf(text: string, maxChars: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= maxChars ? flat : `${flat.slice(0, maxChars)}...`;
}

/**
 * Pure core over pre-fetched vectors + texts so callers can fetch once per
 * batch and so the ranking is unit-testable without a db.
 */
export function siblingsFromRows(
  rows: readonly (SourceVectorRow & { text?: string })[],
  opts: { excludeId: string; vector: number[]; k: number; snippetChars?: number },
): SiblingHit[] {
  const k = Math.max(0, Math.floor(opts.k));
  const hits: SiblingHit[] = [];
  for (const row of rows) {
    if (row.id === opts.excludeId) continue;
    const score = cosineSimilarity(opts.vector, row.vector);
    hits.push({ passageId: row.id, score, snippet: snippetOf(row.text ?? "", opts.snippetChars ?? 120) });
  }
  hits.sort((a, b) => b.score - a.score || a.passageId.localeCompare(b.passageId));
  return hits.slice(0, k);
}

/**
 * Same-source sibling search for one passage: strictly the current-version
 * rows of this source (docs/03 stage 4), self excluded, at most k hits.
 */
export function findSiblings(
  handle: DbHandle,
  opts: { sourceId: string; excludeId: string; vector: number[]; k?: number; snippetChars?: number },
): SiblingHit[] {
  const vectors = listSourceVectors(handle, "passage", opts.sourceId);
  const texts = new Map(
    handle.db
      .select({ id: passages.id, text: passages.text })
      .from(passages)
      .where(eq(passages.sourceId, opts.sourceId))
      .all()
      .map((row) => [row.id, row.text] as const),
  );
  const rows = vectors.map((row) => ({ ...row, text: texts.get(row.id) ?? "" }));
  return siblingsFromRows(rows, {
    excludeId: opts.excludeId,
    vector: opts.vector,
    k: opts.k ?? SIBLING_SEARCH_K,
    snippetChars: opts.snippetChars,
  });
}
