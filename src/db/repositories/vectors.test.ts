import { afterAll, describe, expect, test } from "bun:test";
import {
  countSourceVectors,
  hasVectors,
  listSourceVectors,
  pruneSourceVectors,
  upsertVectors,
} from "./vectors";
import { ensureProjections } from "../projections";
import { createMentor, makeTestDb } from "../../test-support";
import { createSource } from "./sources";

describe("vector projection store (fallback backend)", () => {
  const db = makeTestDb("mentor-vectors");
  const mentorId = createMentor(db.handle);
  const source = createSource(db.handle, { mentorId, kind: "markdown" });

  afterAll(() => db.close());

  test("upsert, membership, listing, and counting", () => {
    upsertVectors(db.handle, "passage", [{ id: "p_1", sourceId: source.id, vector: [1, 2, 3] }], 3);
    upsertVectors(db.handle, "passage", [{ id: "p_2", sourceId: source.id, vector: [4, 5, 6] }], 3);

    expect(hasVectors(db.handle, "passage", ["p_1", "p_2", "p_x"])).toEqual(new Set(["p_1", "p_2"]));
    expect(hasVectors(db.handle, "passage", ["p_1"], 3)).toEqual(new Set(["p_1"]));
    expect(hasVectors(db.handle, "passage", ["p_1"], 1024)).toEqual(new Set());
    const rows = listSourceVectors(db.handle, "passage", source.id);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.id).sort()).toEqual(["p_1", "p_2"]);
    expect(rows[0].vector).toHaveLength(3);
    expect(countSourceVectors(db.handle, "knu", source.id)).toBe(0);

    // upsert replaces the vector for the same id
    upsertVectors(db.handle, "passage", [{ id: "p_1", sourceId: source.id, vector: [9, 9, 9] }], 3);
    expect(listSourceVectors(db.handle, "passage", source.id)).toHaveLength(2);
    const updated = listSourceVectors(db.handle, "passage", source.id).find((r) => r.id === "p_1");
    expect(updated?.vector).toEqual([9, 9, 9]);
  });

  test("knu rows are a separate namespace", () => {
    upsertVectors(db.handle, "knu", [{ id: "k_1", sourceId: source.id, vector: [1] }], 1);
    expect(hasVectors(db.handle, "knu", ["k_1"])).toEqual(new Set(["k_1"]));
    expect(hasVectors(db.handle, "passage", ["k_1"])).toEqual(new Set());
    expect(countSourceVectors(db.handle, "knu", source.id)).toBe(1);
  });

  test("prune drops only ids outside the keep set", () => {
    upsertVectors(db.handle, "passage", [{ id: "p_3", sourceId: source.id, vector: [1] }], 1);
    expect(countSourceVectors(db.handle, "passage", source.id)).toBe(3);
    const removed = pruneSourceVectors(db.handle, "passage", source.id, new Set(["p_1", "p_2"]));
    expect(removed).toBe(1);
    expect(countSourceVectors(db.handle, "passage", source.id)).toBe(2);
    expect(pruneSourceVectors(db.handle, "passage", source.id, new Set(["p_1", "p_2"]))).toBe(0);
  });

  test("projections ensure the fallback tables exist on every machine", () => {
    const result = ensureProjections(db.handle.sqlite);
    const table = db.handle.sqlite
      .query("SELECT name FROM sqlite_master WHERE type='table' AND name='passage_vec_fallback'")
      .get() as { name?: string } | null;
    expect(table?.name).toBe("passage_vec_fallback");
    // vec0 is environment-dependent (macOS refuses extension loading); the
    // fallback store must work either way.
    expect(typeof result.vecLoaded).toBe("boolean");
  });
});
