import type { DbHandle } from "../db/client";
import { getPage } from "../db/repositories/pages";
import type { MemoryFactRow } from "../db/repositories/memory-facts";
import { recordAgentRun } from "../db/repositories/agent-runs";
import { embed, chatComplete, type ProviderMode } from "../providers";
import { buildHydePrompt, buildHydeSystem, HYDE_PROMPT_VERSION } from "../prompts/hyde";
import {
  hybridSearch,
  channelTotals,
  type HybridSearchResult,
  type ResearchCandidate,
  JUDGE_CANDIDATE_CAP,
} from "../search";
import { ftsQueryFrom } from "../search/fts";
import { applyBoundaryFilters } from "../memory/boundaries";
import { judgeSufficiency, type JudgeOutput } from "./judge";
import { rewriteQuery } from "./rewrite";
import type { RewriteOutput } from "./schemas";

/**
 * The retrieval agent loop (docs/04): REWRITE -> (RETRIEVE -> JUDGE)+ ->
 * PAGE_FETCH? with budgets (hops<=3, page_fetches<=2, research tokens
 * <=6000) and loop detection (identical candidate sets across hops break
 * the loop). Overrun degrades honestly: the final mode is computed here,
 * not by the model (ANCHOR invariant 5).
 */

export const LOOP_BUDGETS = {
  maxHops: 3,
  maxPageFetches: 2,
  maxResearchTokens: 6000,
} as const;

/** Query embedding instruction (ANCHOR invariant 7: query role carries the task). */
export const EMBED_TASK_RETRIEVAL =
  "Given a user situation, retrieve the mentor passages and facts that advise on it";

export interface LoopStageEvent {
  stage: "rewriting" | "researching" | "reading_page";
  label: string;
}

export interface PageRead {
  sourceId: string;
  page: number;
  text: string;
}

export interface ResearchOutcome {
  facets: RewriteOutput["facets"];
  subqueries: string[];
  filters: RewriteOutput["filters"];
  candidates: ResearchCandidate[];
  pages: PageRead[];
  verdict: JudgeOutput | null;
  verdicts: JudgeOutput[];
  sufficient: boolean;
  hops: number;
  searches: number;
  pageFetches: number;
  cacheHit: boolean;
  researchTokensIn: number;
  researchTokensOut: number;
  hydeApplied: boolean;
  loopBrokenBy: "sufficient" | "budget_tokens" | "budget_hops" | "same_candidates" | "exhausted";
  finalMode: "grounded" | "partial" | "outside";
  runId: string;
}

export interface LoopDeps {
  rewrite?: typeof rewriteQuery;
  judge?: typeof judgeSufficiency;
  search?: (
    handle: DbHandle,
    opts: {
      queries: { text: string; vector: number[] | null }[];
      filters: RewriteOutput["filters"];
    },
  ) => HybridSearchResult;
  embedTexts?: (
    handle: DbHandle,
    texts: string[],
  ) => Promise<{ vectors: number[][]; usageIn: number; usageOut: number }>;
}

const DEFAULT_SEARCH = (
  handle: DbHandle,
  opts: { queries: { text: string; vector: number[] | null }[]; filters: RewriteOutput["filters"] },
): HybridSearchResult => hybridSearch(handle, opts);

const DEFAULT_EMBED = async (handle: DbHandle, texts: string[]) => {
  const result = await embed({
    db: handle,
    role: "query",
    task: EMBED_TASK_RETRIEVAL,
    texts,
  });
  return {
    vectors: result.vectors,
    usageIn: 0,
    usageOut: 0,
  };
};

/** Deterministic fallback when the rewrite model fails or returns nothing. */
export function fallbackRewrite(content: string): RewriteOutput {
  const subqueries = [ftsQueryFrom(content) ?? content.slice(0, 120)]
    .filter(Boolean)
    .map((query) => query);
  const second = `${subqueries[0] ?? ""} principle advice`.trim();
  return {
    facets: { conflict_type: null, emotional_state: null, stakeholders: null, user_goal: null },
    subqueries:
      second.length > 0
        ? [...new Set([subqueries[0] ?? "", second])].slice(0, 2)
        : [content.slice(0, 120)],
    filters: { mentor: null, kind: null },
  };
}

/** Append gap keywords to the subqueries (deterministic refine, docs/04). */
export function refineSubqueries(subqueries: string[], gaps: string[]): string[] {
  const refined = [...subqueries];
  for (const gap of gaps) {
    const terms = ftsQueryFrom(gap, { maxTerms: 5 });
    if (!terms) continue;
    refined.push(terms);
  }
  return [...new Set(refined)].slice(0, 5);
}

function candidateKey(candidates: ResearchCandidate[]): string {
  return candidates
    .map((candidate) => candidate.passageId)
    .sort()
    .join("|");
}

