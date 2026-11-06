import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDb, type DbHandle } from "./db/client";
import { runMigrations } from "./db/migrate";
import { mentors } from "./db/schema";
import { CHUNK_POLICY, type ChunkPolicy } from "./chunker/policy";

export const FIXTURES_DIR = path.resolve(import.meta.dir, "../fixtures/phase2");

export function fixturePath(name: string): string {
  return path.join(FIXTURES_DIR, name);
}

export async function readFixture(name: string): Promise<Uint8Array> {
  return Bun.file(fixturePath(name)).bytes();
}

export interface TestDb {
  handle: DbHandle;
  dir: string;
  /** path where registerSource writes uploads (next to the tmp db) */
  uploadDir: string;
  close: () => void;
}

/** Fresh migrated db in a tmp dir; uploads live beside it. */
export function makeTestDb(label = "mentor-test"): TestDb {
  const dir = mkdtempSync(path.join(tmpdir(), `${label}-`));
  const dbPath = path.join(dir, "test.sqlite");
  runMigrations(dbPath);
  const handle = openDb(dbPath);
  return {
    handle,
    dir,
    uploadDir: path.join(dir, "uploads"),
    close: () => {
      handle.sqlite.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function createMentor(handle: DbHandle, id = "m_test", name = "Sun Tzu"): string {
  handle.db.insert(mentors).values({ id, name }).run();
  return id;
}

/** Small policy so fixtures yield several passages/batches in queue tests. */
export const TEST_POLICY: ChunkPolicy = {
  name: "chunk_policy",
  version: "chunk_policy@test",
  targetTokens: 60,
  minTokens: 30,
  softMaxTokens: 90,
  hardMaxTokens: 120,
  overlapRatio: 0.15,
};

export { CHUNK_POLICY };
