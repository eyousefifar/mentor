import type { DocBlock, DocLine, DocPage } from "./types";

interface LineEntry {
  start: number;
  end: number;
  page: number;
  line: number;
  text: string;
}

/**
 * Builds the doc text (pages joined by "\n\n") plus the line registry, then
 * hands out blocks as exact slices of that text. This is what makes
 * `passage.text === docText.slice(charStart, charEnd)` hold for every
 * passage, which the quote verifier later depends on (ANCHOR invariant 1).
 */
export class DocAssembler {
  readonly pages: DocPage[];
  /** pages joined with "\n\n"; the coordinate space of every char offset */
  readonly text: string;
  private readonly entries: LineEntry[];
  private readonly byKey = new Map<string, LineEntry>();

  constructor(pageTexts: DocPage[]) {
    this.pages = pageTexts;
    this.entries = [];
    this.byKey = new Map();
    let cursor = 0;
    for (const page of pageTexts) {
      const rawLines = page.text.split("\n");
      rawLines.forEach((lineText, i) => {
        const start = cursor;
        const end = start + lineText.length;
        const entry: LineEntry = { start, end, page: page.page, line: i + 1, text: lineText };
        this.entries.push(entry);
        this.byKey.set(`${entry.page}:${entry.line}`, entry);
        cursor = end + 1; // the "\n" between lines of one page
      });
      cursor += 1; // one of the two "\n" page separators; loop adds the other
    }
    this.text = pageTexts.map((p) => p.text).join("\n\n");
  }

  /**
   * (page, line) of the line containing `offset`. Offsets that fall in the
   * tiny gaps between pages resolve to the preceding line.
   */
  locate(offset: number): { page: number; line: number } {
    if (this.entries.length === 0) return { page: 1, line: 1 };
    const clamped = Math.max(0, Math.min(offset, this.text.length - 1));
    let lo = 0;
    let hi = this.entries.length - 1;
    let found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.entries[mid].start <= clamped) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const entry = this.entries[found];
    return { page: entry.page, line: entry.line };
  }

  /**
   * Build one block from a contiguous run of line keys (1-based line numbers
   * within their pages). The text is the exact slice covering the run,
   * including any whitespace between the lines.
   */
  block(
    type: DocBlock["type"],
    path: string,
    headingPath: string,
    keys: { page: number; line: number }[],
  ): DocBlock | null {
    const ordered: LineEntry[] = [];
    for (const key of keys) {
      const entry = this.byKey.get(`${key.page}:${key.line}`);
      if (entry) ordered.push(entry);
    }
    if (ordered.length === 0) return null;

    const charStart = ordered[0].start;
    const charEnd = ordered[ordered.length - 1].end;
    const lines: DocLine[] = ordered.map((entry) => ({
      page: entry.page,
      line: entry.line,
      text: entry.text,
    }));
    return {
      type,
      path,
      headingPath,
      text: this.text.slice(charStart, charEnd),
      charStart,
      charEnd,
      lines,
    };
  }

  /** All line keys of a page, 1-based, in order (for cue-style sources). */
  pageKeys(page: number): { page: number; line: number }[] {
    const keys: { page: number; line: number }[] = [];
    for (const entry of this.entries) {
      if (entry.page === page) keys.push({ page: entry.page, line: entry.line });
    }
    return keys;
  }
}
