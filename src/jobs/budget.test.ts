import { describe, expect, test } from "bun:test";
import {
  BudgetTracker,
  DEFAULT_CHUNKER_BUDGET,
  emptyBudgetStats,
  resolveChunkerBudget,
  reviveBudgetStats,
  splitByInputBudget,
} from "./budget";
import { config } from "../config";

describe("resolveChunkerBudget", () => {
  test("defaults come from docs/03, cloud cap from config", () => {
    const budget = resolveChunkerBudget(null);
    expect(budget.maxWallMs).toBe(30 * 60 * 1000);
    expect(budget.maxInputTokensPerRun).toBe(60_000);
    expect(budget.maxOutputTokensPerRun).toBe(8_000);
    expect(budget.maxExtractionRoundsPerBatch).toBe(3);
    expect(budget.siblingSearchesPerPassage).toBe(8);
    expect(budget.maxCloudCostUsd).toBe(config.maxCloudCostUsd);
    expect(budget).toEqual({ ...DEFAULT_CHUNKER_BUDGET, maxCloudCostUsd: config.maxCloudCostUsd });
  });

  test("job budget overrides wall time and cloud cap", () => {
    const budget = resolveChunkerBudget({ maxWallMs: 50, maxCloudCostUsd: 0.01 });
    expect(budget.maxWallMs).toBe(50);
    expect(budget.maxCloudCostUsd).toBe(0.01);
  });

  test("empty or invalid overrides fall back to defaults", () => {
    expect(resolveChunkerBudget(undefined).maxWallMs).toBe(DEFAULT_CHUNKER_BUDGET.maxWallMs);
    expect(resolveChunkerBudget({}).maxWallMs).toBe(DEFAULT_CHUNKER_BUDGET.maxWallMs);
    expect(resolveChunkerBudget({ maxWallMs: -1 }).maxWallMs).toBe(
      DEFAULT_CHUNKER_BUDGET.maxWallMs,
    );
  });
});

describe("BudgetTracker with a fake clock (docs/09 acceptance)", () => {
  test("wall breach flips after maxWallMs of fake time", () => {
    let now = 1_000;
    const tracker = new BudgetTracker(
      { ...DEFAULT_CHUNKER_BUDGET, maxWallMs: 500 },
      { now: () => now },
    );
    expect(tracker.wallExceeded()).toBe(false);
    now += 300;
    expect(tracker.wallExceeded()).toBe(false);
    now += 250; // 550 > 500
    expect(tracker.elapsedMs()).toBe(550);
    expect(tracker.wallExceeded()).toBe(true);
  });

  test("round budget: 3 rounds per batch, counted independently per batch", () => {
    const tracker = new BudgetTracker(DEFAULT_CHUNKER_BUDGET);
    expect(tracker.canRunRound(0)).toBe(true);
    tracker.recordRound(0);
    tracker.recordRound(0);
    expect(tracker.canRunRound(0)).toBe(true);
    tracker.recordRound(0);
    expect(tracker.canRunRound(0)).toBe(false);
    // the next batch gets its own round budget
    expect(tracker.canRunRound(1)).toBe(true);
    expect(tracker.stats.extractionRounds).toBe(3);
  });

  test("cloud spend cap flips capped and blocks escalation", () => {
    // 2 USD per MTok: 600k blended tokens = 1.2 USD > the 1 USD default cap
    const tracker = new BudgetTracker(DEFAULT_CHUNKER_BUDGET);
    expect(tracker.canSpendCloud()).toBe(true);
    tracker.recordCloudUsage(300_000, 300_000);
    expect(tracker.canSpendCloud()).toBe(false);
    expect(tracker.stats.cloudCapped).toBe(true);
    expect(tracker.stats.cloudCostUsd).toBeCloseTo(1.2, 6);
  });

  test("a zero cloud cap caps after the first escalated call", () => {
    const tracker = new BudgetTracker({ ...DEFAULT_CHUNKER_BUDGET, maxCloudCostUsd: 0 });
    tracker.recordCloudUsage(100, 10);
    expect(tracker.stats.cloudCapped).toBe(true);
    expect(tracker.canSpendCloud()).toBe(false);
  });

  test("stats survive a checkpoint round-trip (resume, not restart)", () => {
    const tracker = new BudgetTracker(DEFAULT_CHUNKER_BUDGET);
    tracker.recordRound(0);
    tracker.markPartialBatch();
    tracker.stats.knusCreated = 4;
    tracker.stats.pendingRelated.push({ knuId: "k_1", passageId: "p_1", rel: "extends" });
    const revived = reviveBudgetStats(JSON.parse(JSON.stringify(tracker.stats)));
    expect(revived).toEqual(tracker.stats);
  });

  test("reviveBudgetStats repairs garbage checkpoints", () => {
    const revived = reviveBudgetStats({ cloudCostUsd: "lots", pendingRelated: 42 });
    expect(revived).toEqual(emptyBudgetStats());
    const bloated = reviveBudgetStats({
      ...emptyBudgetStats(),
      pendingRelated: Array.from({ length: 6000 }, () => ({
        knuId: "k",
        passageId: "p",
        rel: "extends",
      })),
    });
    expect(bloated.pendingRelated).toEqual([]);
  });
});

describe("splitByInputBudget (input tokens per agent run)", () => {
  test("under the cap stays one group", () => {
    const items = [1, 2, 3];
    expect(splitByInputBudget(items, (g) => g.length, 10)).toEqual([[1, 2, 3]]);
  });

  test("over the cap halves until every group fits", () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8];
    const groups = splitByInputBudget(items, (g) => g.length, 3);
    expect(groups.map((g) => g.length)).toEqual([2, 2, 2, 2]);
    expect(groups.flat()).toEqual(items);
  });

  test("a single oversized item never splits", () => {
    expect(splitByInputBudget([1], () => 99_999, 10)).toEqual([[1]]);
  });

  test("empty input is no groups", () => {
    expect(splitByInputBudget([], () => 0, 10)).toEqual([]);
  });
});
