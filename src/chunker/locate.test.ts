import { describe, expect, test } from "bun:test";
import {
  cosineSimilarity,
  lineCountOf,
  locatorWithinSpan,
  pageLineCounts,
  passageLocators,
  resolveLocators,
  type PassageSpan,
} from "./locate";
import { normalizeForMatch } from "./normalize";

describe("locator containment (ANCHOR invariant 1)", () => {
  const span: PassageSpan = {
    pageFrom: 2,
    lineFrom: 4,
    pageTo: 3,
    lineTo: 9,
    charStart: 100,
    charEnd: 300,
  };

  test("inside the span on the start page", () => {
    expect(
      locatorWithinSpan({ page: 2, line_start: 4, line_end: 6 }, span),
    ).toBe(true);
  });

  test("inside the span on the end page", () => {
    expect(
      locatorWithinSpan({ page: 3, line_start: 1, line_end: 9 }, span),
    ).toBe(true);
  });

  test("outside: page before/after, lines beyond the bounds", () => {
    expect(
      locatorWithinSpan({ page: 1, line_start: 1, line_end: 2 }, span),
    ).toBe(false);
    expect(
      locatorWithinSpan({ page: 4, line_start: 1, line_end: 2 }, span),
    ).toBe(false);
    // line_start before the passage's first line on the start page
    expect(
      locatorWithinSpan({ page: 2, line_start: 3, line_end: 6 }, span),
    ).toBe(false);
    // line_end after the passage's last line on the end page
    expect(
      locatorWithinSpan({ page: 3, line_start: 1, line_end: 10 }, span),
    ).toBe(false);
    expect(
      locatorWithinSpan({ page: 2, line_start: 6, line_end: 4 }, span),
    ).toBe(false); // inverted range
  });

  test("null span bounds contain nothing", () => {
    const empty: PassageSpan = {
      pageFrom: null,
      lineFrom: null,
      pageTo: null,
      lineTo: null,
      charStart: null,
      charEnd: null,
    };
    expect(
      locatorWithinSpan({ page: 1, line_start: 1, line_end: 1 }, empty),
    ).toBe(false);
  });
});

describe("passage locators", () => {
  test("single-page span yields one locator with the passage char range", () => {
    const locators = passageLocators(
      { pageFrom: 1, lineFrom: 5, pageTo: 1, lineTo: 8, charStart: 10, charEnd: 90 },
      pageLineCounts([{ page: 1, text: "a\nb\nc\nd\ne\nf\ng\nh\ni\nj" }]),
    );
    expect(locators).toEqual([
      { page: 1, line_start: 5, line_end: 8, char_range: [10, 90] },
    ]);
  });

  test("multi-page span covers head page tail, intermediate pages, tail page head", () => {
    const locators = passageLocators(
      { pageFrom: 1, lineFrom: 8, pageTo: 3, lineTo: 2, charStart: 0, charEnd: 5 },
      pageLineCounts([
        { page: 1, text: "1\n2\n3\n4\n5\n6\n7\n8" },
        { page: 2, text: "x\ny\nz" },
        { page: 3, text: "a\nb" },
      ]),
    );
    expect(locators).toEqual([
      { page: 1, line_start: 8, line_end: 8, char_range: [0, 5] },
      { page: 2, line_start: 1, line_end: 3, char_range: [0, 5] },
      { page: 3, line_start: 1, line_end: 2, char_range: [0, 5] },
    ]);
  });

  test("line count and counts map", () => {
    expect(lineCountOf("a\nb\nc")).toBe(3);
    expect(lineCountOf("")).toBe(0);
  });
});

describe("resolveLocators keeps only passage-contained model hints", () => {
  const span: PassageSpan = {
    pageFrom: 1,
    lineFrom: 2,
    pageTo: 1,
    lineTo: 9,
    charStart: 0,
    charEnd: 10,
  };
  const counts = pageLineCounts([{ page: 1, text: "1\n2\n3\n4\n5\n6\n7\n8\n9" }]);

  test("keeps the contained model locator and dedupes", () => {
    const kept = resolveLocators(
      [
        { page: 1, line_start: 3, line_end: 5 },
        { page: 1, line_start: 3, line_end: 5 },
        { page: 1, line_start: 4, line_end: 6 },
      ],
      span,
      counts,
    );
    expect(kept).toEqual([
      { page: 1, line_start: 3, line_end: 5, char_range: [0, 10] },
      { page: 1, line_start: 4, line_end: 6, char_range: [0, 10] },
    ]);
  });

  test("falls back to the passage bounds when the model invented pages", () => {
    const kept = resolveLocators(
      [{ page: 999, line_start: 1, line_end: 1 }],
      span,
      counts,
    );
    expect(kept).toEqual([
      { page: 1, line_start: 2, line_end: 9, char_range: [0, 10] },
    ]);
  });
});

describe("cosine similarity", () => {
  test("identical, orthogonal, and degenerate vectors", () => {
    const a = [1, 0, 0];
    const b = [0, 1, 0];
    expect(cosineSimilarity(a, a)).toBeCloseTo(1, 12);
    expect(cosineSimilarity(a, b)).toBeCloseTo(0, 12);
    expect(cosineSimilarity(a, [0, 0, 0])).toBe(0);
    expect(cosineSimilarity(a, [1, 0])).toBe(0); // dim mismatch
  });

  test("near-parallel vectors exceed the 0.92 dedup threshold", () => {
    const unit = (v: number[]): number[] => {
      const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
      return v.map((x) => x / norm);
    };
    const v = unit([1, 0, 0]);
    const near = unit([1, 0.05, 0]);
    expect(cosineSimilarity(v, near)).toBeGreaterThan(0.92);
    expect(cosineSimilarity(v, unit([0.05, 1, 0]))).toBeLessThan(0.92);
  });
});

describe("normalizeForMatch", () => {
  test("casefold, whitespace collapse, and straight quotes", () => {
    expect(normalizeForMatch("  Attack\u00A0 by\nFIRE! ")).toBe("attack by fire!");
    expect(normalizeForMatch("\u201cSeam\u201d and \u2018wall\u2019")).toBe('"seam" and "wall"');
    expect(normalizeForMatch("Attacking\tby Fire")).toBe("attacking by fire");
  });
});
