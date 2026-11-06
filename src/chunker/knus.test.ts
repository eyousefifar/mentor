import { describe, expect, test } from "bun:test";
import type { ExtractionProposition } from "./extraction";
import { buildKnuDrafts, KNU_NEAR_DUP_COSINE, mergeKnuDrafts, type KnuDraftContext } from "./knus";
import { knuIdFor, factHash, type KnuWriteRow } from "../db/repositories/knowledge-units";

const SPAN_A = { pageFrom: 1, lineFrom: 2, pageTo: 1, lineTo: 6, charStart: 0, charEnd: 60 };
const SPAN_B = { pageFrom: 1, lineFrom: 7, pageTo: 2, lineTo: 3, charStart: 61, charEnd: 120 };
const COUNTS = new Map<number, number>([
  [1, 6],
  [2, 3],
]);

function ctx(): KnuDraftContext {
  return {
    sourceId: "s_test",
    model: "mock-chat",
    promptVersion: "prompt@contextualize-extract:v1",
    usage: { in: 100, out: 40 },
    spanById: new Map([
      ["p_a", SPAN_A],
      ["p_b", SPAN_B],
    ]),
    pageLineCounts: COUNTS,
    contextByPassage: new Map([["p_a", "Opens the chapter."]]),
  };
}

function proposition(overrides: Partial<ExtractionProposition> & { passage_id: string; fact: string }): ExtractionProposition {
  return {
    topics: ["war"],
    entities: [],
    tone: "principle",
    locators: [],
    related: [],
    confidence: 0.9,
    ...overrides,
  };
}

function priorRow(fact: string, passageIds: string[]): KnuWriteRow {
  const hash = factHash(fact);
  return {
    id: knuIdFor("s_test", hash),
    sourceId: "s_test",
    passageIds,
    fact,
    summary: null,
    keywords: ["war"],
    entities: [],
    locators: [{ page: 1, line_start: 2, line_end: 6, char_range: [0, 60] }],
    related: [{ knu_id: "k_other", rel: "contradicts", note: null }],
    model: "mock-chat",
    promptVersion: "prompt@contextualize-extract:v1",
    usage: { in: 10, out: 5 },
    hash,
  };
}

const unit = (v: number[]): number[] => {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / norm);
};

describe("buildKnuDrafts", () => {
  test("derives locators from the passage row and drops unknown ids", () => {
    const { drafts, droppedUnknown } = buildKnuDrafts(
      [
        proposition({
          passage_id: "p_a",
          fact: "Hold the high ground at dawn.",
          locators: [{ page: 999, line_start: 1, line_end: 1 }],
        }),
        proposition({ passage_id: "p_ghost", fact: "Nobody knows this passage." }),
      ],
      ctx(),
    );
    expect(droppedUnknown).toBe(1);
    expect(drafts).toHaveLength(1);
    // model-invented page 999 is discarded; the passage's own bounds win
    expect(drafts[0].locators).toEqual([
      { page: 1, line_start: 2, line_end: 6, char_range: [0, 60] },
    ]);
    expect(drafts[0].id).toBe(knuIdFor("s_test", factHash("Hold the high ground at dawn.")));
    expect(drafts[0].summary).toBe("Opens the chapter.");
  });
});

describe("mergeKnuDrafts (docs/03 stage 6)", () => {
  test("within-batch exact duplicates merge into one row with both passages", () => {
    const fact = "The seam is always thinner than the wall.";
    const { drafts } = buildKnuDrafts(
      [
        proposition({ passage_id: "p_a", fact, locators: [{ page: 1, line_start: 2, line_end: 6 }] }),
        proposition({ passage_id: "p_b", fact, locators: [{ page: 1, line_start: 7, line_end: 9 }] }),
      ],
      ctx(),
    );
    const plan = mergeKnuDrafts(drafts, [], ctx(), { vectorsByHash: new Map() });
    expect(plan.created).toBe(1);
    expect(plan.mergedExact).toBe(0);
    expect(plan.upserts).toHaveLength(1);
    expect(plan.upserts[0].passageIds.sort()).toEqual(["p_a", "p_b"]);
    expect(plan.upserts[0].locators).toHaveLength(2);
  });

  test("exact duplicate against a prior KNU appends evidence, not a row", () => {
    const fact = "Measure every route with your own feet.";
    const prior = [priorRow(fact, ["p_old"])];
    const { drafts } = buildKnuDrafts(
      [proposition({ passage_id: "p_a", fact, locators: [{ page: 1, line_start: 3, line_end: 5 }] })],
      ctx(),
    );
    const plan = mergeKnuDrafts(drafts, prior, ctx(), { vectorsByHash: new Map() });
    expect(plan.created).toBe(0);
    expect(plan.mergedExact).toBe(1);
    expect(plan.upserts).toHaveLength(1);
    expect(plan.upserts[0].id).toBe(prior[0].id);
    expect(plan.upserts[0].passageIds).toEqual(["p_old", "p_a"]);
    // prior provenance survives the merge
    expect(plan.upserts[0].model).toBe("mock-chat");
    expect(plan.upserts[0].related).toEqual([{ knu_id: "k_other", rel: "contradicts", note: null }]);
  });

  test("near-duplicate at cosine >= 0.92 merges into the prior KNU", () => {
    const prior = [priorRow("Trust the ground, not the map.", ["p_old"])];
    const vectors = new Map<string, number[]>([
      [factHash("Trust the ground, not the map."), unit([1, 0, 0])],
      [factHash("Trust the terrain, not the map."), unit([1, 0.03, 0])],
      [factHash("Something unrelated entirely."), unit([0, 1, 0])],
    ]);
    const { drafts } = buildKnuDrafts(
      [
        proposition({ passage_id: "p_a", fact: "Trust the terrain, not the map." }),
        proposition({ passage_id: "p_b", fact: "Something unrelated entirely." }),
      ],
      ctx(),
    );
    const plan = mergeKnuDrafts(drafts, prior, ctx(), { vectorsByHash: vectors });
    expect(KNU_NEAR_DUP_COSINE).toBe(0.92);
    expect(plan.mergedNear).toBe(1);
    expect(plan.created).toBe(1);
    const merged = plan.upserts.find((row) => row.id === prior[0].id);
    expect(merged?.passageIds).toEqual(["p_old", "p_a"]);
  });

  test("contradicts edges ride through as pending passage-level relations", () => {
    const { drafts } = buildKnuDrafts(
      [
        proposition({
          passage_id: "p_a",
          fact: "Always scout the ford yourself.",
          related: [{ passage_id: "p_b", rel: "contradicts" }],
        }),
      ],
      ctx(),
    );
    const plan = mergeKnuDrafts(drafts, [], ctx(), { vectorsByHash: new Map() });
    expect(plan.created).toBe(1);
    expect(plan.pendingRelated).toEqual([
      { knuId: plan.upserts[0].id, passageId: "p_b", rel: "contradicts" },
    ]);
  });

  test("prior contradicts edges survive an exact merge", () => {
    const fact = "Speed without patience collapses.";
    const prior = [priorRow(fact, ["p_old"])];
    const { drafts } = buildKnuDrafts([proposition({ passage_id: "p_a", fact })], ctx());
    const plan = mergeKnuDrafts(drafts, prior, ctx(), { vectorsByHash: new Map() });
    expect(plan.upserts[0].related).toEqual([
      { knu_id: "k_other", rel: "contradicts", note: null },
    ]);
  });
});
