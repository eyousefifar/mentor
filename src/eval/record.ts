import { desc } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { DbHandle } from "../db/client";
import { evalRuns } from "../db/schema";

/**
 * eval_runs recorder (docs/01 truth table, docs/08 harness): one row per
 * suite per run, `config_hash` identifying the evaluated configuration and
 * `scores_json` carrying the suite name plus its scores.
 */

export interface EvalScores {
  /** suite name: retrieval | citation_validity | advice_rubric | memory_correctness | safety_probes | idempotency | perf_live */
  suite: string;
  [key: string]: unknown;
}

export function recordEvalRun(
  handle: DbHandle,
  input: { configHash: string; scores: EvalScores },
): string {
  const id = `ev_${nanoid(12)}`;
  handle.db
    .insert(evalRuns)
    .values({
      id,
      configHash: input.configHash,
      scoresJson: JSON.stringify(input.scores),
    })
    .run();
  return id;
}

export interface EvalRunRow {
  id: string;
  configHash: string | null;
  scores: EvalScores | null;
  createdAt: string;
}

export function listEvalRuns(handle: DbHandle, suite?: string): EvalRunRow[] {
  const rows = handle.db.select().from(evalRuns).orderBy(desc(evalRuns.createdAt)).all();
  const parsed: EvalRunRow[] = rows.map((row) => ({
    id: row.id,
    configHash: row.configHash,
    scores: safeScores(row.scoresJson),
    createdAt: row.createdAt,
  }));
  return suite ? parsed.filter((row) => row.scores?.suite === suite) : parsed;
}

export function latestEvalRun(handle: DbHandle, suite: string): EvalRunRow | null {
  const rows = listEvalRuns(handle).filter((row) => row.scores?.suite === suite);
  return rows[0] ?? null;
}

function safeScores(json: string | null): EvalScores | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as unknown;
    return typeof parsed === "object" && parsed !== null ? (parsed as EvalScores) : null;
  } catch {
    return null;
  }
}
