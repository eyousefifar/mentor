import { existsSync } from "node:fs";
import path from "node:path";

/**
 * `bun run optimize` (docs/09 phase 7): a stub by contract. The automatic
 * loop (measure -> propose prompt/policy change -> re-run eval -> keep on
 * improvement) lands when live eval fixtures have accumulated in eval_runs.
 * Until then it exits clean with the manual procedure.
 */

const baselinesPath = path.resolve(import.meta.dir, "../../fixtures/eval/baselines.json");

console.log("optimize: stub (docs/09 phase 7).");
console.log("");
console.log("Automated optimization is not wired yet. The manual loop it will automate:");
console.log("  1. bun run perf:report        # p50/p95 vs the docs/06 budget table");
console.log("  2. read eval_runs scores      # bun -e or sqlite3 data/mentor.sqlite");
console.log("  3. change ONE thing (a versioned prompt, a policy, a budget)");
console.log("  4. MOCK_PROVIDERS=1 bun test  # offline suites must not regress");
console.log("  5. bun run eval:baseline      # only after a deliberate, reviewed improvement");

if (existsSync(baselinesPath)) {
  const baselines = JSON.parse(await Bun.file(baselinesPath).text()) as {
    hitAt5?: number;
    mrr?: number;
    citationValidity?: number;
    recordedAt?: string;
  };
  console.log("");
  console.log(
    `current baseline (recorded ${baselines.recordedAt ?? "unknown"}): hit@5=${baselines.hitAt5}, mrr=${baselines.mrr}, citationValidity=${baselines.citationValidity}`,
  );
} else {
  console.log("");
  console.log("no baseline recorded yet; run `bun run eval:baseline` after a green eval.");
}
