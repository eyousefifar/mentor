import { nanoid } from "nanoid";
import { and, eq } from "drizzle-orm";
import type { DbHandle } from "../client";
import { sources } from "../schema";
import type { SourceKind } from "../../ingest/types";
import { pruneSourceVectors } from "./vectors";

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

/**
 * Remove one source and everything indexed from it: quotes that cite it,
 * discover targets that point at its knowledge units, vector projections,
 * knowledge units, passages, pages, and its jobs.
 * FTS rows follow the passage and knowledge-unit delete triggers.
 * Saved upload files are the caller's job (they live outside the database).
 * Returns false when the source id is already gone.
 */
export function deleteSourceCascade(handle: DbHandle, sourceId: string): boolean {
  if (!getSource(handle, sourceId)) return false;
  const remove = handle.sqlite.transaction(() => {
    handle.sqlite
      .query(
        `DELETE FROM quotes
         WHERE passage_id IN (SELECT id FROM passages WHERE source_id = ?)
            OR knu_id IN (SELECT id FROM knowledge_units WHERE source_id = ?)`,
      )
      .run(sourceId, sourceId);
    handle.sqlite
      .query(
        `DELETE FROM discovery_targets
         WHERE knu_id IN (SELECT id FROM knowledge_units WHERE source_id = ?)`,
      )
      .run(sourceId);
    pruneSourceVectors(handle, "passage", sourceId, new Set());
    pruneSourceVectors(handle, "knu", sourceId, new Set());
    handle.sqlite.query("DELETE FROM knowledge_units WHERE source_id = ?").run(sourceId);
    handle.sqlite.query("DELETE FROM passages WHERE source_id = ?").run(sourceId);
    handle.sqlite.query("DELETE FROM pages WHERE source_id = ?").run(sourceId);
    handle.sqlite
      .query("DELETE FROM jobs WHERE json_extract(payload_json, '$.sourceId') = ?")
      .run(sourceId);
    handle.sqlite.query("DELETE FROM sources WHERE id = ?").run(sourceId);
  });
  remove();
  return true;
}

/**
 * Delete one mentor and every source indexed under it.
 * Returns the removed source ids so the caller can unlink upload files.
 * Returns null when the mentor is already gone.
 */
export function deleteMentorCascade(handle: DbHandle, mentorId: string): string[] | null {
  const exists = handle.sqlite.query("SELECT id FROM mentors WHERE id = ?").get(mentorId);
  if (!exists) return null;
  const owned = listSourcesForMentor(handle, mentorId).map((source) => source.id);
  for (const sourceId of owned) deleteSourceCascade(handle, sourceId);
  handle.sqlite.query("DELETE FROM mentors WHERE id = ?").run(mentorId);
  return owned;
}

function sqlTableExists(handle: DbHandle, table: string): boolean {
  return handle.sqlite.query("SELECT 1 AS ok FROM sqlite_master WHERE name = ?").get(table) !== null;
}

/**
 * Empty the library: every mentor and source, their index, chats, memory,
 * jobs, and the content-addressed caches. Schema and projections stay.
 * Upload files are the caller's job.
 */
export function resetLibrary(handle: DbHandle): { sources: number; mentors: number } {
  const sourceIds = listSources(handle).map((source) => source.id);
  const mentorRow = handle.sqlite.query("SELECT COUNT(*) AS n FROM mentors").get() as { n: number };
  for (const sourceId of sourceIds) deleteSourceCascade(handle, sourceId);
  const wipe = handle.sqlite.transaction(() => {
    handle.sqlite.exec(`
      DELETE FROM quotes;
      DELETE FROM memory_events;
      DELETE FROM memory_facts;
      DELETE FROM agent_runs;
      DELETE FROM messages;
      DELETE FROM discovery_targets;
      DELETE FROM sessions;
      DELETE FROM themes;
      DELETE FROM reflections;
      DELETE FROM jobs;
      DELETE FROM mentors;
      DELETE FROM rewrite_cache;
      DELETE FROM embedding_cache;
    `);
    if (sqlTableExists(handle, "memory_vec_fallback")) {
      handle.sqlite.exec("DELETE FROM memory_vec_fallback");
    }
    if (sqlTableExists(handle, "memory_vec")) {
      try {
        handle.sqlite.exec("DELETE FROM memory_vec");
      } catch {
        // vec0 is optional on this machine
      }
    }
  });
  wipe();
  return { sources: sourceIds.length, mentors: mentorRow.n };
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
