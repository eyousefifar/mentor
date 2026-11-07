import { desc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { DbHandle } from "../client";
import { themes } from "../schema";

export type ThemeRow = typeof themes.$inferSelect;

export function listThemes(handle: DbHandle, limit = 50): ThemeRow[] {
  return handle.db.select().from(themes).orderBy(desc(themes.strength)).limit(limit).all();
}

export function getThemeByName(handle: DbHandle, name: string): ThemeRow | null {
  return handle.db.select().from(themes).where(eq(themes.name, name)).all()[0] ?? null;
}

/** Upsert a theme by name (reflection re-runs refresh strength/summary). */
export function upsertTheme(
  handle: DbHandle,
  input: { name: string; description: string; strength: number; status?: string },
): ThemeRow {
  const existing = getThemeByName(handle, input.name);
  if (existing) {
    handle.db
      .update(themes)
      .set({
        description: input.description,
        strength: input.strength,
        status: input.status ?? existing.status,
      })
      .where(eq(themes.id, existing.id))
      .run();
    return getThemeByName(handle, input.name) as ThemeRow;
  }
  const id = `th_${nanoid(12)}`;
  handle.db
    .insert(themes)
    .values({
      id,
      name: input.name,
      description: input.description,
      strength: input.strength,
      status: input.status ?? "active",
    })
    .run();
  return getThemeByName(handle, input.name) as ThemeRow;
}
