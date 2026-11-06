import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openSqlite } from "./client";

/** SQLite pragmas from docs/06-PERFORMANCE.md are applied on open. */
describe("sqlite pragmas", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mentor-pragmas-"));
  const sqlite = openSqlite(path.join(dir, "test.sqlite"));

  afterAll(() => {
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function pragma(name: string): string | number {
    const row = sqlite.query<Record<string, string | number>, []>(`PRAGMA ${name}`).get();
    expect(row).toBeDefined();
    return Object.values(row as Record<string, string | number>)[0];
  }

  test("journal_mode is WAL", () => {
    expect(pragma("journal_mode")).toEqual("wal");
  });

  test("synchronous is NORMAL", () => {
    // SQLite pragma values: 0=OFF, 1=NORMAL, 2=FULL, 3=EXTRA
    expect(pragma("synchronous")).toEqual(1);
  });

  test("busy_timeout is 5000ms", () => {
    expect(pragma("busy_timeout")).toEqual(5000);
  });

  test("cache_size is -64000 (64MB)", () => {
    expect(pragma("cache_size")).toEqual(-64000);
  });

  test("mmap_size is 268435456", () => {
    expect(pragma("mmap_size")).toEqual(268435456);
  });

  test("temp_store is MEMORY", () => {
    expect(pragma("temp_store")).toEqual(2);
  });

  test("foreign_keys are enforced", () => {
    expect(pragma("foreign_keys")).toEqual(1);
  });
});
