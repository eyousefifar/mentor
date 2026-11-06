import type { DocPage } from "../ingest/types";

/**
 * Locator derivation and validation (docs/03 stage 5, ANCHOR invariant 1):
 * a KNU locator is only ever stored when it fits inside the stored passage
 * row's bounds; otherwise the passage's own bounds are used. The model's
 * locators are hints, never truth.
 */

/** Stored shape of knowledge_units.locators entries (docs/01). */
export interface KnuLocator {
  page: number;
  line_start: number;
  line_end: number;
  /** absolute doc-text char range of the linked passage, when known */
  char_range: [number, number] | null;
}

/** The locator-bearing columns of a passage row (or draft). */
export interface PassageSpan {
  pageFrom: number | null;
  lineFrom: number | null;
  pageTo: number | null;
  lineTo: number | null;
  charStart: number | null;
  charEnd: number | null;
}

/**
 * True when `locator` points at a region inside the passage span. A passage
 * spanning pages keeps inclusive bounds on both ends; intermediate pages are
 * fully inside by construction.
 */
export function locatorWithinSpan(
  locator: { page: number; line_start: number; line_end: number },
  span: PassageSpan,
): boolean {
  const { pageFrom, lineFrom, pageTo, lineTo } = span;
  if (
    pageFrom === null || lineFrom === null || pageTo === null || lineTo === null ||
    pageFrom > pageTo
  ) {
    return false;
  }
  if (locator.page < pageFrom || locator.page > pageTo) return false;
  if (locator.line_start > locator.line_end) return false;
  if (locator.page === pageFrom && locator.line_start < lineFrom) return false;
  if (locator.page === pageTo && locator.line_end > lineTo) return false;
  return true;
}

/** 1-based line count of a page text (the assembler splits on "\n"). */
export function lineCountOf(pageText: string): number {
  if (pageText.length === 0) return 0;
  return pageText.split("\n").length;
}

/** Page number -> line count, for multi-page locator derivation. */
export function pageLineCounts(pages: DocPage[]): Map<number, number> {
  return new Map(pages.map((page) => [page.page, lineCountOf(page.text)]));
}

/**
 * The passage's own locators: one entry for a single-page span, the head
 * and tail pages for a multi-page span. char_range is the passage's own
 * char span in the assembled doc text.
 */
export function passageLocators(
  span: PassageSpan,
  lineCounts: ReadonlyMap<number, number>,
): KnuLocator[] {
  const { pageFrom, lineFrom, pageTo, lineTo, charStart, charEnd } = span;
  if (
    pageFrom === null || lineFrom === null || pageTo === null || lineTo === null ||
    pageFrom > pageTo
  ) {
    return [];
  }
  const charRange: [number, number] | null =
    charStart !== null && charEnd !== null ? [charStart, charEnd] : null;
  if (pageFrom === pageTo) {
    return [{ page: pageFrom, line_start: lineFrom, line_end: lineTo, char_range: charRange }];
  }
  const startLineEnd = lineCounts.get(pageFrom) ?? lineFrom;
  const out: KnuLocator[] = [
    { page: pageFrom, line_start: lineFrom, line_end: startLineEnd, char_range: charRange },
  ];
  for (let page = pageFrom + 1; page < pageTo; page++) {
    const end = lineCounts.get(page) ?? 1;
    if (end > 0) out.push({ page, line_start: 1, line_end: end, char_range: charRange });
  }
  out.push({ page: pageTo, line_start: 1, line_end: lineTo, char_range: charRange });
  return out;
}

/**
 * Effective KNU locators for a proposition (docs/03 stage 6 write path):
 * keep only model locators that fall inside the stored passage span; when
 * none survive (or the model returned none), fall back to the passage's own
 * bounds. Locators therefore always resolve against the passage row.
 */
export function resolveLocators(
  modelLocators: { page: number; line_start: number; line_end: number }[],
  span: PassageSpan,
  lineCounts: ReadonlyMap<number, number>,
): KnuLocator[] {
  const kept: KnuLocator[] = [];
  const seen = new Set<string>();
  for (const locator of modelLocators) {
    if (!locatorWithinSpan(locator, span)) continue;
    const charRange: [number, number] | null =
      span.charStart !== null && span.charEnd !== null ? [span.charStart, span.charEnd] : null;
    const entry: KnuLocator = {
      page: locator.page,
      line_start: locator.line_start,
      line_end: locator.line_end,
      char_range: charRange,
    };
    const key = JSON.stringify(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(entry);
  }
  if (kept.length === 0) return passageLocators(span, lineCounts);
  return kept;
}

/** Cosine similarity; 0 when either vector is degenerate. */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}
