import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { drizzle, type BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import * as schema from "./schema";

/** Pragmas from docs/06-PERFORMANCE.md. WAL is the journal mode of record. */
const PRAGMAS = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA mmap_size = 268435456;
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -64000;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
`;

export function openSqlite(dbPath: string): Database {
  const absolute = resolve(dbPath);
  mkdirSync(dirname(absolute), { recursive: true });
  const sqlite = new Database(absolute, { create: true });
  sqlite.exec(PRAGMAS);
  return sqlite;
}

export type MentorDb = BunSQLiteDatabase<typeof schema>;

export interface DbHandle {
  sqlite: Database;
  db: MentorDb;
}

export function openDb(dbPath: string): DbHandle {
  const sqlite = openSqlite(dbPath);
  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}
