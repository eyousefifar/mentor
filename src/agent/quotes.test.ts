import { describe, expect, test } from "bun:test";
import {
  locatorsOf,
  QUOTE_NEAR_MISS_OVERLAP,
  reverifyRepaired,
  tokenOverlap,
  verifyQuoteCandidates,
  type QuotablePassage,
} from "./quotes";

function passage(overrides: Partial<QuotablePassage> = {}): QuotablePassage {
  return {
    passageId: "p_1",
    sourceId: "s_1",
    sourceTitle: "On Strategy",
    mentorName: "Sun Tzu",
    kind: "markdown",
    nodePath: "h1[1]/h2[1]/p[1]",
    pageFrom: 1,
    lineFrom: 5,
    pageTo: 1,
    lineTo: 10,
    text: "Mark the true distances before you plan the march. A route that looks short on the map is often long in the mud.",
    ...overrides,
  };
}

describe("exact quote verification (ANCHOR invariant 1)", () => {
  test("exact substring verifies with locators copied from the passage row", () => {
    const result = verifyQuoteCandidates(
      [{ text: "Mark the true distances before you plan the march.", perspective: 0 }],
      [passage()],
    );
    expect(result.verified).toHaveLength(1);
    expect(result.nearMisses).toHaveLength(0);
    expect(result.dropped).toHaveLength(0);
    expect(result.verified[0].passageId).toBe("p_1");
    expect(result.verified[0].locators).toEqual([{ page: 1, lineFrom: 5, lineTo: 10 }]);
  });

  test("case, whitespace, and curly quotes normalize to a match", () => {
    const quoted = passage({
      text: "Mark the true distances before you \u201cplan\u201d the march. A route that looks short on the map is often long in the mud.",
    });
    const result = verifyQuoteCandidates(
      [
        {
          text: "mark   the TRUE\ndistances before you \"PLAN\" the march.",
          perspective: 0,
        },
      ],
      [quoted],
    );
    expect(result.verified).toHaveLength(1);
  });

  test("hinted source id only orders the search; the passage row supplies truth", () => {
    const other = passage({
      passageId: "p_2",
      sourceId: "s_2",
      mentorName: "Seneca",
      pageFrom: 3,
      lineFrom: 2,
      lineTo: 4,
    });
    const result = verifyQuoteCandidates(
      [{ text: "Mark the true distances", sourceId: "s_9", perspective: 1 }],
      [other, passage()],
    );
    expect(result.verified).toHaveLength(1);
    expect(result.verified[0].passageId).toBe("p_1");
  });

  test("a fake quote is dropped, never accepted", () => {
    const result = verifyQuoteCandidates(
      [{ text: "The wings of strategy unfold only at dawn.", perspective: 0 }],
      [passage()],
    );
    expect(result.verified).toHaveLength(0);
    expect(result.dropped).toHaveLength(1);
    expect(result.dropped[0].reason).toContain("no stored passage");
  });

  test("high token overlap is a near-miss, never a verification", () => {
    const result = verifyQuoteCandidates(
      [{ text: "before you plan the march you mark true distances", perspective: 0 }],
      [passage()],
    );
    expect(result.verified).toHaveLength(0);
    expect(result.nearMisses).toHaveLength(1);
    expect(result.nearMisses[0].overlap).toBeGreaterThanOrEqual(QUOTE_NEAR_MISS_OVERLAP);
    expect(result.nearMisses[0].bestPassageId).toBe("p_1");
  });

  test("tokenOverlap containment math", () => {
    expect(tokenOverlap("plan the march", "Plan the MARCH.")).toBe(1);
    expect(tokenOverlap("plan the march quickly", "Plan the march.")).toBe(0.75);
    expect(tokenOverlap("", "anything")).toBe(0);
  });

  test("multi-page passages yield head and tail locators", () => {
    const multi = passage({ pageFrom: 2, lineFrom: 8, pageTo: 3, lineTo: 5 });
    expect(locatorsOf(multi)).toEqual([
      { page: 2, lineFrom: 8, lineTo: 8 },
      { page: 3, lineFrom: 1, lineTo: 5 },
    ]);
  });

  test("duplicate quote text verifies once", () => {
    const result = verifyQuoteCandidates(
      [
        { text: "Mark the true distances", perspective: 0 },
        { text: "mark the true distances", perspective: 1 },
      ],
      [passage()],
    );
    expect(result.verified).toHaveLength(1);
  });

  test("reverifyRepaired runs the same exact-substring gate", () => {
    const repairedOk = reverifyRepaired(
      [{ perspective: 0, text: "often long in the mud" }],
      [passage()],
      new Set(),
    );
    expect(repairedOk.verified).toHaveLength(1);
    const repairedFake = reverifyRepaired(
      [{ perspective: 0, text: "the mud loves you" }],
      [passage()],
      new Set(),
    );
    expect(repairedFake.verified).toHaveLength(0);
    expect(repairedFake.dropped).toBe(1);
    const duplicate = reverifyRepaired(
      [{ perspective: 0, text: "often long in the mud" }],
      [passage()],
      new Set(["often long in the mud"]),
    );
    expect(duplicate.verified).toHaveLength(0);
  });
});
