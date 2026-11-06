import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { DbHandle } from "../client";
import { pages } from "../schema";
import type { DocPage } from "../../ingest/types";

/** Deterministic page id: re-parsing the same source rewrites the same rows. */
export function pageId(sourceId: string, pageNo: number): string {
  return `pg_${createHash("sha256").update(`${sourceId}|${pageNo}`).digest("hex").slice(0, 16)}`;
}

/**
 * Pages of a source are the adapter's view of the current version: fully
 * rewritten on every ingest attempt (idempotent under resume because ids
 * are deterministic). Passages, not pages, carry citations.
 */
export function replacePages(handle: DbHandle, sourceId: string, docPages: DocPage[]): void {
  handle.db.transaction((tx) => {
    tx.delete(pages).where(eq(pages.sourceId, sourceId)).run();
    if (docPages.length === 0) return;
    tx.insert(pages)
      .values(
        docPages.map((page) => ({
          id: pageId(sourceId, page.page),
          sourceId,
          pageNo: page.page,
          text: page.text,
        })),
      )
      .run();
  });
}

export function countPages(handle: DbHandle, sourceId: string): number {
  return handle.db.select({ id: pages.id }).from(pages).where(eq(pages.sourceId, sourceId)).all()
    .length;
}

/**
 * Full page text (docs/04 page-fetch tool): cheap, local, exact. The judge
 * must name the locator; the loop enforces the per-question fetch budget.
 */
export function getPage(handle: DbHandle, sourceId: string, pageNo: number) {
  const rows = handle.db
    .select()
    .from(pages)
    .where(and(eq(pages.sourceId, sourceId), eq(pages.pageNo, pageNo)))
    .all();
  return rows[0] ?? null;
}

export function countEmptyPages(handle: DbHandle, sourceId: string): number {
  const rows = handle.db
    .select({ text: pages.text })
    .from(pages)
    .where(eq(pages.sourceId, sourceId))
    .all();
  return rows.filter((row) => row.text.trim().length === 0).length;
}
