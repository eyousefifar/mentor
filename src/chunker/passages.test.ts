import { describe, expect, test } from "bun:test";
import { DocAssembler } from "../ingest/assemble";
import type { SourceDoc } from "../ingest/types";
import { buildPassages } from "./passages";
import { CHUNK_POLICY, TEST_POLICY, readFixture } from "../test-support";
import { parseSource } from "../ingest/adapters";

function syntheticDoc(blocks: { headingPath: string; text: string }[]): SourceDoc {
  const pageText = blocks.map((b) => b.text).join("\n\n");
  let cursor = 0;
  const docBlocks = blocks.map((block, i) => {
    const start = cursor;
    const end = start + block.text.length;
    cursor = end + 2;
    return {
      type: "paragraph" as const,
      path: `${block.headingPath}${block.headingPath ? "/" : ""}p[${i + 1}]`,
      headingPath: block.headingPath,
      text: block.text,
      charStart: start,
      charEnd: end,
      lines: [{ page: 1, line: i + 1, text: block.text }],
    };
  });
  return {
    kind: "markdown",
    title: "synthetic",
    pages: [{ page: 1, text: pageText }],
    blocks: docBlocks,
    warnings: [],
    meta: {},
  };
}

describe("buildPassages (stage 2, deterministic)", () => {
  test("passage text is always an exact slice at its char offsets", async () => {
    for (const fixture of ["notes.md", "captions.vtt", "article.html"]) {
      const bytes = await readFixture(fixture);
      const kind = fixture.endsWith(".vtt")
        ? "youtube"
        : fixture.endsWith(".html")
          ? "web_article"
          : "markdown";
      const doc = await parseSource(kind, bytes);
      const assembler = new DocAssembler(doc.pages);
      for (const draft of buildPassages(doc)) {
        expect(assembler.text.slice(draft.charStart, draft.charEnd)).toBe(draft.text);
      }
    }
  });

  test("passages never cross a section (heading) boundary", () => {
    const doc = syntheticDoc([
      { headingPath: "h1[1]", text: "First section content. " + "Word ".repeat(80) + "." },
      { headingPath: "h1[2]", text: "Second section content. " + "Idea ".repeat(80) + "." },
    ]);
    const drafts = buildPassages(doc);
    expect(drafts.length).toBeGreaterThanOrEqual(2);
    expect(drafts.some((d) => d.nodePath.startsWith("h1[1]"))).toBe(true);
    expect(drafts.some((d) => d.nodePath.startsWith("h1[2]"))).toBe(true);
    for (const draft of drafts) {
      expect(draft.nodePath.includes("h1[1]") && draft.nodePath.includes("h1[2]")).toBe(false);
    }
  });

  test("packing respects the token range (target then soft max)", () => {
    const paragraphs = Array.from(
      { length: 8 },
      (_, i) => `Paragraph ${i} about the ground. ${"ground truth ".repeat(20)}`,
    );
    const doc = syntheticDoc(paragraphs.map((text) => ({ headingPath: "h1[1]", text })));
    const drafts = buildPassages(doc, { policy: TEST_POLICY });
    expect(drafts.length).toBeGreaterThan(1);
    for (const draft of drafts) {
      // Hard cap can only be exceeded by a single oversize sentence.
      expect(draft.tokenCount).toBeLessThanOrEqual(TEST_POLICY.hardMaxTokens + 20);
    }
  });

  test("forced split chops an oversize block with overlap and exact slices", () => {
    const sentence = "The corridor narrows and the plan must bend with it. ";
    const text = sentence.repeat(40); // well over the hard cap
    const doc = syntheticDoc([{ headingPath: "", text: text.trim() }]);
    const drafts = buildPassages(doc, { policy: TEST_POLICY });
    expect(drafts.length).toBeGreaterThanOrEqual(2);
    for (const draft of drafts) {
      expect(draft.text.length).toBeGreaterThan(0);
      expect(doc.pages[0].text.slice(draft.charStart, draft.charEnd)).toBe(draft.text);
      expect(draft.nodePath).toContain("part[");
    }
    // Overlap: consecutive forced parts share char range, and still advance.
    for (let i = 1; i < drafts.length; i++) {
      expect(drafts[i].charStart).toBeLessThan(drafts[i - 1].charEnd);
      expect(drafts[i].charStart).toBeGreaterThan(drafts[i - 1].charStart);
    }
  });

  test("document hash is stable for identical text", async () => {
    const bytes = await readFixture("notes.md");
    const doc = await parseSource("markdown", bytes);
    const a = buildPassages(doc, { policy: CHUNK_POLICY });
    const b = buildPassages(doc, { policy: CHUNK_POLICY });
    expect(a.map((d) => d.hash)).toEqual(b.map((d) => d.hash));
  });

  test("empty document yields no drafts", () => {
    expect(buildPassages({ ...syntheticDoc([]), blocks: [] })).toEqual([]);
  });
});
