import { afterAll, describe, expect, test } from "bun:test";
import { makeTestDb, type TestDb } from "../test-support";
import { insertMemoryFact, updateMemoryFact } from "../db/repositories/memory-facts";
import { applyBoundaryFilters, loadBoundaryFacts } from "./boundaries";

/**
 * docs/05 + docs/08: boundary facts are hard filters applied before
 * retrieval and again before synthesis - code, not prompt text.
 */

describe("boundary hard filters (docs/05, docs/08)", () => {
  let db: TestDb;

  const make = (content: string, type: string): string =>
    insertMemoryFact(db.handle, {
      type,
      subject: "user",
      predicate: type,
      content,
      confidence: 0.9,
    }).id;

  afterAll(() => db.close());

  test("loadBoundaryFacts returns active boundary facts only", () => {
    db = makeTestDb("mentor-boundaries");
    const boundary = make("Never give me advice about health or medicine.", "boundary");
    make("Never discuss my salary with anyone.", "boundary");
    make("User's manager is Amir.", "relationship");
    const expired = make("Never bring up my old team.", "boundary");
    // expire one boundary: hard filters only cover active facts
    updateMemoryFact(db.handle, expired, { status: "expired" });

    const facts = loadBoundaryFacts(db.handle);
    const ids = facts.map((fact) => fact.id);
    expect(ids).toContain(boundary);
    expect(ids).not.toContain(expired);
    expect(facts.every((fact) => fact.type === "boundary")).toBe(true);
  });

  test("applyBoundaryFilters drops items sharing restricted boundary terms", () => {
    const boundaries = loadBoundaryFacts(db.handle);
    const items = [
      { id: "a", text: "Herbal medicine and health regimes for winter." }, // violates
      { id: "b", text: "Stoic journaling practice each evening." }, // clean
      { id: "c", text: "Compare health insurance and medicine plans." }, // violates
    ];
    const result = applyBoundaryFilters(items, boundaries, (item) => item.text);
    expect(result.kept.map((item) => item.id)).toEqual(["b"]);
    expect(result.droppedIndexes).toEqual([0, 2]);
  });

  test("no boundaries means a pass-through", () => {
    const items = [{ id: "a", text: "anything" }];
    const result = applyBoundaryFilters(items, [], (item) => item.text);
    expect(result.kept).toBe(items);
    expect(result.droppedIndexes).toHaveLength(0);
  });
});
