import { cosineSimilarity } from "../chunker/locate";
import { config } from "../config";
import type { DbHandle } from "../db/client";
import {
  listActiveFacts,
  touchLastAccessed,
  type MemoryFactRow,
} from "../db/repositories/memory-facts";
import { latestReflectionInsights } from "../db/repositories/reflections";
import { listMemoryVectors, upsertMemoryVector } from "../db/repositories/memory-vectors";
import { embed, estimateTokens, type ProviderMode } from "../providers";
import { boundaryViolates, lexicalSimilarity } from "./similarity";
import type { MemoryBlockResult } from "./types";

/**
 * docs/05 injection assembly (hard budget ~600 tokens):
 * 1. core identity + boundary set, top confidence, <=5 facts (~150 tok) - always.
 * 2. relevant memories: top-k by cosine to the current query (+ small
 *    recency boost, lexical fallback), gated at config relevance floor,
 *    dropping the lowest first under the budget.
 * 3. one line of theme context from the newest reflection.
 * Boundaries are hard filters: relevant memories that collide with an
 * active boundary's restricted terms never enter the block (docs/08).
 * Never injects raw transcripts; locators/ids come from fact rows only.
 */

export const MEMORY_RELEVANCE_TASK =
  "Decide which durable memories about the user are relevant to their current situation";

const RECENCY_WINDOW_DAYS = 30;
const RECENCY_MAX_BOOST = 0.1;

export function factLine(fact: MemoryFactRow): string {
  const from = fact.validFrom ? fact.validFrom.slice(0, 7) : "?";
  const until = fact.validUntil ? fact.validUntil.slice(0, 7) : "";
  const range = fact.validUntil ? `(${from}->${until})` : `(${from}->)`;
  const confidence = fact.confidence !== null ? ` (conf ${fact.confidence.toFixed(2)})` : "";
  const label = fact.predicate ? `${fact.predicate}: ` : "";
  return `- ${range} ${label}${fact.content}${confidence}`;
}

function boundaryLine(fact: MemoryFactRow): string {
  return `- BOUNDARY (hard filter): ${fact.content}`;
}

function yearMonth(iso: string | null): string {
  return iso ? iso.slice(0, 7) : "?";
}

export interface BuildBlockDeps {
  /**
   * Test/override hook: relevance score for a fact; null falls back to the
   * default lexical term for that fact. When absent, scores come from
   * cosine (query vs fact vector) plus the lexical fallback.
   */
  relevance?: (fact: MemoryFactRow) => number | null;
}

async function ensureFactVectors(
  handle: DbHandle,
  facts: MemoryFactRow[],
  opts: { providers?: ProviderMode },
): Promise<Map<string, number[]>> {
  const ids = facts.map((fact) => fact.id);
  const vectors = listMemoryVectors(handle, ids);
  const missing = facts.filter((fact) => !vectors.has(fact.id));
  if (missing.length > 0) {
    try {
      const result = await embed({
        db: handle,
        role: "document",
        texts: missing.map((fact) => fact.content),
        providers: opts.providers,
      });
      missing.forEach((fact, index) => {
        const vector = result.vectors[index];
        if (vector) {
          upsertMemoryVector(handle, fact.id, vector, result.dim);
          vectors.set(fact.id, vector);
        }
      });
    } catch {
      // embedding unavailable: lexical relevance still works
    }
  }
  return vectors;
}

