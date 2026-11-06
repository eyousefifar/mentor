import { describe, expect, test } from "bun:test";
import { detectLocale, splitSentences } from "./sentences";
import { readFixture } from "../test-support";

describe("splitSentences (sbd + Intl.Segmenter fallback)", () => {
  test("splits plain English sentences with exact offsets", () => {
    const text = "The first move is quiet. The second is fast. The third is decisive.";
    const spans = splitSentences(text);
    expect(spans).toHaveLength(3);
    for (const span of spans) {
      expect(text.slice(span.start, span.end)).toBe(span.text);
    }
    // spans tile the input when nothing is skipped
    expect(spans.map((s) => s.text).join("")).toBe(text);
  });

  test("keeps abbreviations and decimals inside one sentence", () => {
    const text = "Dr. Adams paid 3.5 dollars for the map. Then he left.";
    const spans = splitSentences(text);
    expect(spans).toHaveLength(2);
    expect(spans[0].text).toContain("Dr. Adams paid 3.5 dollars");
  });

  test("Persian fixture paragraph yields more than one sentence (docs/09)", async () => {
    const md = new TextDecoder().decode(await readFixture("persian.md"));
    const paragraph = md
      .split("\n")
      .filter((line) => line.trim().length > 0 && !line.startsWith("#"))
      .join("\n");
    const spans = splitSentences(paragraph);
    expect(spans.length).toBeGreaterThan(1);
    for (const span of spans) {
      expect(paragraph.slice(span.start, span.end)).toBe(span.text);
    }
  });

  test("falls back to Intl.Segmenter when sbd returns a single span", () => {
    // No space after the period: sbd sees one span, Segmenter sees three.
    const text = "اول آرامش.دوم کوچک کردن مسئله.سوم انتخاب نهایی.";
    const spans = splitSentences(text);
    expect(spans.length).toBeGreaterThanOrEqual(2);
    for (const span of spans) {
      expect(text.slice(span.start, span.end)).toBe(span.text);
    }
  });

  test("falls back when hard newlines hide the sentence boundaries", () => {
    // sbd sees one span (single terminator at the end); Segmenter splits
    // on the line separators.
    const text = "First line of the verse\nSecond line of the verse\nThird line of the verse.";
    const spans = splitSentences(text);
    expect(spans.length).toBeGreaterThanOrEqual(2);
    for (const span of spans) {
      expect(text.slice(span.start, span.end)).toBe(span.text);
    }
  });

  test("falls back for newline-separated sentences without punctuation", () => {
    const text = "این جمله اول است\nاین جمله دوم است\nاین جمله سوم است";
    const spans = splitSentences(text);
    expect(spans.length).toBeGreaterThanOrEqual(2);
  });

  test("single sentence input stays a single span", () => {
    const text = "Only one sentence here.";
    expect(splitSentences(text)).toHaveLength(1);
  });

  test("empty and whitespace input yields no spans", () => {
    expect(splitSentences("")).toHaveLength(0);
    expect(splitSentences("   \n  ")).toHaveLength(0);
  });

  test("detectLocale recognizes Persian and CJK text", () => {
    expect(detectLocale("آرامش")).toBe("fa");
    expect(detectLocale("静かな朝")).toBe("zh");
    expect(detectLocale("A quiet morning")).toBe("en");
  });
});
