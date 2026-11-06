import { fromMarkdown } from "mdast-util-from-markdown";
import type { List } from "mdast";
import { DocAssembler } from "../assemble";
import { AdapterError, type DocBlock, type SourceDoc, type SourceKind } from "../types";

interface HeadingFrame {
  level: number;
  /** "h1[1]/h2[1]" form up to and including this heading */
  path: string;
}

/**
 * Markdown adapter (docs/02): mdast AST positions become locators. Page is
 * always 1; lines are the source file's own 1-based line numbers. Headings
 * are boundaries (never passages); every other top-level node becomes a
 * block. Used directly for `markdown` sources and reused by the web_article
 * adapter behind readability+turndown.
 */
export function buildMarkdownDoc(
  text: string,
  opts: {
    kind: SourceKind;
    title: string;
    warnings?: string[];
    meta?: Record<string, string>;
  },
): SourceDoc {
  const assembler = new DocAssembler([{ page: 1, text }]);
  const blocks: DocBlock[] = [];

  let tree;
  try {
    tree = fromMarkdown(text);
  } catch (error) {
    throw new AdapterError("invalid_markdown", `mdast parse failed: ${String(error)}`);
  }

  const headingStack: HeadingFrame[] = [];
  /** sibling ordinal counters per heading scope, e.g. "h1[1]" -> paragraphs */
  const blockCounters = new Map<string, number>();
  const headingCounters = new Map<string, number>();

  const headingPathOf = (level: number): string => {
    while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
      headingStack.pop();
    }
    const parent = headingStack.length > 0 ? headingStack[headingStack.length - 1].path : "";
    const key = `${parent}|h${level}`;
    const ordinal = (headingCounters.get(key) ?? 0) + 1;
    headingCounters.set(key, ordinal);
    const path = `${parent}${parent ? "/" : ""}h${level}[${ordinal}]`;
    headingStack.push({ level, path });
    return path;
  };

  const blockPath = (prefix: string, tag: string): string => {
    const key = prefix ? `${prefix}|${tag}` : `|${tag}`;
    const ordinal = (blockCounters.get(key) ?? 0) + 1;
    blockCounters.set(key, ordinal);
    // Paragraph counters scope to the current heading section (docs/03:
    // node_path example "h1[2]/h2[1]/p[7]" counts siblings per section).
    return `${prefix}${prefix ? "/" : ""}${tag}[${ordinal}]`;
  };

  const keysFor = (node: {
    position?: { start: { line: number }; end: { line: number } };
  }): { page: number; line: number }[] => {
    if (!node.position) return [];
    const keys: { page: number; line: number }[] = [];
    for (let line = node.position.start.line; line <= node.position.end.line; line++) {
      keys.push({ page: 1, line });
    }
    return keys;
  };

  for (const node of tree.children) {
    if (node.type === "heading") {
      headingPathOf(node.depth);
      continue;
    }
    const headingPath = headingStack.length > 0 ? headingStack[headingStack.length - 1].path : "";
    if (!node.position) continue;

    let tag = "p";
    const type: DocBlock["type"] = "paragraph";
    if (node.type === "code") tag = "code";
    else if (node.type === "list") tag = (node as List).ordered ? "ol" : "ul";
    else if (node.type === "blockquote") tag = "quote";

    const block = assembler.block(type, blockPath(headingPath, tag), headingPath, keysFor(node));
    // Skip blocks with no visible text (e.g. an empty html node).
    if (block && block.text.trim().length > 0) blocks.push(block);
  }

  return {
    kind: opts.kind,
    title: opts.title,
    pages: assembler.pages,
    blocks,
    warnings: opts.warnings ?? [],
    meta: opts.meta ?? {},
  };
}

export function parseMarkdown(text: string, title?: string): SourceDoc {
  if (text.trim().length === 0) {
    throw new AdapterError("empty_document", "markdown source is empty");
  }
  const firstHeading = /^#\s+(.+)$/m.exec(text);
  return buildMarkdownDoc(text, {
    kind: "markdown",
    title: title ?? firstHeading?.[1]?.trim() ?? "Untitled note",
  });
}
