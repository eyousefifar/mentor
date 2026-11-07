import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { DbHandle } from "../client";
import { knowledgeUnits } from "../schema";
import { normalizeForMatch } from "../../chunker/normalize";

export type KnuRow = typeof knowledgeUnits.$inferSelect;

/** Dedup hash (docs/03 stage 6): sha256 of the normalized fact text. */
export function factHash(fact: string): string {
  return createHash("sha256").update(normalizeForMatch(fact)).digest("hex");
}

/**
 * Deterministic KNU id: the same fact extracted again (later batch, resumed
 * run, reindex) lands on the same row and accumulates evidence instead of
 * duplicating.
 */
export function knuIdFor(sourceId: string, hash: string): string {
  return `k_${createHash("sha256").update(`${sourceId}|${hash}`).digest("hex").slice(0, 20)}`;
}

export interface KnuWriteRow {
  id: string;
  sourceId: string;
  passageIds: string[];
  fact: string;
  /** derived situating context; never cited */
  summary: string | null;
  keywords: string[];
  entities: string[];
  locators: unknown[];
  related: RelatedEdge[];
  model: string;
  promptVersion: string;
  usage: { in: number; out: number };
  hash: string;
}

/** docs/01 related shape: [{knu_id, rel, note}] */
export interface RelatedEdge {
  knu_id: string;
  rel: string;
  note: string | null;
}

const RELATED_CAP = 20;

/** Union related edges by (knu_id, rel); contradicts survive, cap bounds size. */
export function unionRelated(
  existing: unknown,
  additions: RelatedEdge[],
): RelatedEdge[] {
  const parsed = parseJsonArray(existing) as RelatedEdge[];
  const seen = new Set<string>();
  const out: RelatedEdge[] = [];
  for (const edge of [...parsed, ...additions]) {
    if (typeof edge?.knu_id !== "string" || typeof edge?.rel !== "string") continue;
    const key = `${edge.knu_id}|${edge.rel}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ knu_id: edge.knu_id, rel: edge.rel, note: edge.note ?? null });
  }
  return out.slice(0, RELATED_CAP);
}

function parseJsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseStringArray(value: unknown): string[] {
  return (parseJsonArray(value) as unknown[]).filter(
    (item): item is string => typeof item === "string",
  );
}

/**
 * Upsert with evidence accumulation (docs/03 stage 6): on id conflict the
 * passage ids, locators, related edges, keywords and entities are unioned;
 * fact text, model, prompt version, and usage stay from the first write.
 */
export function upsertKnowledgeUnits(handle: DbHandle, rows: KnuWriteRow[]): void {
  if (rows.length === 0) return;
  handle.db.transaction((tx) => {
    for (const row of rows) {
      const existing = tx
        .select()
        .from(knowledgeUnits)
        .where(eq(knowledgeUnits.id, row.id))
        .all()[0];
      if (!existing) {
        tx.insert(knowledgeUnits)
          .values({
            id: row.id,
            sourceId: row.sourceId,
            passageIds: JSON.stringify(row.passageIds),
            fact: row.fact,
            summary: row.summary,
            keywords: JSON.stringify(row.keywords),
            entities: JSON.stringify(row.entities),
            locators: JSON.stringify(row.locators),
            related: JSON.stringify(row.related),
            model: row.model,
            promptVersion: row.promptVersion,
            usage: JSON.stringify(row.usage),
            hash: row.hash,
            isCurrent: 1,
          })
          .run();
        continue;
      }
      const unionIds = uniqueStrings([
        ...(parseJsonArray(existing.passageIds) as string[]),
        ...row.passageIds,
      ]);
      const unionLocators = uniqueByJson([
        ...(parseJsonArray(existing.locators) as unknown[]),
        ...row.locators,
      ]);
      tx.update(knowledgeUnits)
        .set({
          passageIds: JSON.stringify(unionIds),
          locators: JSON.stringify(unionLocators),
          keywords: JSON.stringify(
            uniqueStrings([...parseStringArray(existing.keywords), ...row.keywords]),
          ),
          entities: JSON.stringify(
            uniqueStrings([...parseStringArray(existing.entities), ...row.entities]),
          ),
          related: JSON.stringify(unionRelated(existing.related, row.related)),
          isCurrent: 1,
        })
        .where(eq(knowledgeUnits.id, row.id))
        .run();
    }
  });
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function uniqueByJson(values: unknown[]): unknown[] {
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const value of values) {
    const key = JSON.stringify(value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

/** Full current rows of a source, in id order (deterministic edge resolution). */
export function currentKnus(handle: DbHandle, sourceId: string): KnuRow[] {
  return handle.db
    .select()
    .from(knowledgeUnits)
    .where(and(eq(knowledgeUnits.sourceId, sourceId), eq(knowledgeUnits.isCurrent, 1)))
    .all()
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function countKnus(handle: DbHandle, sourceId: string, currentOnly = true): number {
  const where = currentOnly
    ? and(eq(knowledgeUnits.sourceId, sourceId), eq(knowledgeUnits.isCurrent, 1))
    : eq(knowledgeUnits.sourceId, sourceId);
  return handle.db.select({ id: knowledgeUnits.id }).from(knowledgeUnits).where(where).all()
    .length;
}

/** Current KNUs whose evidence references the passage (docs/10 panel link). */
export function knusForPassage(
  handle: DbHandle,
  sourceId: string,
  passageId: string,
): KnuRow[] {
  return currentKnus(handle, sourceId).filter((knu) =>
    parseStringArray(knu.passageIds).includes(passageId),
  );
}

/**
 * Reindex policy (docs/03): KNUs whose linked passages are ALL retired
 * become is_current=0. A KNU that accumulated passage ids across versions
 * stays current as long as any linked passage is current.
 */
export function markStaleKnus(
  handle: DbHandle,
  sourceId: string,
  currentPassageIds: ReadonlySet<string>,
): number {
  const rows = handle.db
    .select({ id: knowledgeUnits.id, passageIds: knowledgeUnits.passageIds })
    .from(knowledgeUnits)
    .where(and(eq(knowledgeUnits.sourceId, sourceId), eq(knowledgeUnits.isCurrent, 1)))
    .all();
  let stale = 0;
  for (const row of rows) {
    const passageIds = parseJsonArray(row.passageIds) as string[];
    const alive = passageIds.some((pid) => currentPassageIds.has(pid));
    if (alive) continue;
    handle.db
      .update(knowledgeUnits)
      .set({ isCurrent: 0 })
      .where(eq(knowledgeUnits.id, row.id))
      .run();
    stale += 1;
  }
  return stale;
}

/** Resolve passage-level relation edges onto KNU ids (docs/03 stage 6.3). */
export function applyResolvedRelations(
  handle: DbHandle,
  updates: { knuId: string; edges: RelatedEdge[] }[],
): void {
  handle.db.transaction((tx) => {
    for (const update of updates) {
      const existing = tx
        .select()
        .from(knowledgeUnits)
        .where(eq(knowledgeUnits.id, update.knuId))
        .all()[0];
      if (!existing || update.edges.length === 0) continue;
      tx.update(knowledgeUnits)
        .set({ related: JSON.stringify(unionRelated(existing.related, update.edges)) })
        .where(eq(knowledgeUnits.id, update.knuId))
        .run();
    }
  });
}
