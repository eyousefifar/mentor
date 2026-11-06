import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDb, type DbHandle } from "../db/client";
import { runMigrations } from "../db/migrate";
import { agentRuns, embeddingCache } from "../db/schema";
import { clearMemCache, embeddingCacheKey } from "../db/repositories/embedding-cache";
import { buildEmbedInput, embed } from "./embed";
import { mockEmbedVector } from "./mock";
import { config } from "../config";

describe("providers embed facade (mock)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mentor-embed-"));
  let handle: DbHandle;
  let run = 0;

  beforeEach(() => {
    // Fresh db file per test so cache/agent_runs counts are exact.
    run += 1;
    const dbPath = path.join(dir, `run-${run}.sqlite`);
    runMigrations(dbPath);
    handle = openDb(dbPath);
    clearMemCache();
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("query inputs use the exact Instruct/Query prefix; documents stay raw", () => {
    expect(buildEmbedInput("query", "retrieve advice", "How do I act?")).toEqual(
      "Instruct: retrieve advice\nQuery:How do I act?",
    );
    expect(buildEmbedInput("document", "ignored", "Raw text")).toEqual("Raw text");
    expect(() => buildEmbedInput("query", "  ", "text")).toThrow(/task instruction/);
  });

  test("repeat call with the same role hits the cache", async () => {
    const opts = {
      db: handle,
      role: "query" as const,
      task: "retrieve advice",
      texts: ["How do I hold steady in conflict?"],
      providers: "mock" as const,
    };

    const first = await embed(opts);
    expect(first.cacheHits).toEqual(0);
    expect(first.runId).not.toBeNull();
    expect(first.vectors[0]).toHaveLength(config.embedDim);

    const second = await embed(opts);
    expect(second.cacheHits).toEqual(1);
    expect(second.runId).toBeNull(); // no provider call, no agent_runs row
    expect(second.vectors[0]).toEqual(first.vectors[0]);

    const rows = handle.db.select().from(agentRuns).all();
    expect(rows).toHaveLength(1); // only the first (miss) call logged
    expect(rows[0].stage).toEqual("embedding");

    const cacheRows = handle.db.select().from(embeddingCache).all();
    expect(cacheRows).toHaveLength(1);
    expect(cacheRows[0].role).toEqual("query");
    expect(cacheRows[0].key).toEqual(
      embeddingCacheKey(
        config.models.embed,
        config.embedDim,
        "query",
        buildEmbedInput("query", "retrieve advice", "How do I hold steady in conflict?"),
      ),
    );
  });

  test("same text under a different role misses the cache and differs", async () => {
    const text = "Never mistake motion for progress.";
    const asQuery = await embed({
      db: handle,
      role: "query",
      task: "t",
      texts: [text],
      providers: "mock",
    });
    const asDocument = await embed({
      db: handle,
      role: "document",
      texts: [text],
      providers: "mock",
    });

    expect(asQuery.cacheHits).toEqual(0);
    expect(asDocument.cacheHits).toEqual(0);
    expect(asDocument.vectors[0]).not.toEqual(asQuery.vectors[0]);
  });

  test("mock vectors are deterministic across runs and normalized", async () => {
    const a = mockEmbedVector("mock-embed", 8, "query", "text one");
    const b = mockEmbedVector("mock-embed", 8, "query", "text one");
    const c = mockEmbedVector("mock-embed", 8, "query", "text two");

    expect(b).toEqual(a);
    expect(c).not.toEqual(a);

    const norm = Math.sqrt(a.reduce((sum, value) => sum + value * value, 0));
    expect(norm).toBeCloseTo(1, 6);
  });

  test("batch embed keeps input order and dedupes identical texts", async () => {
    const result = await embed({
      db: handle,
      role: "document",
      texts: ["alpha passage", "beta passage", "alpha passage"],
      providers: "mock",
    });
    expect(result.vectors).toHaveLength(3);
    expect(result.vectors[0]).toEqual(result.vectors[2]);
    expect(result.vectors[1]).not.toEqual(result.vectors[0]);

    const cacheRows = handle.db.select().from(embeddingCache).all();
    expect(cacheRows).toHaveLength(2); // deduped before write
  });

  test("empty batch is a no-op", async () => {
    const result = await embed({ db: handle, role: "document", texts: [], providers: "mock" });
    expect(result.vectors).toEqual([]);
    expect(result.runId).toBeNull();
    expect(handle.db.select().from(agentRuns).all()).toHaveLength(0);
  });
});
