import { afterAll, describe, expect, test } from "bun:test";
import { siblingsFromRows } from "./siblings";
import { upsertVectors } from "../db/repositories/vectors";
import { createMentor, makeTestDb, TEST_POLICY } from "../test-support";
import { createSource } from "../db/repositories/sources";
import {
  insertPassageBatch,
  passageId,
  type PassageDraftRow,
} from "../db/repositories/passages";
import { buildPassages } from "./passages";
import { parseSource } from "../ingest/adapters";
import { readFixture } from "../test-support";

describe("siblingsFromRows (docs/03 stage 4)", () => {
  test("ranks by cosine, excludes self, caps at k", () => {
    const unit = (v: number[]): number[] => {
      const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
      return v.map((x) => x / norm);
    };
    const rows = [
      { id: "p_self", vector: unit([1, 0]), text: "self" },
      { id: "p_close", vector: unit([1, 0.02]), text: "close neighbour" },
      { id: "p_far", vector: unit([0.2, 1]), text: "far" },
      { id: "p_zero", vector: unit([0, 0.01]), text: "degenerate" },
    ];
    const hits = siblingsFromRows(rows, {
      excludeId: "p_self",
      vector: unit([1, 0]),
      k: 8,
    });
    expect(hits.map((hit) => hit.passageId)).toEqual(["p_close", "p_far", "p_zero"]);
    expect(hits[0].score).toBeGreaterThan(0.99);
    expect(hits[0].snippet).toBe("close neighbour");
  });

  test("k cap is the sibling-search budget (8) even with more candidates", () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      id: `p_${String(i).padStart(2, "0")}`,
      vector: [1, 0],
      text: `neighbour ${i}`,
    }));
    const hits = siblingsFromRows(rows, { excludeId: "p_none", vector: [1, 0], k: 8 });
    expect(hits).toHaveLength(8);
    // deterministic tie-break by id
    expect(hits.map((hit) => hit.passageId)).toEqual(
      Array.from({ length: 8 }, (_, i) => `p_${String(i).padStart(2, "0")}`),
    );
  });
});

describe("findSiblings (db-backed)", () => {
  const db = makeTestDb("mentor-siblings");
  const mentorId = createMentor(db.handle);
  const source = createSource(db.handle, { mentorId, kind: "markdown" });

  afterAll(() => db.close());

  test("same-source only, self excluded, snippets from passage rows", async () => {
    const bytes = await readFixture("notes.md");
    const doc = await parseSource("markdown", bytes);
    const drafts = buildPassages(doc, { policy: { ...TEST_POLICY, minTokens: 1, targetTokens: 10 } });
    expect(drafts.length).toBeGreaterThanOrEqual(2);

    const rows: PassageDraftRow[] = drafts.map((draft, index) => ({
      ...draft,
      id: passageId(source.id, 1, TEST_POLICY.version, draft.charStart, draft.charEnd, draft.hash),
      sourceId: source.id,
      lineageId: `lin_${index}`,
      policyVersion: TEST_POLICY.version,
      isCurrent: 1,
    }));
    insertPassageBatch(db.handle, rows);

    rows.forEach((row, index) => {
      upsertVectors(
        db.handle,
        "passage",
        [{ id: row.id, sourceId: source.id, vector: index === 0 ? [1, 0] : [0, index + 1] }],
        2,
      );
    });

    const { findSiblings } = await import("./siblings");
    const hits = findSiblings(db.handle, {
      sourceId: source.id,
      excludeId: rows[0].id,
      vector: [1, 0],
      k: 8,
    });
    expect(hits.length).toBe(rows.length - 1);
    expect(hits.every((hit) => hit.passageId !== rows[0].id)).toBe(true);
    expect(hits.every((hit) => hit.snippet.length > 0)).toBe(true);
  });
});
