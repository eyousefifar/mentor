import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { closeEvalHarness, runEvalHarness } from "./harness";

/**
 * `bun run eval:baseline` (docs/08): re-run the offline harness and record
 * hit@5 / MRR / citation validity as the committed baseline that later runs
 * are gated against. Call only after a deliberate, reviewed change to the
 * index, embedder, prompts, or labels.
 */

const baselinesPath = path.resolve(import.meta.dir, "../../fixtures/eval/baselines.json");

const previous = existsSync(baselinesPath)
  ? (JSON.parse(readFileSync(baselinesPath, "utf8")) as {
      hitAt5: number;
      mrr: number;
      citationValidity: number;
      configHash?: string;
      recordedAt?: string;
    })
  : null;

const result = await runEvalHarness("mentor-eval-baseline");
try {
  const baselines = {
    hitAt5: result.retrieval.scores.hitAt5,
    mrr: result.retrieval.scores.mrr,
    citationValidity: result.citation.scores.validity,
    configHash: result.configHash,
    recordedAt: new Date().toISOString(),
  };

  writeFileSync(baselinesPath, `${JSON.stringify(baselines, null, 2)}\n`);
  console.log(`baseline recorded -> fixtures/eval/baselines.json`);
  console.log(
    `  hit@5=${baselines.hitAt5.toFixed(3)} mrr=${baselines.mrr.toFixed(3)} citationValidity=${baselines.citationValidity.toFixed(3)} configHash=${baselines.configHash}`,
  );
  if (previous) {
    const fmt = (value: number): string => value.toFixed(3);
    console.log(
      `  previous: hit@5=${fmt(previous.hitAt5)} mrr=${fmt(previous.mrr)} citationValidity=${fmt(previous.citationValidity)}`,
    );
  }
} finally {
  closeEvalHarness(result);
}
