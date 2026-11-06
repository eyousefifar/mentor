import { Database } from "bun:sqlite";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

interface SqliteVecModule {
  getLoadablePath: () => string;
}

let resolvedModule: SqliteVecModule | null | undefined;
let loadOutcome: string | null | undefined;

function resolveSqliteVec(): SqliteVecModule | null {
  if (resolvedModule !== undefined) return resolvedModule;
  try {
    const mod = require("sqlite-vec") as Partial<SqliteVecModule>;
    resolvedModule =
      typeof mod.getLoadablePath === "function" ? (mod as SqliteVecModule) : null;
  } catch {
    resolvedModule = null;
  }
  return resolvedModule;
}

/**
 * Try to load the sqlite-vec extension into this connection.
 * Returns the extension path on success, null when unavailable.
 *
 * macOS: Bun ships Apple's SQLite build, which refuses dynamic extension
 * loading. That is the documented fallback case (docs/02): vector search
 * degrades to brute-force cosine in TS at this scale, and the vec0
 * projections are simply not created. FTS5 is compiled into Bun's SQLite
 * and is unaffected.
 */
export function tryLoadSqliteVec(sqlite: Database): string | null {
  if (loadOutcome !== undefined) return loadOutcome;
  const mod = resolveSqliteVec();
  if (!mod) {
    loadOutcome = null;
    return null;
  }
  try {
    const path = mod.getLoadablePath();
    sqlite.loadExtension(path);
    loadOutcome = path;
    return path;
  } catch (error) {
    console.warn(
      `[db] sqlite-vec unavailable (${error instanceof Error ? error.message : String(error)}); vector projections skipped`,
    );
    loadOutcome = null;
    return null;
  }
}
