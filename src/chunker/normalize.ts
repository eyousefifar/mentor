/**
 * Canonical match normalization (ANCHOR invariant 1): casefold, collapsed
 * whitespace, straightened curly quotes. The quote verifier, the KNU dedup
 * hash, and the fixture oracle all share this one definition.
 */
export function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}
