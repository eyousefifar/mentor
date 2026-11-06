import { countTokens } from "../chunker/tokens";
import { config } from "../config";

/**
 * Hard budgets for the agentic chunker (docs/03). Values are enforced in
 * src/jobs (this module + the ingest handler); breach behavior per docs/03:
 * sibling searches stop and proceed, extraction rounds mark the batch
 * partial, oversized runs split the batch, wall time checkpoints + partial
 * (resumable), cloud spend finishes local-only with a flag.
 */

export interface ChunkerBudget {
  /** wall time per source */
  maxWallMs: number;
  /** input tokens per agent run; breach -> split the batch */
  maxInputTokensPerRun: number;
  /** output tokens per agent run; breach -> split the batch */
  maxOutputTokensPerRun: number;
  /** extraction rounds per batch (1 local + 2 retry/escalate) */
  maxExtractionRoundsPerBatch: number;
  /** sibling searches per passage (= KNN k) */
  siblingSearchesPerPassage: number;
  /** cloud spend per source; breach -> finish with local only, flag */
  maxCloudCostUsd: number;
  /**
   * Planning rate for cloud cost accounting (USD per 1M tokens, blended
   * in+out). docs/03 names a USD budget without a tariff table; this
   * constant converts measured usage into the budget's currency and is
   * deliberately conservative.
   */
  cloudCostUsdPerMTok: number;
}

/** docs/03 hard budget table. */
export const DEFAULT_CHUNKER_BUDGET: ChunkerBudget = {
  maxWallMs: 30 * 60 * 1000,
  maxInputTokensPerRun: 60_000,
  maxOutputTokensPerRun: 8_000,
  maxExtractionRoundsPerBatch: 3,
  siblingSearchesPerPassage: 8,
  maxCloudCostUsd: 1,
  cloudCostUsdPerMTok: 2,
};

/**
 * Job-budget overrides (validated at the jobs boundary with
 * jobBudgetSchema in the handler) layered over the defaults; the cloud cap
 * defaults from config MAX_CLOUD_COST_USD when the job does not pin one.
 */
export function resolveChunkerBudget(
  overrides?: { maxWallMs?: number; maxCloudCostUsd?: number } | null,
): ChunkerBudget {
  return {
    ...DEFAULT_CHUNKER_BUDGET,
    maxWallMs:
      typeof overrides?.maxWallMs === "number" && overrides.maxWallMs > 0
        ? overrides.maxWallMs
        : DEFAULT_CHUNKER_BUDGET.maxWallMs,
    maxCloudCostUsd:
      typeof overrides?.maxCloudCostUsd === "number" && overrides.maxCloudCostUsd >= 0
        ? overrides.maxCloudCostUsd
        : config.maxCloudCostUsd,
  };
}

/** Stats that ride the job checkpoint so resume keeps the accounting. */
export interface BudgetStats {
  /** passages/KNUs embedded this source (docs/03 coverage reporting) */
  embedded: number;
  cloudCostUsd: number;
  cloudCapped: boolean;
  extractionRounds: number;
  partialBatches: number;
  unitsDropped: number;
  knusCreated: number;
  knusMergedExact: number;
  knusMergedNear: number;
  /** passage-level relation edges awaiting KNU resolution at finalize */
  pendingRelated: { knuId: string; passageId: string; rel: string }[];
}

export function emptyBudgetStats(): BudgetStats {
  return {
    embedded: 0,
    cloudCostUsd: 0,
    cloudCapped: false,
    extractionRounds: 0,
    partialBatches: 0,
    unitsDropped: 0,
    knusCreated: 0,
    knusMergedExact: 0,
    knusMergedNear: 0,
    pendingRelated: [],
  };
}

export function reviveBudgetStats(raw: unknown): BudgetStats {
  const base = emptyBudgetStats();
  if (typeof raw !== "object" || raw === null) return base;
  const merged = { ...base, ...(raw as Partial<BudgetStats>) };
  if (!Array.isArray(merged.pendingRelated)) merged.pendingRelated = [];
  // Bound checkpoint growth: edges beyond the cap are dropped, not resolved.
  if (merged.pendingRelated.length > 5000) merged.pendingRelated = [];
  for (const key of Object.keys(base) as (keyof BudgetStats)[]) {
    if (key === "pendingRelated" || key === "cloudCapped") continue;
    const value = merged[key] as unknown;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      (merged as Record<string, unknown>)[key] = base[key];
    }
  }
  merged.cloudCapped = Boolean(merged.cloudCapped);
  return merged;
}

/**
 * Mutable budget state for one job attempt. `now` is injectable so tests
 * drive wall-time breaches with a fake clock (docs/09 phase 3 acceptance).
 */
export class BudgetTracker {
  readonly budget: ChunkerBudget;
  readonly stats: BudgetStats;
  private readonly startedAt: number;
  private readonly now: () => number;
  private readonly roundsByBatch = new Map<number, number>();

  constructor(
    budget: ChunkerBudget,
    opts: { now?: () => number; stats?: BudgetStats; startedAt?: number } = {},
  ) {
    this.budget = budget;
    this.now = opts.now ?? (() => Date.now());
    this.startedAt = opts.startedAt ?? this.now();
    this.stats = opts.stats ?? emptyBudgetStats();
  }

  elapsedMs(): number {
    return this.now() - this.startedAt;
  }

  wallExceeded(): boolean {
    return this.elapsedMs() > this.budget.maxWallMs;
  }

  roundsUsed(batchIndex: number): number {
    return this.roundsByBatch.get(batchIndex) ?? 0;
  }

  canRunRound(batchIndex: number): boolean {
    return this.roundsUsed(batchIndex) < this.budget.maxExtractionRoundsPerBatch;
  }

  recordRound(batchIndex: number): void {
    this.stats.extractionRounds += 1;
    this.roundsByBatch.set(batchIndex, this.roundsUsed(batchIndex) + 1);
  }

  /** Escalations are cloud calls; capped spend finishes local-only. */
  canSpendCloud(): boolean {
    return !this.stats.cloudCapped;
  }

  /**
   * Account one escalated call's usage. Returns the spend added; flips
   * cloudCapped when the source budget is reached.
   */
  recordCloudUsage(usageIn: number, usageOut: number): number {
    const spend =
      ((usageIn + usageOut) / 1_000_000) * this.budget.cloudCostUsdPerMTok;
    this.stats.cloudCostUsd += spend;
    if (this.stats.cloudCostUsd >= this.budget.maxCloudCostUsd) {
      this.stats.cloudCapped = true;
    }
    return spend;
  }

  markPartialBatch(): void {
    this.stats.partialBatches += 1;
  }
}

/**
 * Input-token budget (docs/03): a batch whose estimated prompt exceeds the
 * per-run cap is recursively halved; single-passage batches run as-is.
 * `estimate` is injectable so tests exercise the split with tiny budgets.
 */
export function splitByInputBudget<T>(
  items: T[],
  estimate: (group: T[]) => number,
  maxInputTokens: number,
): T[][] {
  if (items.length === 0) return [];
  if (items.length === 1) return [items];
  if (estimate(items) <= maxInputTokens) return [items];
  const mid = Math.ceil(items.length / 2);
  return [
    ...splitByInputBudget(items.slice(0, mid), estimate, maxInputTokens),
    ...splitByInputBudget(items.slice(mid), estimate, maxInputTokens),
  ];
}

/** Token estimate for a prompt-sized string (gpt-tokenizer, budget math). */
export function tokensOf(text: string): number {
  return countTokens(text);
}
