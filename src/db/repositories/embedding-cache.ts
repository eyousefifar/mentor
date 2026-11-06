import { createHash } from "node:crypto";
import { inArray } from "drizzle-orm";
import type { DbHandle } from "../client";
import { embeddingCache } from "../schema";

export type EmbedRole = "query" | "document";

/**
 * Cache key per docs/06: sha256(model + dim + role + text). `text` is the
 * exact string sent to the embedder (query inputs already carry the
 * `Instruct: ...\nQuery:` prefix, so changing the instruction misses).
 */
export function embeddingCacheKey(
  model: string,
  dim: number,
  role: EmbedRole,
  text: string,
): string {
  return createHash("sha256").update(`${model}|${dim}|${role}|${text}`).digest("hex");
}

/** Small in-process LRU in front of the SQLite table (docs/06). */
const MEM_CAP = 1024;
const memCache = new Map<string, number[]>();

function memGet(key: string): number[] | undefined {
  const hit = memCache.get(key);
  if (hit !== undefined) {
    // refresh LRU order
    memCache.delete(key);
    memCache.set(key, hit);
  }
  return hit;
}

function memPut(key: string, vector: number[]): void {
  if (memCache.size >= MEM_CAP) {
    const oldest = memCache.keys().next().value;
    if (oldest !== undefined) memCache.delete(oldest);
  }
  memCache.set(key, vector);
}

export async function getCachedVectors(
  handle: DbHandle,
  keys: string[],
): Promise<Map<string, number[]>> {
  const found = new Map<string, number[]>();
  if (keys.length === 0) return found;

  const missing: string[] = [];
  for (const key of keys) {
    const mem = memGet(key);
    if (mem) found.set(key, mem);
    else missing.push(key);
  }
  if (missing.length === 0) return found;

  const rows = handle.db
    .select({ key: embeddingCache.key, vectorJson: embeddingCache.vectorJson })
    .from(embeddingCache)
    .where(inArray(embeddingCache.key, missing))
    .all();

  for (const row of rows) {
    const vector = JSON.parse(row.vectorJson) as number[];
    found.set(row.key, vector);
    memPut(row.key, vector);
  }
  return found;
}

export function putCachedVectors(
  handle: DbHandle,
  rows: { key: string; model: string; dim: number; role: EmbedRole; vector: number[] }[],
): void {
  if (rows.length === 0) return;
  handle.db
    .insert(embeddingCache)
    .values(
      rows.map((row) => ({
        key: row.key,
        model: row.model,
        dim: row.dim,
        role: row.role,
        vectorJson: JSON.stringify(row.vector),
      })),
    )
    .onConflictDoNothing()
    .run();
  for (const row of rows) memPut(row.key, row.vector);
}

/** Test isolation helper: clears only the in-process layer. */
export function clearMemCache(): void {
  memCache.clear();
}
