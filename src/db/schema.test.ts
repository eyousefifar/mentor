import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDb } from "./client";
import { runMigrations } from "./migrate";
import { rebuildProjections } from "./projections";
import { mentors, passages, sources } from "./schema";

const TRUTH_TABLES = [
  "mentors",
  "sources",
  "pages",
  "passages",
  "knowledge_units",
  "sessions",
  "messages",
  "agent_runs",
  "memory_facts",
  "memory_events",
  "themes",
  "eval_runs",
  "reflections",
  "jobs",
  "quotes",
] as const;

const MEMORY_FACT_COLUMNS = [
  "type",
  "subject",
  "predicate",
  "content",
  "valid_from",
  "valid_until",
  "status",
  "decay_class",
  "superseded_by",
  "last_accessed",
  "confidence",
  "source_message_id",
  "hash",
];

describe("migrations", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mentor-db-"));
  const dbPath = path.join(dir, "test.sqlite");

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function tableNames(sqlite: ReturnType<typeof openDb>["sqlite"]): string[] {
    return sqlite
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'virtual table') ORDER BY name",
      )
      .all()
      .map((row) => row.name);
  }

  function columnNames(
    sqlite: ReturnType<typeof openDb>["sqlite"],
    table: string,
  ): string[] {
    return sqlite
      .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
      .all()
      .map((row) => row.name);
  }

  test("runMigrations creates every truth table and is idempotent", () => {
    runMigrations(dbPath);
    // Second run must be a no-op, not an error.
    runMigrations(dbPath);

    const { sqlite } = openDb(dbPath);
    try {
      const tables = tableNames(sqlite);
      for (const table of TRUTH_TABLES) {
        expect(tables).toContain(table);
      }
      expect(tables).toContain("passages_fts");
    } finally {
      sqlite.close();
    }
  });

  test("sessions.mode and memory_facts columns match docs/01", () => {
    const { sqlite } = openDb(dbPath);
    try {
      expect(columnNames(sqlite, "sessions")).toContain("mode");

      const factColumns = columnNames(sqlite, "memory_facts");
      for (const column of MEMORY_FACT_COLUMNS) {
        expect(factColumns).toContain(column);
      }
    } finally {
      sqlite.close();
    }
  });

  test("fts projection stays in sync with passages", async () => {
    const { sqlite, db } = openDb(dbPath);
    try {
      await db.insert(mentors).values({ id: "m_test", name: "Sun Tzu" });
      await db.insert(sources).values({
        id: "s_test",
        mentorId: "m_test",
        kind: "markdown",
        title: "Art of War",
      });
      await db.insert(passages).values({
        id: "p_test",
        sourceId: "s_test",
        text: "The supreme art of war is to subdue the enemy without fighting.",
      });

      const hits = sqlite
        .query<{ rowid: number }, [string]>(
          "SELECT rowid FROM passages_fts WHERE passages_fts MATCH ?",
        )
        .all("supreme");
      expect(hits).toHaveLength(1);
    } finally {
      sqlite.close();
    }
  });

  test("rebuildProjections repopulates fts from truth; vec tables track extension", () => {
    const { sqlite } = openDb(dbPath);
    try {
      const { vecLoaded } = rebuildProjections(sqlite);

      const tables = tableNames(sqlite);
      const vecTables = ["knu_vec", "passage_vec", "memory_vec"].filter((t) =>
        tables.includes(t),
      );

      if (vecLoaded) {
        expect(vecTables).toEqual(["knu_vec", "passage_vec", "memory_vec"]);
      } else {
        expect(vecTables).toEqual([]);
      }

      const hits = sqlite
        .query<{ rowid: number }, [string]>(
          "SELECT rowid FROM passages_fts WHERE passages_fts MATCH ?",
        )
        .all("supreme");
      expect(hits).toHaveLength(1);
    } finally {
      sqlite.close();
    }
  });
});
