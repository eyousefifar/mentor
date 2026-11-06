import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { config } from "../config";
import { openDb } from "./client";
import { ensureProjections } from "./projections";

const migrationsFolder = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "drizzle",
);

/**
 * Apply the drizzle truth-table migrations, then ensure the raw-SQL
 * projections (FTS5 always; vec0 when the extension loads) exist.
 * Idempotent: the drizzle migrator records applied files, and every
 * projection statement is IF NOT EXISTS.
 */
export function runMigrations(dbPath: string): void {
  const { sqlite, db } = openDb(dbPath);
  try {
    migrate(db, { migrationsFolder });
    ensureProjections(sqlite);
  } finally {
    sqlite.close();
  }
}

if (import.meta.main) {
  runMigrations(config.dbPath);
  console.log(`[db] migrations applied (${config.dbPath})`);
}
