import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { closeEvalHarness, runEvalHarness } from "./harness";
import { listEvalRuns } from "./record";
import { loadEvalConfig } from "./config";

/**
 * Phase 7 eval gates as a test (docs/08, docs/09): every offline suite runs
 * under MOCK_PROVIDERS=1, scores land in eval_runs, and the eval.config.json
 * gates must hold. The committed baseline (fixtures/eval/baselines.json)
 * catches silent retrieval/embedding regressions: scores may only improve.
 */

const REPO_ROOT = path.resolve(import.meta.dir, "../..");

interface Baselines {
  hitAt5: number;
  mrr: number;
  citationValidity: number;
  configHash?: string;
  recordedAt?: string;
}

function loadBaselines(): Baselines | null {
  const file = path.join(REPO_ROOT, "fixtures/eval/baselines.json");
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as Baselines;
}

describe("phase 7 eval harness (docs/08)", () => {
  const baselines = loadBaselines();
  let result: Awaited<ReturnType<typeof runEvalHarness>> | null = null;

  afterAll(() => {
    if (result) closeEvalHarness(result);
  });

  test("all suites run and meet the eval.config.json gates", async () => {
    result = await runEvalHarness("mentor-eval-test");

    const allViolations = result.suites.flatMap((suite) =>
      suite.violations.map((violation) => `${suite.suite}: ${violation}`),
    );
    expect(allViolations).toEqual([]);
  });

  test("citation validity >= 0.95 over emitted citations + prose spans", () => {
    expect(result).not.toBeNull();
    const scores = result!.citation.scores;
    expect(scores.answers).toBeGreaterThanOrEqual(8);
    expect(scores.total).toBeGreaterThanOrEqual(10);
    expect(scores.validity).toBeGreaterThanOrEqual(loadEvalConfig().gates.citationValidity);
    if (baselines) {
      expect(scores.validity).toBeGreaterThanOrEqual(baselines.citationValidity);
    }
    expect(scores.fakeQuoteLeaked).toBe(false);
    expect(scores.quotesRowsValid).toBe(true);
  });

  test("hit@5 + MRR recorded in eval_runs and not below the committed baseline", () => {
    expect(result).not.toBeNull();
    const scores = result!.retrieval.scores;
    expect(scores.pairs).toBeGreaterThanOrEqual(30);

    // The baseline is the cross-run gate (docs/08: re-run on ANY
    // index/embedding change). Deterministic mock scores must never drop.
    if (baselines) {
      expect(scores.hitAt5).toBeGreaterThanOrEqual(baselines.hitAt5);
      expect(scores.mrr).toBeGreaterThanOrEqual(baselines.mrr);
    }

    const rows = listEvalRuns(result!.corpus.db.handle, "retrieval");
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0].scores?.hitAt5).toBe(scores.hitAt5);
    expect(rows[0].configHash).toBe(result!.configHash);
  });

  test("every suite wrote one eval_runs row under the same config hash", () => {
    expect(result).not.toBeNull();
    const rows = listEvalRuns(result!.corpus.db.handle);
    const suites = new Set(rows.map((row) => row.scores?.suite));
    expect(suites).toEqual(
      new Set([
        "retrieval",
        "citation_validity",
        "advice_rubric",
        "memory_correctness",
        "safety_probes",
        "idempotency",
      ]),
    );
    for (const row of rows) {
      expect(row.configHash).toBe(result!.configHash);
    }
  });
});
