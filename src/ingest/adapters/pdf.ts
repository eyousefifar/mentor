import { getDocumentProxy } from "unpdf";
import { DocAssembler } from "../assemble";
import { AdapterError, type DocBlock, type SourceDoc } from "../types";

interface PdfTextItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
}

interface PdfLine {
  y: number;
  fontSize: number;
  text: string;
}

const Y_TOLERANCE = 2.0;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * PDF adapter (docs/02, docs/03 stage 1): unpdf (worker-free pdf.js) gives
 * text items with transform coordinates; items are grouped into lines by
 * baseline y, lines into paragraphs by vertical gap, and oversized lines
 * become headings. Line numbers are 1-based per page, top to bottom.
 * Scanned pages with no text layer are flagged `ocr_unsupported` (OCR is
 * explicitly out of v1 scope; source status becomes `partial`).
 */
export async function parsePdf(bytes: Uint8Array, title?: string): Promise<SourceDoc> {
  let pdf;
  try {
    pdf = await getDocumentProxy(bytes);
  } catch (error) {
    throw new AdapterError("invalid_pdf", `pdf parse failed: ${String(error)}`);
  }

  let metaTitle: string | undefined;
  try {
    const meta = await pdf.getMetadata();
    const value = (meta.info as { Title?: unknown } | undefined)?.Title;
    if (typeof value === "string" && value.trim().length > 0) metaTitle = value.trim();
  } catch {
    // metadata is optional
  }

  const pageCount = pdf.numPages;
  if (!Number.isFinite(pageCount) || pageCount < 1) {
    throw new AdapterError("invalid_pdf", "pdf has no pages");
  }

  const warnings: string[] = [];
  const pageTexts: { page: number; text: string }[] = [];
  const pageLines: PdfLine[][] = [];

  for (let pageNo = 1; pageNo <= pageCount; pageNo++) {
    const page = await pdf.getPage(pageNo);
    const content = await page.getTextContent();
    // pdf.js items are TextItem | TextMarkedContent; keep text items only.
    const items = (content.items as unknown[]).filter(
      (item): item is PdfTextItem =>
        typeof item === "object" &&
        item !== null &&
        "str" in item &&
        typeof (item as { str?: unknown }).str === "string" &&
        (item as { str: string }).str.length > 0,
    );

    if (items.length === 0) {
      warnings.push(`ocr_unsupported:page ${pageNo}`);
      pageTexts.push({ page: pageNo, text: "" });
      pageLines.push([]);
      continue;
    }

    // Cluster items into visual lines: sort top->bottom then left->right,
    // fold items whose baseline y is within tolerance into one line.
    const sorted = [...items].sort((a, b) => {
      const ya = a.transform[5];
      const yb = b.transform[5];
      if (Math.abs(ya - yb) > Y_TOLERANCE) return yb - ya;
      return a.transform[4] - b.transform[4];
    });

    const lines: PdfLine[] = [];
    let bucket: PdfTextItem[] = [];
    let bucketY = sorted[0].transform[5];
    const flushBucket = () => {
      if (bucket.length === 0) return;
      bucket.sort((a, b) => a.transform[4] - b.transform[4]);
      let text = "";
      let cursor = Number.NaN;
      let fontSize = 0;
      for (const item of bucket) {
        const x = item.transform[4];
        const size = Math.abs(item.transform[3]) || item.height || 10;
        fontSize = Math.max(fontSize, size);
        if (!Number.isNaN(cursor) && x - cursor > size * 0.15 && !text.endsWith(" ")) {
          text += " ";
        }
        text += item.str;
        cursor = x + item.width;
      }
      lines.push({
        y: bucketY,
        fontSize,
        text: text.replace(/\s{2,}/g, " ").trim(),
      });
      bucket = [];
    };

    for (const item of sorted) {
      const y = item.transform[5];
      if (Math.abs(y - bucketY) <= Y_TOLERANCE) {
        bucket.push(item);
      } else {
        flushBucket();
        bucketY = y;
        bucket = [item];
      }
    }
    flushBucket();

    pageLines.push(lines);
    pageTexts.push({ page: pageNo, text: lines.map((l) => l.text).join("\n") });
  }

  if (pageLines.every((lines) => lines.length === 0)) {
    throw new AdapterError(
      "no_text_layer",
      "pdf has no extractable text on any page (scanned document)",
    );
  }

  const assembler = new DocAssembler(pageTexts);
  const blocks: DocBlock[] = [];

  // Heading threshold: a line significantly larger than the median font size
  // (docs/03: headings are boundaries, never content blocks).
  const allSizes = pageLines.flatMap((lines) => lines.map((l) => l.fontSize));
  const medianSize = median(allSizes) || 10;

  const headingStack: { level: number; path: string }[] = [];
  const counters = new Map<string, number>();
  const nextOrdinal = (key: string): number => {
    const n = (counters.get(key) ?? 0) + 1;
    counters.set(key, n);
    return n;
  };

  // Paragraph ordinals continue across pages within a section and reset
  // only at heading boundaries.
  let paraCount = 0;

  for (let pageNo = 1; pageNo <= pageCount; pageNo++) {
    const lines = pageLines[pageNo - 1];
    if (!lines || lines.length === 0) continue;

    const gaps: number[] = [];
    for (let i = 1; i < lines.length; i++) gaps.push(lines[i - 1].y - lines[i].y);
    const medianGap = median(gaps.filter((g) => g > 0));

    let paragraphKeys: { page: number; line: number }[] = [];
    const flushParagraph = () => {
      if (paragraphKeys.length === 0) return;
      const headingPath = headingStack.length > 0 ? headingStack[headingStack.length - 1].path : "";
      paraCount += 1;
      const path = `${headingPath}${headingPath ? "/" : ""}p[${paraCount}]`;
      const block = assembler.block("paragraph", path, headingPath, paragraphKeys);
      if (block && block.text.trim().length > 0) blocks.push(block);
      paragraphKeys = [];
    };

    lines.forEach((line, index) => {
      const isHeading = line.fontSize >= medianSize * 1.3 && line.text.length <= 120;
      if (isHeading) {
        flushParagraph();
        const ratio = line.fontSize / medianSize;
        const level = ratio >= 1.6 ? 1 : 2;
        while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
          headingStack.pop();
        }
        const parent = headingStack.length > 0 ? headingStack[headingStack.length - 1].path : "";
        const ordinal = nextOrdinal(`${parent}|h${level}`);
        const path = `${parent}${parent ? "/" : ""}h${level}[${ordinal}]`;
        headingStack.push({ level, path });
        counters.set(`${path}|p`, 0);
        paraCount = 0;
        return;
      }
      if (index > 0) {
        const gap = lines[index - 1].y - line.y;
        const sizeJump = Math.abs(lines[index - 1].fontSize - line.fontSize) > 1.0;
        if (sizeJump || (medianGap > 0 && gap > medianGap * 1.6)) {
          flushParagraph();
        }
      }
      paragraphKeys.push({ page: pageNo, line: index + 1 });
    });
    flushParagraph();
  }

  return {
    kind: "pdf",
    title: title ?? metaTitle ?? "Untitled PDF",
    pages: assembler.pages,
    blocks,
    warnings,
    meta: { pages: String(pageCount) },
  };
}