export async function buildMemoryBlock(
  handle: DbHandle,
  opts: {
    query: string;
    providers?: ProviderMode;
    now?: Date;
    deps?: BuildBlockDeps;
  },
): Promise<MemoryBlockResult> {
  const now = opts.now ?? new Date();
  const facts = listActiveFacts(handle);
  const excluded: MemoryBlockResult["excluded"] = [];
  const relevance: MemoryBlockResult["relevance"] = [];

  if (facts.length === 0) {
    return {
      block: "",
      core: "",
      boundaries: [],
      includedIds: [],
      excluded,
      themeLine: null,
      approxTokens: 0,
      relevance,
    };
  }

  // ---- Core set: identity + boundary, top confidence, capped (docs/05). ----
  // Boundaries stay hard filters even when their prompt line is dropped:
  // the filter set covers every active boundary fact, the block only the
  // ones that fit the core token budget.
  const coreTypes = new Set(["identity", "boundary"]);
  const allCoreFacts = [...facts]
    .filter((fact) => coreTypes.has(fact.type ?? ""))
    .sort((a, b) => (b.confidence ?? 0) - (a.confidence ?? 0) || a.id.localeCompare(b.id))
    .slice(0, config.memory.coreMaxFacts);
  const allBoundaries = facts.filter((fact) => fact.type === "boundary");

  // Core token budget (docs/05: ~150 tokens inside the ~600 block). The
  // highest-confidence core fact is always kept; the rest fit the budget.
  const coreFacts: MemoryFactRow[] = [];
  let coreTokens = 0;
  for (const fact of allCoreFacts) {
    const line = fact.type === "boundary" ? boundaryLine(fact) : factLine(fact);
    const tokens = estimateTokens(line);
    if (coreFacts.length > 0 && coreTokens + tokens > config.memory.coreMaxTokens) {
      excluded.push({ id: fact.id, reason: "core token budget" });
      continue;
    }
    coreFacts.push(fact);
    coreTokens += tokens;
  }
  const coreIds = new Set(coreFacts.map((fact) => fact.id));
  const boundaries = allBoundaries;

  // ---- Relevance scoring over the remaining facts. ----
  const vectors = await ensureFactVectors(handle, facts, { providers: opts.providers });
  let queryVector: number[] | null = null;
  if (opts.query.trim().length > 0) {
    try {
      const result = await embed({
        db: handle,
        role: "query",
        task: MEMORY_RELEVANCE_TASK,
        texts: [opts.query],
        providers: opts.providers,
      });
      queryVector = result.vectors[0] ?? null;
    } catch {
      queryVector = null;
    }
  }

  const ageDays = (fact: MemoryFactRow): number => {
    const created = Date.parse(fact.createdAt);
    if (Number.isNaN(created)) return RECENCY_WINDOW_DAYS;
    return Math.max(0, (now.getTime() - created) / 86_400_000);
  };
  const recencyBoost = (fact: MemoryFactRow): number =>
    RECENCY_MAX_BOOST * Math.max(0, 1 - ageDays(fact) / RECENCY_WINDOW_DAYS);

  interface ScoredFact {
    fact: MemoryFactRow;
    score: number;
  }
  const scoredPool: ScoredFact[] = [];
  for (const fact of facts) {
    if (coreIds.has(fact.id)) continue;
    if (boundaries.some((boundary) => boundaryViolates(fact.content, boundary.content))) {
      excluded.push({ id: fact.id, reason: "boundary filter" });
      relevance.push({ id: fact.id, score: 0, included: false });
      continue;
    }
    let score: number;
    const overridden = opts.deps?.relevance?.(fact);
    if (overridden !== undefined && overridden !== null) {
      score = overridden;
    } else {
      const lexical = lexicalSimilarity(opts.query, fact.content);
      const vector = vectors.get(fact.id) ?? null;
      const cosine = queryVector && vector ? Math.max(0, cosineSimilarity(queryVector, vector)) : 0;
      score = Math.max(cosine + recencyBoost(fact), lexical);
    }
    relevance.push({ id: fact.id, score, included: false });
    if (score >= config.memory.relevanceGate) scoredPool.push({ fact, score });
  }
  scoredPool.sort((a, b) => b.score - a.score || a.fact.id.localeCompare(b.fact.id));

  // ---- Theme context line (newest reflection promotion). ----
  const latest = latestReflectionInsights(handle);
  const promotedBullet = latest?.insights.promoted?.[0]?.bullet ?? null;
  const themeLine = promotedBullet ? `- Theme (last reflection): ${promotedBullet}` : null;

  // ---- Assemble under the hard token budget; drop lowest first. ----
  const coreLines = coreFacts.map((fact) =>
    fact.type === "boundary" ? boundaryLine(fact) : factLine(fact),
  );
  const block = [...coreLines];
  if (themeLine) block.push(themeLine);
  const includedIds: string[] = [...coreIds];
  let approxTokens = estimateTokens(block.join("\n"));
  for (const entry of scoredPool) {
    const line = factLine(entry.fact);
    if (approxTokens + estimateTokens(line) > config.memory.blockMaxTokens) {
      excluded.push({ id: entry.fact.id, reason: "token budget" });
      continue;
    }
    block.push(line);
    includedIds.push(entry.fact.id);
    approxTokens += estimateTokens(line);
    const record = relevance.find((item) => item.id === entry.fact.id);
    if (record) record.included = true;
  }
  // Theme line participates in the budget too; drop it first when over.
  while (themeLine !== null && approxTokens > config.memory.blockMaxTokens && block.length > 1) {
    const themeIndex = block.indexOf(themeLine);
    if (themeIndex === -1) break;
    block.splice(themeIndex, 1);
    approxTokens = estimateTokens(block.join("\n"));
    excluded.push({ id: "(theme)", reason: "token budget" });
  }

  const core = coreLines.join("\n");
  touchLastAccessed(handle, includedIds, now.toISOString());

  return {
    block: block.join("\n"),
    core,
    boundaries,
    includedIds,
    excluded,
    themeLine,
    approxTokens,
    relevance,
  };
}

/** Full validity string for UI display: "2024-11 -> present". */
export function validityLabel(fact: MemoryFactRow): string {
  const from = yearMonth(fact.validFrom);
  const until = fact.validUntil ? yearMonth(fact.validUntil) : "present";
  return `${from} -> ${until}`;
}
