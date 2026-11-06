import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";
import { parseHTML } from "linkedom";
import { buildMarkdownDoc } from "./markdown";
import { AdapterError, type SourceDoc } from "../types";

/**
 * Saved-web-article adapter (docs/02): readability (over linkedom, no jsdom)
 * extracts reader-mode content, turndown converts it to markdown, and the
 * markdown block builder produces structure + file-line locators of the
 * extracted document. Live URL fetching happens in the ingest job, not here.
 */
export function parseHtml(html: string, title?: string): SourceDoc {
  if (html.trim().length === 0) {
    throw new AdapterError("empty_html", "web article is empty");
  }

  const { document } = parseHTML(html);
  if (!document) {
    throw new AdapterError("invalid_html", "linkedom produced no document");
  }

  const warnings: string[] = [];
  let markdown: string | null = null;
  let articleTitle = title;
  try {
    const article = new Readability(document).parse();
    if (article?.content && article.content.trim().length > 0) {
      markdown = article.content;
      if (!articleTitle && article.title) articleTitle = article.title;
      if (article.textContent && article.textContent.trim().length < 200) {
        warnings.push("thin_extraction:readability");
      }
    }
  } catch (error) {
    warnings.push(`readability_failed:${String(error).slice(0, 120)}`);
  }

  if (markdown === null) {
    // Fallback: keep raw visible text so the source still ingests (partial).
    warnings.push("readability_failed:fallback_body_text");
    const body = document.querySelector("body");
    const text = (body?.textContent ?? "").replace(/\r\n?/g, "\n").trim();
    if (text.length === 0) {
      throw new AdapterError("unreadable_html", "no readable content in saved article");
    }
    markdown = text;
  }

  const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
  const md = turndown.turndown(markdown).trim();

  return buildMarkdownDoc(md, {
    kind: "web_article",
    title: articleTitle ?? "Saved article",
    warnings,
    meta: { extractor: "readability+turndown" },
  });
}
