/** Source kinds (ANCHOR invariant 11). */
export type SourceKind = "pdf" | "youtube" | "markdown" | "web_article";

export const SOURCE_KINDS: readonly SourceKind[] = ["pdf", "youtube", "markdown", "web_article"];

/**
 * One physical/logical line of the source. (page, line) is the locator
 * coordinate system of a source: PDF pages are real pages, lines are
 * y-derived rows; markdown/web use page 1 with file-line numbers; saved
 * YouTube captions use one page per cue with a single line.
 */
export interface DocLine {
  page: number;
  line: number;
  text: string;
}

/**
 * A structural content block (paragraph, caption cue). Headings are
 * boundaries, not blocks. `text` is always an exact slice of the doc text
 * at [charStart, charEnd).
 */
export interface DocBlock {
  type: "paragraph" | "cue";
  /** structural path including this block: "h1[1]/h2[1]/p[2]" or "cue[3]" */
  path: string;
  /** enclosing headings only ("h1[1]/h2[1]"), "" at document root */
  headingPath: string;
  text: string;
  charStart: number;
  charEnd: number;
  lines: DocLine[];
}

/** Row shape for the `pages` truth table (docs/01). */
export interface DocPage {
  page: number;
  text: string;
}

/**
 * Normalized adapter output (docs/01 module rules): bytes -> SourceDoc.
 * Adapters never call LLMs; locators are derived here, never later.
 */
export interface SourceDoc {
  kind: SourceKind;
  title: string;
  pages: DocPage[];
  blocks: DocBlock[];
  /** e.g. "ocr_unsupported:page 3" for scanned pages with no text layer */
  warnings: string[];
  /** adapter notes (video id, url, extractor); transient, not persisted */
  meta: Record<string, string>;
}

/** Thrown by adapters on unparseable input; maps to sources.status=failed. */
export class AdapterError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AdapterError";
    this.code = code;
  }
}
