import { describe, expect, test } from "bun:test";
import { makeTestDb } from "../test-support";
import { pages } from "../db/schema";
import { insertMemoryFact } from "../db/repositories/memory-facts";
import {
  runResearch,
  LOOP_BUDGETS,
  refineSubqueries,
  fallbackRewrite,
  type LoopDeps,
} from "./loop";
import type { HybridSearchResult, ResearchCandidate } from "../search";

function fakeCandidate(passageId: string): ResearchCandidate {
  return {
    passageId,
    sourceId: "s_1",
    mentorId: "m_1",
    mentorName: "Sun Tzu",
    sourceTitle: "Test",
    kind: "markdown",
    nodePath: "p[1]",
    pageFrom: 1,
    lineFrom: 1,
    pageTo: 1,
    lineTo: 3,
    text: "passage text",
    knuIds: [],
    facts: [],
    score: 1,
    channels: ["fts_passage"],
  };
}

function fakeSearch(ids: string[], counter?: { value: number }): LoopDeps["search"] {
  return () => {
    if (counter) counter.value += 1;
    return {
      candidates: ids.map(fakeCandidate),
      channelCounts: { fts_passage: ids.length, fts_knu: 0, vec_passage: 0, vec_knu: 0 },
      perMentorCounts: { "Sun Tzu": ids.length },
    } satisfies HybridSearchResult;
  };
}

function failingRewrite(): LoopDeps["rewrite"] {
  return async () => {
    throw new Error("rewrite model unavailable");
  };
}

