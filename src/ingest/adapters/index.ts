import type { SourceKind, SourceDoc } from "../types";
import { parseCaptions } from "./captions";
import { parseHtml } from "./html";
import { parseMarkdown } from "./markdown";
import { parsePdf } from "./pdf";

export interface ParseOptions {
  title?: string;
}

/**
 * Dispatch bytes to the adapter for `kind` (docs/01 module rules: src/ingest
 * owns bytes -> normalized SourceDoc; adapters never call LLMs).
 */
export async function parseSource(
  kind: SourceKind,
  bytes: Uint8Array,
  opts: ParseOptions = {},
): Promise<SourceDoc> {
  const text = new TextDecoder().decode(bytes);
  switch (kind) {
    case "pdf":
      return parsePdf(bytes, opts.title);
    case "youtube":
      return parseCaptions(text, opts.title);
    case "markdown":
      return parseMarkdown(text, opts.title);
    case "web_article":
      return parseHtml(text, opts.title);
  }
}

/**
 * Content sniffing used when no explicit kind is given: %PDF magic, WEBVTT
 * header, HTML doctype/tag prefix; everything else is markdown/plain text.
 */
export function detectKind(fileName?: string, bytes?: Uint8Array): SourceKind | null {
  if (bytes && bytes.length >= 5) {
    const head = new TextDecoder().decode(bytes.slice(0, 512));
    if (head.startsWith("%PDF-")) return "pdf";
    if (head.replace(/^\uFEFF/, "").trimStart().startsWith("WEBVTT")) return "youtube";
    if (/^\s*<(?:!doctype\s+html|html[\s>])/i.test(head)) return "web_article";
  }
  const ext = fileName ? fileName.toLowerCase().split(".").pop() : undefined;
  switch (ext) {
    case "pdf":
      return "pdf";
    case "vtt":
      return "youtube";
    case "html":
    case "htm":
      return "web_article";
    case "md":
    case "markdown":
    case "txt":
      return "markdown";
    default:
      return null;
  }
}

export { AdapterError } from "../types";
