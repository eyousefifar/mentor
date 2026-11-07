import { desc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { DbHandle } from "../client";
import { reflections } from "../schema";

export type ReflectionRow = typeof reflections.$inferSelect;

export interface InsertReflectionInput {
  periodStart: string;
  periodEnd: string;
  digest: string;
  insights: unknown;
  opsJson?: unknown;
}

export function insertReflection(handle: DbHandle, input: InsertReflectionInput): ReflectionRow {
  const id = `rf_${nanoid(12)}`;
  handle.db
    .insert(reflections)
    .values({
      id,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      digest: input.digest,
      insights: JSON.stringify(input.insights),
      opsJson: input.opsJson === undefined ? null : JSON.stringify(input.opsJson),
    })
    .run();
  return getReflection(handle, id) as ReflectionRow;
}

export function getReflection(handle: DbHandle, id: string): ReflectionRow | null {
  return handle.db.select().from(reflections).where(eq(reflections.id, id)).all()[0] ?? null;
}

export function latestReflection(handle: DbHandle): ReflectionRow | null {
  return (
    handle.db
      .select()
      .from(reflections)
      .orderBy(desc(reflections.createdAt), desc(reflections.id))
      .limit(1)
      .all()[0] ?? null
  );
}

export interface LatestReflectionInsights {
  patterns?: { name: string; description: string; memberFactIds: string[] }[];
  promoted?: { name: string; bullet: string; memberFactIds: string[] }[];
  archivedIds?: string[];
  mergedIds?: string[];
}

/** Parsed insights of the newest reflection (null when none or corrupt). */
export function latestReflectionInsights(handle: DbHandle): {
  row: ReflectionRow;
  insights: LatestReflectionInsights;
} | null {
  const row = latestReflection(handle);
  if (!row || !row.insights) return null;
  try {
    return { row, insights: JSON.parse(row.insights) as LatestReflectionInsights };
  } catch {
    return null;
  }
}
