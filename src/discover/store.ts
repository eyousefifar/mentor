import { and, eq, inArray } from "drizzle-orm";
import type { DbHandle } from "../db/client";
import { discoveryTargets, knowledgeUnits, mentors, passages, sources } from "../db/schema";
import type { QuotablePassage } from "../agent/quotes";
import { createSession, type SessionRow } from "../chat/store";
import type { Move, Permission } from "./moves";
import { isMove } from "./moves";

export type DiscoveryStatus = "active" | "discovered" | "declined";

export interface ThinkingRow {
  id: string;
  fact: string;
  summary: string | null;
  mentorName: string;
  sourceTitle: string | null;
  kind: string;
}

export interface DiscoveryTarget {
  sessionId: string;
  knuId: string;
  status: DiscoveryStatus;
  permission: Permission;
  lastMove: Move | null;
  fact: string;
  passageIds: string[];
  mentorName: string;
  sourceTitle: string | null;
  sourceKind: string;
  sourceId: string;
  formulationJson: string | null;
}

function asStatus(value: string): DiscoveryStatus {
  if (value === "discovered" || value === "declined") return value;
  return "active";
}

function asPermission(value: string): Permission {
  if (value === "asked" || value === "granted") return value;
  return "none";
}

function parseIds(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** Current knowledge units the user can choose. Passage ids stay off the row. */
export function listThinkings(handle: DbHandle, query: string): ThinkingRow[] {
  const rows = handle.db
    .select({
      id: knowledgeUnits.id,
      fact: knowledgeUnits.fact,
      summary: knowledgeUnits.summary,
      mentorName: mentors.name,
      sourceTitle: sources.title,
      kind: sources.kind,
    })
    .from(knowledgeUnits)
    .innerJoin(sources, eq(sources.id, knowledgeUnits.sourceId))
    .innerJoin(mentors, eq(mentors.id, sources.mentorId))
    .where(eq(knowledgeUnits.isCurrent, 1))
    .all();

  const needle = query.trim().toLowerCase();
  const filtered =
    needle.length === 0
      ? rows
      : rows.filter((row) =>
          `${row.fact} ${row.mentorName} ${row.sourceTitle ?? ""}`.toLowerCase().includes(needle),
        );
  filtered.sort((a, b) =>
    a.mentorName.localeCompare(b.mentorName) ||
    (a.sourceTitle ?? "").localeCompare(b.sourceTitle ?? "") ||
    a.id.localeCompare(b.id),
  );
  return filtered.slice(0, 80);
}

export function createDiscoverSession(handle: DbHandle, knuId: string): { session: SessionRow; thinking: ThinkingRow } | null {
  const row = handle.db
    .select({
      id: knowledgeUnits.id,
      fact: knowledgeUnits.fact,
      summary: knowledgeUnits.summary,
      mentorName: mentors.name,
      sourceTitle: sources.title,
      kind: sources.kind,
    })
    .from(knowledgeUnits)
    .innerJoin(sources, eq(sources.id, knowledgeUnits.sourceId))
    .innerJoin(mentors, eq(mentors.id, sources.mentorId))
    .where(and(eq(knowledgeUnits.id, knuId), eq(knowledgeUnits.isCurrent, 1)))
    .all()[0];
  if (!row) return null;

  const session = createSession(handle, {
    mode: "discover",
    title: `Discover · ${row.mentorName}`,
  });
  handle.db
    .insert(discoveryTargets)
    .values({
      sessionId: session.id,
      knuId: row.id,
      status: "active",
      permission: "none",
    })
    .run();
  return { session, thinking: row };
}

export function getDiscoveryTarget(handle: DbHandle, sessionId: string): DiscoveryTarget | null {
  const row = handle.db
    .select({
      sessionId: discoveryTargets.sessionId,
      knuId: discoveryTargets.knuId,
      status: discoveryTargets.status,
      permission: discoveryTargets.permission,
      lastMove: discoveryTargets.lastMove,
      fact: knowledgeUnits.fact,
      passageIds: knowledgeUnits.passageIds,
      mentorName: mentors.name,
      sourceTitle: sources.title,
      sourceKind: sources.kind,
      sourceId: sources.id,
      formulationJson: discoveryTargets.formulationJson,
    })
    .from(discoveryTargets)
    .innerJoin(knowledgeUnits, eq(knowledgeUnits.id, discoveryTargets.knuId))
    .innerJoin(sources, eq(sources.id, knowledgeUnits.sourceId))
    .innerJoin(mentors, eq(mentors.id, sources.mentorId))
    .where(eq(discoveryTargets.sessionId, sessionId))
    .all()[0];
  if (!row) return null;
  return {
    sessionId: row.sessionId,
    knuId: row.knuId,
    status: asStatus(row.status),
    permission: asPermission(row.permission),
    lastMove: row.lastMove && isMove(row.lastMove) ? row.lastMove : null,
    fact: row.fact,
    passageIds: parseIds(row.passageIds),
    mentorName: row.mentorName,
    sourceTitle: row.sourceTitle,
    sourceKind: row.sourceKind,
    sourceId: row.sourceId,
    formulationJson: row.formulationJson,
  };
}

export function saveDiscoveryState(
  handle: DbHandle,
  sessionId: string,
  patch: {
    status?: DiscoveryStatus;
    permission?: Permission;
    lastMove?: Move | null;
    formulationJson?: string | null;
  },
): void {
  handle.db
    .update(discoveryTargets)
    .set({
      ...patch,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(discoveryTargets.sessionId, sessionId))
    .run();
}

export function loadTargetPassages(handle: DbHandle, target: DiscoveryTarget): QuotablePassage[] {
  if (target.passageIds.length === 0) return [];
  const rows = handle.db
    .select({
      id: passages.id,
      sourceId: passages.sourceId,
      text: passages.text,
      nodePath: passages.nodePath,
      pageFrom: passages.pageFrom,
      lineFrom: passages.lineFrom,
      pageTo: passages.pageTo,
      lineTo: passages.lineTo,
      sourceTitle: sources.title,
      kind: sources.kind,
      mentorName: mentors.name,
    })
    .from(passages)
    .innerJoin(sources, eq(sources.id, passages.sourceId))
    .innerJoin(mentors, eq(mentors.id, sources.mentorId))
    .where(inArray(passages.id, target.passageIds))
    .all();
  const order = new Map(target.passageIds.map((id, index) => [id, index]));
  rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return rows.map((row) => ({
    passageId: row.id,
    sourceId: row.sourceId,
    sourceTitle: row.sourceTitle,
    mentorName: row.mentorName,
    kind: row.kind,
    nodePath: row.nodePath,
    pageFrom: row.pageFrom,
    lineFrom: row.lineFrom,
    pageTo: row.pageTo,
    lineTo: row.lineTo,
    text: row.text,
    knuId: target.knuId,
  }));
}
