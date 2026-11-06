import { afterAll, describe, expect, test } from "bun:test";
import { clearMockScripts, setMockScripts, type MockScript } from "../providers/mock";
import { makeTestDb, type TestDb } from "../test-support";
import { rewriteQuery } from "./rewrite";
import { normalizeForMatch } from "../chunker/normalize";
import { createHash } from "node:crypto";

describe("rewrite with 7d cache (docs/04)", () => {
  const db: TestDb = makeTestDb("mentor-rewrite");
  afterAll(() => db.close());

  test("cache hit skips the model; miss stores under the normalized query hash", async () => {
    let modelCalls = 0;
    const script: MockScript = {
      match: (req) => req.prompt.includes("USER MESSAGE:"),
      object: () => {
        modelCalls += 1;
        return {
          facets: {
            conflict_type: "workplace_conflict",
            emotional_state: "elevated",
            stakeholders: "user and manager",
            user_goal: null,
          },
          subqueries: ["manager dismissed plan team", "respond next meeting approach"],
          filters: { mentor: null, kind: null },
        };
      },
    };
    setMockScripts([script]);

    const content = "My MANAGER dismissed my plan in front of  the team.";
    const first = await rewriteQuery(db.handle, { content, memoryCore: "" });
    expect(first.cacheHit).toBe(false);
    expect(modelCalls).toBe(1);
    expect(first.subqueries).toHaveLength(2);
    expect(first.runId).not.toBeNull();

    // identical content modulo case/whitespace: hash matches, model skipped
    const second = await rewriteQuery(db.handle, {
      content: "my manager dismissed my plan in front of the team.",
      memoryCore: "",
    });
    expect(second.cacheHit).toBe(true);
    expect(modelCalls).toBe(1);
    expect(second.runId).toBeNull();
    expect(second.usageIn).toBe(0);
    expect(second.subqueries).toEqual(first.subqueries);

    const expectedKey = createHash("sha256")
      .update(normalizeForMatch(content))
      .digest("hex");
    expect(
      db.handle.sqlite.query("SELECT key FROM rewrite_cache WHERE key = ?").get(expectedKey),
    ).not.toBeNull();

    clearMockScripts();
  });
});
