import { normalizeForMatch } from "../chunker/normalize";

/**
 * Exact quote verification (docs/04, ANCHOR invariant 1). A quote is kept
 * only when its normalized text (casefold, collapsed whitespace, straight
 * quotes) is a substring of the stored passage text. Token overlap is a
 * near-miss signal that may trigger ONE strict retry; it never accepts a
 * quote. Locators always come from the passage row.
 */

export interface QuoteCandidate {
  text: string;
  /** model hints; search-order only, never truth */
  sourceId?: string | null;
  page?: number | null;
  line?: number | null;
  /** index of the perspective card the quote belongs to */
  perspective: number;
}

export interface QuotablePassage {
  passageId: string;
  sourceId: string;
  sourceTitle: string | null;
  mentorName: string;
  kind: string;
  nodePath: string | null;
  pageFrom: number | null;
  lineFrom: number | null;
  pageTo: number | null;
  lineTo: number | null;
  text: string;
  /** optional KNU provenance; never the citation itself */
  knuId?: string | null;
}

/** Chip locator copied from the passage row (never from the model). */
export interface VerifiedLocators {
  page: number;
  lineFrom: number;
  lineTo: number;
}

export interface VerifiedQuote {
  /** the model's original text (rendered verbatim in prose) */
  text: string;
  /** index of the perspective card this quote belongs to */
  perspective: number;
  passageId: string;
  sourceId: string;
  sourceTitle: string | null;
  mentorName: string;
  kind: string;
  knuId: string | null;
  locators: VerifiedLocators[];
}

export interface NearMiss {
  candidate: QuoteCandidate;
  bestPassageId: string;
  overlap: number;
}

export interface DroppedQuote {
  candidate: QuoteCandidate;
  reason: string;
}

export interface QuoteVerification {
  verified: VerifiedQuote[];
  nearMisses: NearMiss[];
  dropped: DroppedQuote[];
}

function normalized(text: string): string {
  return normalizeForMatch(text);
}

/** Word tokens of normalized text (letters/digits, length >= 2). */
function tokens(text: string): Set<string> {
  const matches = normalized(text).match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(matches.filter((token) => token.length >= 2));
}

/**
 * docs/08 citation-integrity near-miss signal: fraction of the candidate's
 * tokens present in the passage. >= QUOTE_NEAR_MISS_OVERLAP triggers one
 * strict retry; it never verifies.
 */
export function tokenOverlap(candidateText: string, passageText: string): number {
  const candidateTokens = tokens(candidateText);
  if (candidateTokens.size === 0) return 0;
  const passageTokens = tokens(passageText);
  let hits = 0;
  for (const token of candidateTokens) {
    if (passageTokens.has(token)) hits += 1;
  }
  return hits / candidateTokens.size;
}

export const QUOTE_NEAR_MISS_OVERLAP = 0.85;

/** Locators from a passage row (truth), for chips and quotes rows. */
export function locatorsOf(passage: QuotablePassage): VerifiedLocators[] {
  if (passage.pageFrom === null || passage.lineFrom === null) return [];
  if (passage.pageTo === null || passage.pageFrom === passage.pageTo) {
    return [
      {
        page: passage.pageFrom,
        lineFrom: passage.lineFrom,
        lineTo: passage.lineTo ?? passage.lineFrom,
      },
    ];
  }
  // A page-spanning row has no per-page line bounds; the head locator stays
  // minimal at the known start line, the tail carries the known end line.
  return [
    { page: passage.pageFrom, lineFrom: passage.lineFrom, lineTo: passage.lineFrom },
    { page: passage.pageTo, lineFrom: 1, lineTo: passage.lineTo ?? 1 },
  ];
}

function toVerified(candidate: QuoteCandidate, passage: QuotablePassage): VerifiedQuote {
  return {
    text: candidate.text,
    perspective: candidate.perspective,
    passageId: passage.passageId,
    sourceId: passage.sourceId,
    sourceTitle: passage.sourceTitle,
    mentorName: passage.mentorName,
    kind: passage.kind,
    knuId: passage.knuId ?? null,
    locators: locatorsOf(passage),
  };
}

/**
 * Verify candidates against the stored passages: normalized exact substring
 * of a passage row, or it does not verify. Hinted source id only orders the
 * match search; token overlap never accepts. Non-matches with overlap >=
 * QUOTE_NEAR_MISS_OVERLAP become near-misses (one strict retry upstream);
 * everything else is dropped.
 */
export function verifyQuoteCandidates(
  candidates: QuoteCandidate[],
  passages: QuotablePassage[],
): QuoteVerification {
  const verified: VerifiedQuote[] = [];
  const nearMisses: NearMiss[] = [];
  const dropped: DroppedQuote[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const normalizedQuote = normalized(candidate.text);
    if (normalizedQuote.length === 0) {
      dropped.push({ candidate, reason: "empty quote" });
      continue;
    }
    if (seen.has(normalizedQuote)) continue; // same quote text verified once
    seen.add(normalizedQuote);

    const containing = passages.filter(
      (passage) => normalized(passage.text).includes(normalizedQuote),
    );
    const match =
      containing.find((passage) => candidate.sourceId != null && passage.sourceId === candidate.sourceId) ??
      containing
        .map((passage) => ({ passage, overlap: tokenOverlap(candidate.text, passage.text) }))
        .sort((a, b) => b.overlap - a.overlap || a.passage.passageId.localeCompare(b.passage.passageId))[0]
        ?.passage;

    if (match) {
      verified.push(toVerified(candidate, match));
      continue;
    }

    let best = { passageId: "", overlap: 0 };
    for (const passage of passages) {
      const overlap = tokenOverlap(candidate.text, passage.text);
      if (overlap > best.overlap) best = { passageId: passage.passageId, overlap };
    }
    if (best.overlap >= QUOTE_NEAR_MISS_OVERLAP) {
      nearMisses.push({ candidate, bestPassageId: best.passageId, overlap: best.overlap });
    } else {
      dropped.push({ candidate, reason: "no stored passage contains this text" });
    }
  }

  return { verified, nearMisses, dropped };
}

/**
 * Second (final) pass for strict-retry outputs: repaired spans run through
 * the SAME verifier against the full passage pool. Only exact substrings
 * come back; duplicates of already-verified quotes are filtered upstream.
 */
export function reverifyRepaired(
  repaired: { perspective: number; text: string }[],
  passages: QuotablePassage[],
  alreadyVerifiedNormalized: ReadonlySet<string>,
): { verified: VerifiedQuote[]; dropped: number } {
  const fresh: QuoteCandidate[] = repaired
    .map((repair) => ({ text: repair.text, perspective: repair.perspective }))
    .filter((candidate) => {
      const normalizedQuote = normalized(candidate.text);
      return normalizedQuote.length > 0 && !alreadyVerifiedNormalized.has(normalizedQuote);
    });
  const result = verifyQuoteCandidates(fresh, passages);
  return { verified: result.verified, dropped: result.dropped.length + result.nearMisses.length };
}

export { normalized as normalizeQuoteText };
