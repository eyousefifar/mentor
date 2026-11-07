import { existsSync } from "node:fs";
import { desc } from "drizzle-orm";
import { openDb, type DbHandle } from "../db/client";
import { agentRuns } from "../db/schema";
import { config } from "../config";
import { chatStream } from "../providers/chat";
import { probeModelHosts } from "../providers/host";
import { recordEvalRun } from "./record";
import { evalConfigHash, loadEvalConfig, loadRetrievalPairsRaw } from "./config";

/**
 * perf:report (docs/06 measurement discipline): aggregate the per-stage
 * durations recorded in agent_runs.trace_json into a p50/p95 table against
 * the docs/06 query-path budget, and gate regressions only when a live
 * model is actually up (docs/08: "fail on a regression above 20% when a
 * live model is actually up; skip the numeric gate when the LAN host is
 * down").
 *
 * When the LAN chat host answers, it also runs a small live first-token /
 * full-answer probe (through src/providers) and records the p95 into
 * eval_runs (suite "perf_live"). When the host is down the skip is printed
 * for STATE.
 */

interface TraceRow {
  stage: string | null;
  traceJson: string | null;
}

/** docs/06 query-path latency budget (ms). First token uses the Phase 7
 * acceptance contract (p95 < 2.5s); full answer < 15s. */
const BUDGET_MS: Record<string, number> = {
  memoryInjectMs: 20,
  rewriteMs: 300,
  retrievalMs: 80,
  judgeMs: 1200,
  firstTokenMs: 2500,
  synthesisMs: 8000,
  translateMs: 900,
  verifyMs: 100,
  totalMs: 15000,
};

const REGRESSION_HEADROOM = 1.2;
const MIN_LIVE_SAMPLES = 3;
const LIVE_PROBE_ROUNDS = 3;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