describe("retrieval agent loop (docs/04)", () => {
  test("loop detection: identical candidate sets break after the second hop", async () => {
    const db = makeTestDb("mentor-loop");
    const searches = { value: 0 };
    const outcome = await runResearch(db.handle, {
      content: "My plan was dismissed at work.",
      deps: {
        rewrite: async () => ({
          facets: {
            conflict_type: "conflict",
            emotional_state: null,
            stakeholders: null,
            user_goal: null,
          },
          subqueries: ["plan work", "dismissed meeting"],
          filters: { mentor: null, kind: null },
          cacheHit: false,
          usageIn: 10,
          usageOut: 5,
          runId: "ar_x",
        }),
        judge: async () => ({
          sufficient: false,
          gaps: [],
          page_reads: [],
          reason: "not enough",
          usageIn: 10,
          usageOut: 5,
          runId: "ar_y",
        }),
        search: fakeSearch(["p_1"], searches),
        embedTexts: async (_handle, texts) => ({
          vectors: texts.map(() => []),
          usageIn: 0,
          usageOut: 0,
        }),
      },
    });
    expect(outcome.hops).toBe(2); // hop 2 sees the same candidate set -> break
    expect(outcome.searches).toBe(2);
    expect(outcome.loopBrokenBy).toBe("same_candidates");
    expect(outcome.sufficient).toBe(false);
    expect(outcome.finalMode).toBe("partial");
    expect(searches.value).toBe(2);
    db.close();
  });

  test("token budget: research spend over the cap stops the loop after one hop", async () => {
    const db = makeTestDb("mentor-loop-budget");
    const outcome = await runResearch(db.handle, {
      content: "My plan was dismissed at work.",
      deps: {
        judge: async () => ({
          sufficient: false,
          gaps: [],
          page_reads: [],
          reason: "gaps",
          usageIn: LOOP_BUDGETS.maxResearchTokens,
          usageOut: 1,
          runId: "ar_y",
        }),
        search: fakeSearch(["p_1"]),
        embedTexts: async (_handle, texts) => ({
          vectors: texts.map(() => []),
          usageIn: 0,
          usageOut: 0,
        }),
      },
    });
    expect(outcome.hops).toBe(1);
    expect(outcome.loopBrokenBy).toBe("budget_tokens");
    expect(outcome.researchTokensIn + outcome.researchTokensOut).toBeGreaterThan(
      LOOP_BUDGETS.maxResearchTokens,
    );
    db.close();
  });

  test("sufficient verdict on hop 1 stops with grounded mode", async () => {
    const db = makeTestDb("mentor-loop-ok");
    const outcome = await runResearch(db.handle, {
      content: "How do I test my plan?",
      deps: {
        judge: async () => ({
          sufficient: true,
          gaps: [],
          page_reads: [],
          reason: "covered",
          usageIn: 10,
          usageOut: 5,
          runId: "ar_y",
        }),
        search: fakeSearch(["p_1", "p_2"]),
        embedTexts: async (_handle, texts) => ({
          vectors: texts.map(() => []),
          usageIn: 0,
          usageOut: 0,
        }),
      },
    });
    expect(outcome.hops).toBe(1);
    expect(outcome.loopBrokenBy).toBe("sufficient");
    expect(outcome.finalMode).toBe("grounded");
    expect(outcome.candidates.length).toBe(2);
    db.close();
  });

  test("page fetch: judge-named locators read pages, capped at the budget", async () => {
    const db = makeTestDb("mentor-loop-pages");
    const { mentors, sources } = await import("../db/schema");
    db.handle.db.insert(mentors).values({ id: "m_1", name: "Sun Tzu" }).run();
    db.handle.db
      .insert(sources)
      .values({ id: "s_1", mentorId: "m_1", kind: "markdown", status: "ready" })
      .run();
    db.handle.db
      .insert(pages)
      .values([
        { id: "pg_1", sourceId: "s_1", pageNo: 1, text: "page one text" },
        { id: "pg_2", sourceId: "s_1", pageNo: 2, text: "page two text" },
        { id: "pg_3", sourceId: "s_1", pageNo: 3, text: "page three text" },
      ])
      .run();

    // different candidate per hop so loop detection does not fire early
    let hop = 0;
    const outcome = await runResearch(db.handle, {
      content: "Read the page for me.",
      deps: {
        judge: async () => {
          hop += 1;
          return {
            sufficient: false,
            gaps: [],
            page_reads:
              hop === 1
                ? [
                    { source_id: "s_1", page: 1 },
                    { source_id: "s_1", page: 2 },
                    { source_id: "s_1", page: 3 }, // beyond the budget
                  ]
                : [{ source_id: "s_1", page: 3 }],
            reason: "need pages",
            usageIn: 10,
            usageOut: 5,
            runId: "ar_y",
          };
        },
        search: fakeSearch(hop === 0 ? ["p_1"] : ["p_2"]),
        embedTexts: async (_handle, texts) => ({
          vectors: texts.map(() => []),
          usageIn: 0,
          usageOut: 0,
        }),
      },
    });
    expect(outcome.pageFetches).toBe(LOOP_BUDGETS.maxPageFetches);
    expect(outcome.pages.map((page) => page.page)).toEqual([1, 2]);

    // each fetch is logged to agent_runs (docs/04)
    const rows = db.handle.sqlite
      .query("SELECT stage, trace_json FROM agent_runs WHERE stage = 'read_page'")
      .all() as unknown as { stage: string; trace_json: string }[];
    expect(rows.length).toBe(2);
    expect(JSON.parse(rows[0].trace_json)).toMatchObject({ sourceId: "s_1", page: 1 });
    db.close();
  });

  test("gaps refine the subqueries deterministically", async () => {
    const refined = refineSubqueries(
      ["plan work test"],
      ["the corpus lacks timing and patience advice", "!!"],
    );
    expect(refined.length).toBeGreaterThan(1);
    expect(refined.some((query) => query.includes("timing"))).toBe(true);
    expect(refined.some((query) => query.includes("patience"))).toBe(true);
    // duplicates collapse, cap at 5
    const capped = refineSubqueries(["a", "b", "c", "d", "e"], ["more words here"]);
    expect(capped.length).toBeLessThanOrEqual(5);
  });

  test("rewrite failure falls back to deterministic subqueries and still researches", async () => {
    const db = makeTestDb("mentor-loop-fallback");
    const searches = { value: 0 };
    const outcome = await runResearch(db.handle, {
      content: "patience and timing for my plan",
      deps: {
        rewrite: failingRewrite(),
        judge: async () => ({
          sufficient: true,
          gaps: [],
          page_reads: [],
          reason: "ok",
          usageIn: 5,
          usageOut: 5,
          runId: "ar_z",
        }),
        search: fakeSearch(["p_1"], searches),
        embedTexts: async (_handle, texts) => ({
          vectors: texts.map(() => []),
          usageIn: 0,
          usageOut: 0,
        }),
      },
    });
    expect(outcome.cacheHit).toBe(false);
    expect(outcome.subqueries.length).toBeGreaterThan(0);
    expect(outcome.subqueries.join(" ").toLowerCase()).toContain("patience");
    expect(outcome.finalMode).toBe("grounded");
    expect(searches.value).toBe(1);
    db.close();
  });

  test("empty corpus yields outside mode", async () => {
    const db = makeTestDb("mentor-loop-thin");
    const outcome = await runResearch(db.handle, {
      content: "quantum futures tax law",
      deps: {
        judge: async () => ({
          sufficient: false,
          gaps: ["nothing"],
          page_reads: [],
          reason: "empty",
          usageIn: 5,
          usageOut: 5,
          runId: "ar_y",
        }),
        search: fakeSearch([]),
        embedTexts: async (_handle, texts) => ({
          vectors: texts.map(() => []),
          usageIn: 0,
          usageOut: 0,
        }),
      },
    });
    expect(outcome.candidates).toHaveLength(0);
    expect(outcome.finalMode).toBe("outside");
    db.close();
  });

  test("fallbackRewrite produces 2+ searchable subqueries", () => {
    const fallback = fallbackRewrite("My plan was dismissed at work by the team");
    expect(fallback.subqueries.length).toBeGreaterThanOrEqual(2);
    expect(fallback.facets.conflict_type).toBeNull();
  });

  test("loop writes a research_loop trace row with budgets spent", async () => {
    const db = makeTestDb("mentor-loop-trace");
    const outcome = await runResearch(db.handle, {
      content: "How do I test my plan?",
      deps: {
        judge: async () => ({
          sufficient: true,
          gaps: [],
          page_reads: [],
          reason: "covered",
          usageIn: 10,
          usageOut: 5,
          runId: "ar_y",
        }),
        search: fakeSearch(["p_1"]),
        embedTexts: async (_handle, texts) => ({
          vectors: texts.map(() => []),
          usageIn: 0,
          usageOut: 0,
        }),
      },
    });
    const trace = db.handle.sqlite
      .query("SELECT trace_json FROM agent_runs WHERE stage = 'research_loop' AND id = ?")
      .get(outcome.runId) as unknown as { trace_json: string } | null;
    expect(trace).not.toBeNull();
    const parsed = JSON.parse(trace!.trace_json) as Record<string, unknown>;
    expect(parsed.hops).toBe(1);
    expect(parsed.finalMode).toBe("grounded");
    db.close();
  });

  test("boundary filter: violating candidates never reach the judge (docs/05, docs/08)", async () => {
    const db = makeTestDb("mentor-loop-boundary");
    const boundary = insertMemoryFact(db.handle, {
      type: "boundary",
      subject: "user",
      predicate: "boundary",
      content: "Never give me advice about health or medicine.",
      confidence: 0.9,
    });
    const violating: ResearchCandidate = {
      ...fakeCandidate("p_violating"),
      text: "Herbal medicine and health regimes for winter.",
    };
    const clean: ResearchCandidate = {
      ...fakeCandidate("p_clean"),
      text: "Stoic journaling practice each evening.",
    };
    const judgedCandidates: string[] = [];
    const deps: LoopDeps = {
      rewrite: async () => ({
        facets: { conflict_type: null, emotional_state: null, stakeholders: null, user_goal: null },
        subqueries: ["health advice"],
        filters: { mentor: null, kind: null },
        cacheHit: false,
        usageIn: 0,
        usageOut: 0,
        runId: null,
      }),
      judge: async (_handle, opts) => {
        judgedCandidates.push(...opts.candidates.map((candidate) => candidate.passageId));
        return {
          sufficient: true,
          gaps: [],
          page_reads: [],
          reason: "clean candidate suffices",
          usageIn: 0,
          usageOut: 0,
          runId: "ar_b",
        };
      },
      search: () => {
        const response: HybridSearchResult = {
          candidates: [violating, clean],
          channelCounts: { fts_passage: 2, fts_knu: 0, vec_passage: 0, vec_knu: 0 },
          perMentorCounts: { "Sun Tzu": 2 },
        };
        return response;
      },
      embedTexts: async (_handle, texts) => ({
        vectors: texts.map(() => []),
        usageIn: 0,
        usageOut: 0,
      }),
    };

    const outcome = await runResearch(db.handle, {
      content: "anything about health",
      boundaries: [boundary],
      deps,
    });

    // the judge only ever saw the clean candidate, and the outcome's
    // evidence list excludes the boundary-violating passage
    expect(judgedCandidates).toEqual(["p_clean"]);
    expect(outcome.candidates.map((candidate) => candidate.passageId)).toEqual(["p_clean"]);
    db.close();
  });
});
