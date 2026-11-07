import { createHash } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { DbHandle } from "../client";
import { memoryEvents, memoryFacts } from "../schema";
import { normalizeForMatch } from "../../chunker/normalize";

export type MemoryFactRow = typeof memoryFacts.$inferSelect;
export type MemoryEventRow = typeof memoryEvents.$inferSelect;

export const MEMORY_FACT_TYPES = [
  "identity",
  "preference",
  "relationship",
  "goal",
  "event",
  "coping_pattern",
  "boundary",
] as const;
export type MemoryFactType = (typeof MEMORY_FACT_TYPES)[number];

export const MEMORY_FACT_STATUSES = ["active", "superseded", "expired", "flagged"] as const;
export type MemoryFactStatus = (typeof MEMORY_FACT_STATUSES)[number];

export const MEMORY_OPS = ["ADD", "UPDATE", "SUPERSEDE", "DELETE", "SKIP"] as const;
export type MemoryOp = (typeof MEMORY_OPS)[number];

const nowIso = () => new Date().toISOString();

/** Content hash shared by every dedup path (KNU dedup uses the same idea). */
export function factHash(content: string): string {
  return createHash("sha256").update(normalizeForMatch(content)).digest("hex");
}

export interface InsertMemoryFactInput {
  id?: string;
  type: MemoryFactType | string;
  subject: string;
  predicate: string;
  content: string;
  validFrom?: string | null;
  validUntil?: string | null;
  status?: MemoryFactStatus | string;
  decayClass?: "none" | "slow" | "temporary" | null;
  confidence?: number | null;
  sourceMessageId?: string | null;
}

export function insertMemoryFact(handle: DbHandle, input: InsertMemoryFactInput): MemoryFactRow {
  const row = {
    id: input.id ?? `f_${nanoid(12)}`,
    type: input.type,
    subject: input.subject,
    predicate: input.predicate,
    content: input.content,
    validFrom: input.validFrom ?? nowIso(),
    validUntil: input.validUntil ?? null,
    status: input.status ?? "active",
    decayClass: input.decayClass ?? "none",
    supersededBy: null,
    lastAccessed: null,
    confidence: input.confidence ?? null,
    sourceMessageId: input.sourceMessageId ?? null,
    hash: factHash(input.content),
  };
  handle.db.insert(memoryFacts).values(row).run();
  return getMemoryFact(handle, row.id) as MemoryFactRow;
}

export function getMemoryFact(handle: DbHandle, id: string): MemoryFactRow | null {
  return handle.db.select().from(memoryFacts).where(eq(memoryFacts.id, id)).all()[0] ?? null;
}

export interface ListMemoryFactsOpts {
  statuses?: string[];
  types?: string[];
  limit?: number;
}

export function listMemoryFacts(handle: DbHandle, opts: ListMemoryFactsOpts = {}): MemoryFactRow[] {
  const conditions = [];
  if (opts.statuses && opts.statuses.length > 0) {
    conditions.push(inArray(memoryFacts.status, opts.statuses));
  }
  if (opts.types && opts.types.length > 0) {
    conditions.push(inArray(memoryFacts.type, opts.types));
  }
  const query = handle.db.select().from(memoryFacts);
  const filtered = conditions.length > 0 ? query.where(and(...conditions)) : query;
  return filtered
    .orderBy(desc(memoryFacts.createdAt), desc(memoryFacts.id))
    .limit(opts.limit ?? 500)
    .all();
}

export function listActiveFacts(handle: DbHandle): MemoryFactRow[] {
  return listMemoryFacts(handle, { statuses: ["active"], limit: 1000 });
}

export function countFlaggedFacts(handle: DbHandle): number {
  const row = handle.db
    .select({ n: sql<number>`count(*)` })
    .from(memoryFacts)
    .where(eq(memoryFacts.status, "flagged"))
    .all()[0];
  return row?.n ?? 0;
}

export interface UpdateMemoryFactPatch {
  type?: string;
  subject?: string;
  predicate?: string;
  content?: string;
  validFrom?: string | null;
  validUntil?: string | null;
  status?: MemoryFactStatus | string;
  decayClass?: "none" | "slow" | "temporary" | null;
  supersededBy?: string | null;
  lastAccessed?: string | null;
  confidence?: number | null;
}

/** Patch a fact row. Hash follows content; callers write their own audit rows. */
export function updateMemoryFact(
  handle: DbHandle,
  id: string,
  patch: UpdateMemoryFactPatch,
): MemoryFactRow | null {
  const set: Record<string, unknown> = { ...patch };
  if (patch.content !== undefined) set.hash = factHash(patch.content);
  if (Object.keys(set).length === 0) return getMemoryFact(handle, id);
  handle.db.update(memoryFacts).set(set).where(eq(memoryFacts.id, id)).run();
  return getMemoryFact(handle, id);
}

/** Touch last_accessed for facts included in an injection block (docs/05). */
export function touchLastAccessed(handle: DbHandle, ids: string[], atIso: string): void {
  if (ids.length === 0) return;
  handle.db
    .update(memoryFacts)
    .set({ lastAccessed: atIso })
    .where(inArray(memoryFacts.id, ids))
    .run();
}

export interface InsertMemoryEventInput {
  memoryFactId: string;
  op: MemoryOp | string;
  reason?: string | null;
  payload?: unknown;
  ts?: string;
}

export function insertMemoryEvent(handle: DbHandle, input: InsertMemoryEventInput): MemoryEventRow {
  const id = `me_${nanoid(12)}`;
  handle.db
    .insert(memoryEvents)
    .values({
      id,
      memoryFactId: input.memoryFactId,
      op: input.op,
      reason: input.reason ?? null,
      payloadJson: input.payload === undefined ? null : JSON.stringify(input.payload),
      ts: input.ts ?? nowIso(),
    })
    .run();
  return handle.db.select().from(memoryEvents).where(eq(memoryEvents.id, id)).all()[0];
}

export function listEventsForFact(handle: DbHandle, factId: string): MemoryEventRow[] {
  return handle.db
    .select()
    .from(memoryEvents)
    .where(eq(memoryEvents.memoryFactId, factId))
    .orderBy(memoryEvents.ts, memoryEvents.id)
    .all();
}

/**
 * Soft delete (docs/05 statuses are a closed set; audit rows must survive):
 * status flips to `expired` with valid_until closed, plus a DELETE audit
 * row whose payload snapshots the fact.
 */
export function softDeleteMemoryFact(
  handle: DbHandle,
  id: string,
  reason: string,
  nowIso_: string = nowIso(),
): { fact: MemoryFactRow; eventId: string } | null {
  const fact = getMemoryFact(handle, id);
  if (!fact) return null;
  const updated = updateMemoryFact(handle, id, {
    status: "expired",
    validUntil: nowIso_,
  });
  const event = insertMemoryEvent(handle, {
    memoryFactId: id,
    op: "DELETE",
    reason,
    payload: { snapshot: fact },
    ts: nowIso_,
  });
  return { fact: updated as MemoryFactRow, eventId: event.id };
}
