import { describe, expect, test } from "bun:test";
import { detectKind, parseSource } from "./adapters";
import { parseCaptions } from "./adapters/captions";
import { parseMarkdown } from "./adapters/markdown";
import { parsePdf } from "./adapters/pdf";
import { AdapterError } from "./types";
import { readFixture } from "../test-support";

/** Minimal single/multi-page PDF builder (same approach as the generator). */
function makePdf(pages: string[][]): Uint8Array {
  const objects: string[] = [];
  const pageIds: number[] = [];
  const contentIds: number[] = [];
  // 1 catalog, 2 pages tree, font = 3, then page/content pairs from 4.
  let next = 4;
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    const pageId = next++;
    const contentId = next++;
    pageIds.push(pageId);
    contentIds.push(contentId);
  }
  objects[0] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[2] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pages.forEach((lines, i) => {
    const content = lines.length
      ? `BT\n${lines.map((l) => `1 0 0 1 72 ${740 - i * 0 - lines.indexOf(l) * 16} Tm\n/F1 11 Tf\n(${l}) Tj`).join("\n")}\nET`
      : "BT\nET";
    objects[pageIds[i] - 1] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentIds[i]} 0 R >>`;
    objects[contentIds[i] - 1] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefStart = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("detectKind", () => {
  test("sniffs pdf magic, WEBVTT header, and html doctype", () => {
    expect(detectKind(undefined, new TextEncoder().encode("%PDF-1.4 ..."))).toBe("pdf");
    expect(detectKind(undefined, new TextEncoder().encode("WEBVTT\n\n1\n00:00"))).toBe("youtube");
    expect(detectKind(undefined, new TextEncoder().encode("<!DOCTYPE html><html>"))).toBe(
      "web_article",
    );
    expect(detectKind(undefined, new TextEncoder().encode("# Just notes"))).toBeNull();
  });

  test("falls back to file extension", () => {
    expect(detectKind("book.pdf")).toBe("pdf");
    expect(detectKind("captions.vtt")).toBe("youtube");
    expect(detectKind("page.HTML")).toBe("web_article");
    expect(detectKind("notes.md")).toBe("markdown");
    expect(detectKind("notes.txt")).toBe("markdown");
    expect(detectKind("blob.bin")).toBeNull();
  });
});

describe("markdown adapter", () => {
  test("headings are boundaries, paragraphs carry file-line locators", async () => {
    const doc = parseMarkdown(new TextDecoder().decode(await readFixture("notes.md")));
    expect(doc.pages).toHaveLength(1);
    expect(doc.blocks.map((b) => b.path)).toEqual([
      "h1[1]/h2[1]/p[1]",
      "h1[1]/h2[1]/p[2]",
      "h1[1]/h2[2]/p[1]",
      "h1[1]/h2[2]/p[2]",
    ]);
    const first = doc.blocks[0];
    expect(first.lines[0]).toMatchObject({ page: 1, line: 5 });
    expect(first.lines[first.lines.length - 1]).toMatchObject({ page: 1, line: 7 });
    expect(doc.title).toBe("On Strategy");
  });

  test("empty markdown is an AdapterError", () => {
    expect(() => parseMarkdown("   ")).toThrow(AdapterError);
  });
});

describe("captions adapter", () => {
  test("cues become pages with timestamps in meta", () => {
    const vtt = [
      "WEBVTT",
      "",
      "1",
      "00:00:01.000 --> 00:00:04.200",
      "First spoken line here.",
      "",
      "2",
      "00:00:04.500 --> 00:00:08.000",
      "Second spoken <b>line</b> with markup.",
      "",
    ].join("\n");
    const doc = parseCaptions(vtt);
    expect(doc.kind).toBe("youtube");
    expect(doc.pages.map((p) => p.page)).toEqual([1, 2]);
    expect(doc.blocks.map((b) => b.path)).toEqual(["cue[1]", "cue[2]"]);
    expect(doc.blocks[1].text).toBe("Second spoken line with markup.");
    expect(doc.meta["cue:1"]).toBe("00:00:01.000 --> 00:00:04.200");
  });

  test("consecutive duplicate cue texts (rolling captions) are deduped", () => {
    const vtt = [
      "WEBVTT",
      "",
      "00:00:01.000 --> 00:00:04.000",
      "Same rolling text",
      "",
      "00:00:04.100 --> 00:00:07.000",
      "Same rolling text",
      "",
      "00:00:07.100 --> 00:00:09.000",
      "A new line at last",
      "",
    ].join("\n");
    const doc = parseCaptions(vtt);
    expect(doc.blocks.map((b) => b.text)).toEqual(["Same rolling text", "A new line at last"]);
    expect(doc.pages).toHaveLength(2); // dedup happens before page numbering
  });

  test("non-VTT input is rejected", () => {
    expect(() => parseCaptions("just some text")).toThrow(AdapterError);
    expect(() => parseCaptions("WEBVTT\n\nnothing usable")).toThrow(AdapterError);
  });
});

describe("pdf adapter", () => {
  test("derives lines by y and flags pages without a text layer", async () => {
    const bytes = makePdf([
      ["First line of page one.", "Second line of page one."],
      [],
    ]);
    const doc = await parsePdf(bytes);
    expect(doc.pages).toHaveLength(2);
    expect(doc.pages[0].text.split("\n")).toHaveLength(2);
    expect(doc.warnings).toEqual(["ocr_unsupported:page 2"]);
    expect(doc.blocks[0].lines[0]).toMatchObject({ page: 1, line: 1 });
  });

  test("garbage bytes are rejected as invalid pdf", async () => {
    await expect(parsePdf(new TextEncoder().encode("not a pdf"))).rejects.toBeInstanceOf(
      AdapterError,
    );
  });

  test("committed fixture parses with the real pdf.js path", async () => {
    const doc = await parseSource("pdf", await readFixture("book-sample.pdf"));
    expect(doc.pages).toHaveLength(2);
    expect(doc.title).toBe("Laying Plans - Fixture");
    expect(doc.warnings).toEqual([]);
    // Title line (20pt) is a heading boundary, not a content block.
    expect(doc.blocks[0].headingPath).toBe("h1[1]");
    expect(doc.blocks[0].lines[0]).toMatchObject({ page: 1, line: 2 });
  });
});