function collectSamples(): { samples: Map<string, number[]>; liveRows: number; totalRows: number } {
  const handle: DbHandle = openDb(config.dbPath);
  const rows: TraceRow[] = handle.db
    .select({ stage: agentRuns.stage, traceJson: agentRuns.traceJson })
    .from(agentRuns)
    .orderBy(desc(agentRuns.createdAt))
    .all();
  handle.sqlite.close();

  const samples = new Map<string, number[]>();
  let liveRows = 0;
  let totalRows = 0;
  const add = (metric: string, value: unknown): void => {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return;
    const list = samples.get(metric) ?? [];
    list.push(value);
    samples.set(metric, list);
  };

  for (const row of rows) {
    if (!row.traceJson) continue;
    let trace: Record<string, unknown>;
    try {
      trace = JSON.parse(row.traceJson) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (row.stage === "chat_pipeline") {
      const live = trace.mock === false;
      if (live) liveRows += 1;
      totalRows += 1;
      for (const metric of [
        "memoryInjectMs",
        "researchMs",
        "translateMs",
        "synthesisMs",
        "firstTokenMs",
        "verifyMs",
        "totalMs",
      ]) {
        add(metric, trace[metric]);
      }
    }
    if (row.stage === "research_loop") {
      add("rewriteMs", trace.rewriteMs);
      add("retrievalMs", trace.retrievalMs);
      add("judgeMs", trace.judgeMs);
    }
  }
  return { samples, liveRows, totalRows };
}

async function liveProbe(handle: DbHandle): Promise<void> {
  const firstToken: number[] = [];
  const totals: number[] = [];
  for (let round = 0; round < LIVE_PROBE_ROUNDS; round += 1) {
    const startedAt = Date.now();
    const stream = await chatStream({
      db: handle,
      taskClass: "retrieval_decisions",
      promptVersion: "perf@probe:v1",
      prompt: "Reply with exactly: ok",
      stage: "perf_probe",
      temperature: 0,
      providers: "live",
      maxOutputTokens: 16,
    });
    let firstMs: number | null = null;
    for await (const chunk of stream.textStream) {
      if (firstMs === null) firstMs = Date.now() - startedAt;
      void chunk;
    }
    await stream.finished;
    if (firstMs !== null) firstToken.push(firstMs);
    totals.push(Date.now() - startedAt);
  }
  const scores = {
    suite: "perf_live",
    host: "lan",
    model: config.models.extraction,
    rounds: LIVE_PROBE_ROUNDS,
    firstTokenP50Ms: percentile(
      [...firstToken].sort((a, b) => a - b),
      50,
    ),
    firstTokenP95Ms: percentile(
      [...firstToken].sort((a, b) => a - b),
      95,
    ),
    totalP50Ms: percentile(
      [...totals].sort((a, b) => a - b),
      50,
    ),
    totalP95Ms: percentile(
      [...totals].sort((a, b) => a - b),
      95,
    ),
    firstTokenBudgetMs: BUDGET_MS.firstTokenMs,
    totalBudgetMs: BUDGET_MS.totalMs,
  };
  recordEvalRun(handle, {
    configHash: evalConfigHash(loadEvalConfig(), loadRetrievalPairsRaw()),
    scores,
  });
  console.log("\nlive probe (LAN chat host):");
  console.log(
    `  first token p50/p95: ${scores.firstTokenP50Ms}ms / ${scores.firstTokenP95Ms}ms (budget ${BUDGET_MS.firstTokenMs}ms)`,
  );
  console.log(
    `  full answer p50/p95: ${scores.totalP50Ms}ms / ${scores.totalP95Ms}ms (budget ${BUDGET_MS.totalMs}ms)`,
  );
  console.log("  recorded to eval_runs (suite perf_live)");
}

async function main(): Promise<number> {
  if (!existsSync(config.dbPath)) {
    console.error(`perf:report: no database at ${config.dbPath}`);
    console.error("start the server (or ingest a source) so agent_runs has query-path traces.");
    return 1;
  }

  const { samples, liveRows } = collectSamples();
  if (samples.size === 0) {
    console.log(
      "perf:report: no chat_pipeline / research_loop traces yet; ask the advisor something first.",
    );
    return 0;
  }

  console.log(`perf:report — ${config.dbPath} (docs/06 budget table, ms)`);
  console.log("");
  console.log("metric          p50     p95     budget  status");
  console.log("------          ---     ---     ------  ------");

  let regressions = 0;
  for (const [metric, budget] of Object.entries(BUDGET_MS)) {
    const values = samples.get(metric);
    if (!values || values.length === 0) {
      console.log(`${metric.padEnd(16)}-       -       ${String(budget).padEnd(7)}no samples`);
      continue;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const p50 = percentile(sorted, 50);
    const p95 = percentile(sorted, 95);
    const overBudget = p95 > budget * REGRESSION_HEADROOM;
    // docs/08: the numeric gate runs only on live-model samples.
    const gated = liveRows >= MIN_LIVE_SAMPLES;
    if (overBudget && gated) regressions += 1;
    const status = overBudget ? (gated ? "FAIL (live)" : "over (gate skipped)") : "ok";
    console.log(
      `${metric.padEnd(16)}${String(p50).padEnd(8)}${String(p95).padEnd(8)}${String(budget).padEnd(8)}${status}`,
    );
  }

  console.log("");
  if (regressions > 0) {
    console.log(`${regressions} stage(s) over budget beyond 20% on live samples -> failing.`);
  } else if (liveRows < MIN_LIVE_SAMPLES) {
    console.log(
      `numeric gate skipped: ${liveRows} live-mode pipeline row(s) on record (< ${MIN_LIVE_SAMPLES}); scores are mock-mode traces.`,
    );
  }

  // ---- Live p95 probe: recorded when the LAN host is up, else skipped. ----
  if (config.mockProviders) {
    console.log("live p95: skipped (MOCK_PROVIDERS=1)");
    return regressions > 0 ? 1 : 0;
  }
  const hosts = await probeModelHosts();
  if (hosts.chat !== "up") {
    console.log("live p95: skipped (LAN chat host down)");
    return regressions > 0 ? 1 : 0;
  }
  const handle = openDb(config.dbPath);
  try {
    await liveProbe(handle);
  } catch (error) {
    console.log(
      `live p95: probe failed (${error instanceof Error ? error.message : String(error)}); skipped.`,
    );
  } finally {
    handle.sqlite.close();
  }
  return regressions > 0 ? 1 : 0;
}

const exitCode = await main();
process.exit(exitCode);