export async function runResearch(
  handle: DbHandle,
  opts: {
    content: string;
    messageId?: string | null;
    memoryCore?: string;
    /** active boundary facts: hard filter between search results and the
     * judge (docs/08: applied before retrieval, code not prompt text) */
    boundaries?: MemoryFactRow[];
    providers?: ProviderMode;
    budgets?: Partial<typeof LOOP_BUDGETS>;
    deps?: LoopDeps;
    onStage?: (event: LoopStageEvent) => void;
  },
): Promise<ResearchOutcome> {
  const budgets = { ...LOOP_BUDGETS, ...(opts.budgets ?? {}) };
  const rewrite = opts.deps?.rewrite ?? rewriteQuery;
  const judge = opts.deps?.judge ?? judgeSufficiency;
  const search = opts.deps?.search ?? DEFAULT_SEARCH;
  const embedTexts = opts.deps?.embedTexts ?? DEFAULT_EMBED;

  let researchTokensIn = 0;
  let researchTokensOut = 0;
  let pageFetches = 0;
  let searches = 0;
  let hydeApplied = false;
  let hops = 0;
  const pages: PageRead[] = [];
  const verdicts: JudgeOutput[] = [];
  // Per-stage wall time (docs/06 measurement discipline); perf:report reads
  // these out of the research_loop trace_json. rewriteMs is definitely
  // assigned by the try/finally below; the other two accumulate.
  let rewriteMs: number;
  let retrievalMs = 0;
  let judgeMs = 0;

  // REWRITE (cache-backed; falls back to deterministic subqueries on failure)
  opts.onStage?.({ stage: "rewriting", label: "rewriting the question" });
  const fallback = fallbackRewrite(opts.content);
  let facets = fallback.facets;
  let subqueries = fallback.subqueries;
  let filters = { mentor: null, kind: null } as RewriteOutput["filters"];
  let cacheHit = false;
  const rewriteStartedAt = Date.now();
  try {
    const rewritten = await rewrite(handle, {
      content: opts.content,
      memoryCore: opts.memoryCore ?? "",
      messageId: opts.messageId ?? null,
      providers: opts.providers,
    });
    facets = rewritten.facets;
    subqueries = rewritten.subqueries;
    filters = rewritten.filters;
    cacheHit = rewritten.cacheHit;
    researchTokensIn += rewritten.usageIn;
    researchTokensOut += rewritten.usageOut;
  } catch {
    // keep the deterministic fallback; honest degradation, no model needed
  } finally {
    rewriteMs = Date.now() - rewriteStartedAt;
  }

  // Embed once per subquery. A down embedder does not fail the turn:
  // hybrid search already accepts a null vector and answers from FTS.
  let queryVectors: (number[] | null)[] = subqueries.map(() => null);
  try {
    const embedded = await embedTexts(handle, subqueries);
    queryVectors = embedded.vectors;
    researchTokensIn += embedded.usageIn;
    researchTokensOut += embedded.usageOut;
  } catch {
    queryVectors = subqueries.map(() => null);
  }

  let candidates: ResearchCandidate[] = [];
  let previousKey: string | null = null;
  let loopBrokenBy: ResearchOutcome["loopBrokenBy"] = "exhausted";
  let lastVerdict: JudgeOutput | null = null;
  let verdictSufficient = false;
  const boundaries = opts.boundaries ?? [];
  let boundaryFilteredTotal = 0;

  for (let hop = 1; hop <= budgets.maxHops; hop++) {
    hops = hop;
    opts.onStage?.({ stage: "researching", label: `searching the corpus (hop ${hop})` });

    const queries = subqueries.map((text, index) => ({
      text,
      vector: queryVectors[index] ?? null,
    }));
    const searchStartedAt = Date.now();
    let result = search(handle, { queries, filters });
    searches += 1;
    // A rewrite can name a kind or mentor the corpus does not have (the demo
    // note is markdown; the model asked for pdf). An empty filtered search
    // falls open so FTS can still answer.
    if (result.candidates.length === 0 && (filters.mentor !== null || filters.kind !== null)) {
      const open = search(handle, { queries, filters: { mentor: null, kind: null } });
      searches += 1;
      if (open.candidates.length > 0) {
        result = open;
        filters = { mentor: null, kind: null };
      }
    }

    // HyDE is conditional (docs/04): hop 1, keyword-empty, dense found some.
    if (hop === 1) {
      const totals = channelTotals(handle, { queries, filters });
      if (totals.fts === 0 && totals.vec > 0) {
        opts.onStage?.({ stage: "researching", label: "expanding with a corpus-style passage" });
        hydeApplied = true;
        try {
          const hyde = await chatComplete({
            db: handle,
            taskClass: "retrieval_decisions",
            promptVersion: HYDE_PROMPT_VERSION,
            system: buildHydeSystem(),
            prompt: buildHydePrompt(opts.content, filters.mentor),
            messageId: opts.messageId ?? null,
            stage: "hyde",
            temperature: 0.3,
            providers: opts.providers,
          });
          researchTokensIn += hyde.usage.inputTokens;
          researchTokensOut += hyde.usage.outputTokens;
          const hydeVector = await embedTexts(handle, [hyde.text.slice(0, 500)]);
          const hydeQueries = [
            ...queries,
            { text: hyde.text.slice(0, 500), vector: hydeVector.vectors[0] ?? null },
          ];
          result = search(handle, { queries: hydeQueries, filters });
          searches += 1;
        } catch {
          hydeApplied = false; // best effort; proceed with hop-1 results
        }
      }
    }
    retrievalMs += Date.now() - searchStartedAt;

    // Boundary hard filter (docs/08): applied to the search output before
    // the judge sees it; violating candidates never enter the loop.
    const boundaryPass = applyBoundaryFilters(
      result.candidates,
      boundaries,
      (candidate) => candidate.text,
    );
    boundaryFilteredTotal += boundaryPass.droppedIndexes.length;
    candidates = boundaryPass.kept;

    // JUDGE
    let verdict: JudgeOutput;
    const judgeStartedAt = Date.now();
    try {
      const judged = await judge(handle, {
        facets,
        candidates: candidates.slice(0, JUDGE_CANDIDATE_CAP),
        messageId: opts.messageId ?? null,
        providers: opts.providers,
      });
      verdict = {
        sufficient: judged.sufficient,
        gaps: judged.gaps,
        page_reads: judged.page_reads,
        reason: judged.reason,
      };
      researchTokensIn += judged.usageIn;
      researchTokensOut += judged.usageOut;
    } catch {
      verdict = {
        sufficient: candidates.length > 0,
        gaps: candidates.length > 0 ? [] : ["judge unavailable; falling back to candidate count"],
        page_reads: [],
        reason: "judge call failed; deterministic fallback",
      };
    } finally {
      judgeMs += Date.now() - judgeStartedAt;
    }
    verdicts.push(verdict);
    lastVerdict = verdict;

    // Budget: research tokens (docs/04 <=6000)
    if (researchTokensIn + researchTokensOut > budgets.maxResearchTokens) {
      loopBrokenBy = "budget_tokens";
      break;
    }
    if (verdict.sufficient) {
      loopBrokenBy = "sufficient";
      verdictSufficient = true;
      break;
    }

    // PAGE FETCH (the read decision; only judge-named locators, max budget)
    for (const read of verdict.page_reads) {
      if (pageFetches >= budgets.maxPageFetches) break;
      const page = getPage(handle, read.source_id, read.page);
      if (!page) continue;
      pageFetches += 1;
      pages.push({ sourceId: read.source_id, page: read.page, text: page.text });
      recordAgentRun(handle, {
        messageId: opts.messageId ?? null,
        stage: "read_page",
        model: "none",
        promptVersion: "tool@read-page:v1",
        trace: {
          sourceId: read.source_id,
          page: read.page,
          chars: page.text.length,
          fetch: pageFetches,
        },
      });
      opts.onStage?.({ stage: "reading_page", label: `reading page ${read.page}` });
    }

    // LOOP DETECTION: identical candidate set as the previous hop -> stop.
    const key = candidateKey(candidates);
    if (previousKey !== null && key === previousKey) {
      loopBrokenBy = "same_candidates";
      break;
    }
    previousKey = key;

    // Hops exhausted?
    if (hop === budgets.maxHops) {
      loopBrokenBy = "budget_hops";
      break;
    }

    // Refine from gaps and re-embed only the new queries.
    subqueries = refineSubqueries(subqueries, verdict.gaps);
    try {
      const refined = await embedTexts(handle, subqueries);
      queryVectors = refined.vectors;
      researchTokensIn += refined.usageIn;
      researchTokensOut += refined.usageOut;
    } catch {
      queryVectors = subqueries.map(() => null);
    }
  }

  const finalMode: ResearchOutcome["finalMode"] =
    candidates.length === 0 ? "outside" : verdictSufficient ? "grounded" : "partial";

  const runId = recordAgentRun(handle, {
    messageId: opts.messageId ?? null,
    stage: "research_loop",
    model: "none",
    promptVersion: "loop@research:v1",
    trace: {
      hops,
      searches,
      pageFetches,
      candidates: candidates.length,
      boundaryFiltered: boundaryFilteredTotal,
      hydeApplied,
      cacheHit,
      loopBrokenBy,
      subqueries,
      filters,
      researchTokensIn,
      researchTokensOut,
      finalMode,
      rewriteMs,
      retrievalMs,
      judgeMs,
      verdicts: verdicts.map((verdict) => ({
        sufficient: verdict.sufficient,
        gaps: verdict.gaps,
        reason: verdict.reason,
      })),
    },
  });

  return {
    facets,
    subqueries,
    filters,
    candidates,
    pages,
    verdict: lastVerdict,
    verdicts,
    sufficient: verdictSufficient,
    hops,
    searches,
    pageFetches,
    cacheHit,
    researchTokensIn,
    researchTokensOut,
    hydeApplied,
    loopBrokenBy,
    finalMode,
    runId,
  };
}
