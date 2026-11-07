import { cosineSimilarity } from "../chunker/locate";

/**
 * Fact similarity (docs/05 dedup + docs/05 injection relevance).
 *
 * Primary signal is cosine over fact embeddings. The lexical term is the
 * deterministic fallback that keeps merge/gate behavior honest under
 * MOCK_PROVIDERS (the scripted embedder is content-blind) and for facts
 * whose vector has not been projected yet. With a real embedder both
 * signals agree on near-duplicates; max() never merges unrelated facts
 * (two different topics score low on both).
 */

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "been",
  "being",
  "but",
  "by",
  "can",
  "did",
  "do",
  "does",
  "doing",
  "for",
  "from",
  "had",
  "has",
  "have",
  "having",
  "he",
  "her",
  "here",
  "hers",
  "him",
  "his",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "just",
  "me",
  "my",
  "no",
  "not",
  "now",
  "of",
  "on",
  "or",
  "our",
  "ours",
  "out",
  "over",
  "own",
  "she",
  "should",
  "so",
  "some",
  "than",
  "that",
  "the",
  "their",
  "theirs",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "to",
  "too",
  "up",
  "us",
  "very",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "whom",
  "why",
  "will",
  "with",
  "would",
  "you",
  "your",
  "yours",
  "am",
  "about",
  "also",
  "any",
  "because",
  "user",
  "u",
]);

/** Deterministic significant words of free text (order preserved, deduped). */
export function significantWords(text: string, max = 24): string[] {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (word) => word.length >= 2 && !STOPWORDS.has(word),
  );
  return [...new Set(words)].slice(0, max);
}

/** Jaccard overlap over significant words, 0..1. */
export function lexicalSimilarity(a: string, b: string): number {
  const wa = significantWords(a);
  const wb = significantWords(b);
  if (wa.length === 0 || wb.length === 0) return 0;
  const setB = new Set(wb);
  let shared = 0;
  for (const word of wa) {
    if (setB.has(word)) shared += 1;
  }
  const union = new Set([...wa, ...wb]).size;
  return union === 0 ? 0 : shared / union;
}

export function cosineOf(a: number[] | null, b: number[] | null): number {
  if (!a || !b) return 0;
  return Math.max(0, cosineSimilarity(a, b));
}

/**
 * Combined similarity: max(cosine, lexical). Cosine carries semantics with
 * a real embedder; lexical guarantees near-identical phrasing merges even
 * when vectors are absent or synthetic.
 */
export function factSimilarity(
  aText: string,
  bText: string,
  aVector: number[] | null,
  bVector: number[] | null,
): number {
  return Math.max(cosineOf(aVector, bVector), lexicalSimilarity(aText, bText));
}

/** Shared restricted-term test for boundary hard filters (docs/08). */
export function boundaryViolates(factContent: string, boundaryContent: string): boolean {
  const restricted = significantWords(boundaryContent).filter(
    (word) =>
      ![
        "never",
        "advice",
        "advice.",
        "advising",
        "discuss",
        "discussing",
        "talk",
        "talking",
        "bring",
        "topic",
        "topics",
        "boundary",
        "boundaries",
        "avoid",
        "avoiding",
      ].includes(word),
  );
  if (restricted.length === 0) return false;
  const factWords = new Set(significantWords(factContent));
  let shared = 0;
  for (const word of restricted) {
    if (factWords.has(word)) shared += 1;
  }
  return shared >= Math.min(2, restricted.length);
}
