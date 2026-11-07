import { afterAll, describe, expect, test } from "bun:test";
import { makeTestDb, type TestDb } from "../test-support";
import { getMemoryFact, insertMemoryFact } from "../db/repositories/memory-facts";
import { buildMemoryBlock, factLine, validityLabel } from "./inject";

/**
 * Injection block rules (docs/05): core identity+boundary always, hard
 * 600-token budget with lowest-first dropping, relevance gate, boundary
 * hard filters, theme line, last_accessed touch.
 */

describe("memory injection block (docs/05)", () => {
  let db: TestDb;
  const relevance = new Map<string, number>();

  const make = (content: string, type: string, score: number): string => {
    const fact = insertMemoryFact(db.handle, {
      type,
      subject: "user",
      predicate: type,
      content,
      confidence: 0.8,
    });
    relevance.set(fact.id, score);
    return fact.id;
  };

  afterAll(() => db.close());

  test("core identity+boundary always present; gate and boundary filter apply", async () => {
    db = makeTestDb("mentor-inject");

    make("User works as a product engineer.", "identity", 0.9);
    make("Never give me advice about health or medicine.", "boundary", 0.9);
    const violating = make("User tracks health medicine doses daily.", "preference", 0.95);
    const goal = make("User wants a promotion this year.", "goal", 0.9);
    const quiet = make("User enjoys mountain photography.", "preference", 0.1);

    const result = await buildMemoryBlock(db.handle, {
      query: "should I ask for a raise",
      deps: { relevance: (fact) => relevance.get(fact.id) ?? null },
    });

    expect(result.block).toContain("BOUNDARY (hard filter)");
    expect(result.block).toContain("product engineer");
    expect(result.block).toContain("promotion");
    // boundary hard filter: the health-tracking memory never enters the
    // block (the boundary's own rule line is the only health mention)
    expect(result.block).not.toContain("medicine doses");
    expect(result.block).not.toContain("tracks health");
    expect(result.excluded.find((entry) => entry.id === violating)?.reason).toBe("boundary filter");
    // relevance gate: the quiet fact stays out
    const quietRecord = result.relevance.find((entry) => entry.id === quiet);
    expect(quietRecord?.included).toBe(false);
    expect(result.includedIds).toContain(goal);
    expect(result.includedIds).not.toContain(violating);
    expect(result.approxTokens).toBeLessThanOrEqual(600);

    // injected facts are touched for long-unaccessed pruning (docs/05)
    for (const id of result.includedIds) {
      expect(getMemoryFact(db.handle, id)?.lastAccessed).not.toBeNull();
    }
    expect(getMemoryFact(db.handle, quiet)?.lastAccessed).toBeNull();

    // terse bullet format with validity range (docs/05 render)
    const goalFact = getMemoryFact(db.handle, goal) as NonNullable<
      ReturnType<typeof getMemoryFact>
    >;
    expect(factLine(goalFact)).toMatch(/^- \(\d{4}-\d{2}->\) .+ \(conf 0\.80\)$/);
    expect(validityLabel(goalFact)).toMatch(/^\d{4}-\d{2} -> present$/);
    expect(result.core).toContain("BOUNDARY");
  });

  test("token budget drops the lowest relevant memories first", async () => {
    db = makeTestDb("mentor-inject-budget");
    const filler = "User keeps a detailed journal about ".padEnd(180, "x");
    for (let index = 0; index < 40; index++) {
      make(`${filler} topic number ${index}.`, "preference", 0.9);
    }
    const result = await buildMemoryBlock(db.handle, {
      query: "journal topics",
      deps: { relevance: (fact) => relevance.get(fact.id) ?? null },
    });
    expect(result.approxTokens).toBeLessThanOrEqual(600);
    expect(result.includedIds.length).toBeLessThan(40);
    expect(result.excluded.some((entry) => entry.reason === "token budget")).toBe(true);
  });

  test("empty memory renders an empty block", async () => {
    db = makeTestDb("mentor-inject-empty");
    const result = await buildMemoryBlock(db.handle, { query: "anything" });
    expect(result.block).toBe("");
    expect(result.core).toBe("");
    expect(result.includedIds).toHaveLength(0);
  });
});
