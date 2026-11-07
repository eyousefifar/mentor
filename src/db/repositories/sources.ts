import { nanoid } from "nanoid";
import { and, eq } from "drizzle-orm";
import type { DbHandle } from "../client";
import { sources } from "../schema";
import type { SourceKind } from "../../ingest/types";

export type SourceRow = typeof sources.$inferSelect;

export interface CreateSourceInput {
  mentorId: string;
  kind: SourceKind;
  title?: string | null;
  url?: string | null;
  contentHash?: string | null;
}

export function createSource(handle: DbHandle, input: CreateSourceInput): SourceRow {
  const row = {
    id: `s_${nanoid(12)}`,
    mentorId: input.mentorId,
    kind: input.kind,
    title: input.title ?? null,
    url: input.url ?? null,
    contentHash: input.contentHash ?? null,
    version: 1,
    status: "pending",
    policyVersion: null,
  };
  handle.db.insert(sources).values(row).run();
  return row as SourceRow;
}

export function getSource(handle: DbHandle, id: string): SourceRow | null {
  return (
    handle.db.select().from(sources).where(eq(sources.id, id)).all()[0] ?? null
  );
}

export function listSources(handle: DbHandle): SourceRow[] {
  return handle.db.select().from(sources).all();
}

export function listSourcesForMentor(handle: DbHandle, mentorId: string): SourceRow[] {
  return handle.db
    .select()
    .from(sources)
    .where(eq(sources.mentorId, mentorId))
    .all();
}

export function findSourceByHash(
  handle: DbHandle,
  mentorId: string,
  kind: SourceKind,
  contentHash: string,
): SourceRow | null {
  return (
    handle.db
      .select()
      .from(sources)
      .where(
        and(
          eq(sources.mentorId, mentorId),
          eq(sources.kind, kind),
          eq(sources.contentHash, contentHash),
        ),
      )
      .all()[0] ?? null
  );
}

export function setSourceStatus(handle: DbHandle, id: string, status: string): void {
  handle.db.update(sources).set({ status }).where(eq(sources.id, id)).run();
}

export interface SourceIngestMeta {
  contentHash: string;
  policyVersion: string;
  version?: number;
  title?: string | null;
}

export function updateSourceIngestMeta(handle: DbHandle, id: string, meta: SourceIngestMeta): void {
  handle.db
    .update(sources)
    .set({
      contentHash: meta.contentHash,
      policyVersion: meta.policyVersion,
      ...(meta.version !== undefined ? { version: meta.version } : {}),
      ...(meta.title !== undefined ? { title: meta.title } : {}),
    })
    .where(eq(sources.id, id))
    .run();
}
