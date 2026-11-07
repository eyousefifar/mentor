import { describe, expect, test } from "bun:test";
import { makeTestDb, type TestDb } from "../test-support";
import {
  composeProse,
  enforceAnswer,
  parseAnswerJson,
  verifyAndBuildCards,
  emptyUsage,
} from "./synthesize";
import type { ResearchOutcome } from "./loop";
import type { SynthesisAnswer } from "./schemas";

function research(candidates: ResearchOutcome["candidates"]): ResearchOutcome {
  return {
    facets: { conflict_type: null, emotional_state: null, stakeholders: null, user_goal: null },
    subqueries: ["q1", "q2"],
    filters: { mentor: null, kind: null },
    candidates,
    pages: [],
    verdict: { sufficient: true, gaps: [], page_reads: [], reason: "ok" },
    verdicts: [],
    sufficient: true,
    hops: 1,
    searches: 1,
    pageFetches: 0,
    cacheHit: false,
    researchTokensIn: 10,
    researchTokensOut: 10,
    hydeApplied: false,
    loopBrokenBy: "sufficient",
    finalMode: candidates.length > 0 ? "grounded" : "outside",
    runId: "ar_loop",
  };
}

function candidate(passageId: string, mentor: string, text: string): ResearchOutcome["candidates"][number] {
  return {
    passageId,
    sourceId: `s_${passageId}`,
    mentorId: `m_${mentor}`,
    mentorName: mentor,
    sourceTitle: "On Strategy",
    kind: "markdown",
    nodePath: "h1[1]/p[2]",
    pageFrom: 2,
    lineFrom: 4,
    pageTo: 2,
    lineTo: 9,
    text,
    knuIds: ["k_1"],
    facts: ["fact one"],
    score: 0.9,
    channels: ["fts_passage"],
  };
}

function answer(overrides: Partial<SynthesisAnswer> = {}): SynthesisAnswer {
  return {
    protocol_state: "options",
    emotional_read: "Steady, seeking a next step.",
    situation_map: { "Sun Tzu": "A contest of ground and timing." },
    perspectives: [
      {
        mentor: "Sun Tzu",
        stance: "Measure the ground before you move.",
        confidence: 0.7,
        quotes: [{ text: "Mark the true distances before you plan the march.", source_id: "s_p1", page: 2, line: 4 }],
        principles: [],
        caveats: [],
      },
    ],
    disagreements: [],
    options: [
      {
        label: "Test the plan small",
        basis: [{ mentor: "Sun Tzu", locator: "p.2 L4-9" }],
        tradeoffs: "Slower but grounded.",
      },
    ],
    socratic_question: "Which part will you test first?",
    memory_writes: [],
    meta: { mode: "grounded", confidence: 0.8 },
    ...overrides,
  };
}

describe("synthesis pipeline", () => {
  test("parseAnswerJson handles fenced JSON and prose-wrapped JSON", () => {
    const parsed = parseAnswerJson('```json\n{"a": 1}\n```') as { a: number };
    expect(parsed.a).toBe(1);
    const wrapped = parseAnswerJson('Here is my answer:\n{"b": [1,2]}\nDone.') as { b: number[] };
    expect(wrapped.b).toEqual([1, 2]);
    expect(() => parseAnswerJson("no json here")).toThrow();
  });

  test("enforceAnswer: assess strips options; mode is code-owned", () => {
    const stripped = enforceAnswer(answer(), {
      sessionMode: "assess",
      finalMode: "grounded",
      candidateCount: 3,
      sufficient: true,
      totalTokens: 100,
      synthesisProvider: "mock",
      synthesisDegraded: false,
    });
    expect(stripped.options).toEqual([]);
    expect(stripped.meta.mode).toBe("grounded");

    const outside = enforceAnswer(answer(), {
      sessionMode: "advice",
      finalMode: "partial",
      candidateCount: 2,
      sufficient: false,
      totalTokens: 100,
      synthesisProvider: "mock",
      synthesisDegraded: false,
    });
    expect(outside.meta.mode).toBe("partial");

    const modelOutside = enforceAnswer(
      answer({ meta: { mode: "outside", confidence: 0.3 } }),
      {
        sessionMode: "advice",
        finalMode: "partial",
        candidateCount: 2,
        sufficient: false,
        totalTokens: 100,
        synthesisProvider: "mock",
        synthesisDegraded: false,
      },
    );
    expect(modelOutside.meta.mode).toBe("outside");

    const noCandidates = enforceAnswer(
      answer({ meta: { mode: "grounded", confidence: 0.9 } }),
      {
        sessionMode: "advice",
        finalMode: "outside",
        candidateCount: 0,
        sufficient: false,
        totalTokens: 100,
        synthesisProvider: "mock",
        synthesisDegraded: false,
      },
    );
    expect(noCandidates.meta.mode).toBe("outside");

    const overrun = enforceAnswer(answer(), {
      sessionMode: "advice",
      finalMode: "grounded",
      candidateCount: 3,
      sufficient: true,
      totalTokens: 9500,
      synthesisProvider: "mock",
      synthesisDegraded: false,
    });
    expect(overrun.meta.mode).toBe("partial"); // honest degradation
  });

  test("enforceAnswer stamps provider honesty into meta; model values never survive", () => {
    const degraded = enforceAnswer(answer(), {
      sessionMode: "advice",
      finalMode: "grounded",
      candidateCount: 2,
      sufficient: true,
      totalTokens: 100,
      synthesisProvider: "llamacpp",
      synthesisDegraded: true,
    });
    expect(degraded.meta.provider).toBe("llamacpp");
    expect(degraded.meta.degraded).toBe(true);

    // a model emitting its own provider/degraded claims is overwritten by code
    const claimed = enforceAnswer(
      answer({
        meta: { mode: "grounded", confidence: 0.9, provider: "zai", degraded: false },
      }),
      {
        sessionMode: "advice",
        finalMode: "grounded",
        candidateCount: 2,
        sufficient: true,
        totalTokens: 100,
        synthesisProvider: "mock",
        synthesisDegraded: false,
      },
    );
    expect(claimed.meta.provider).toBe("mock");
    expect(claimed.meta.degraded).toBe(false);
  });

  test("verifyAndBuildCards drops the fake quote, keeps exact ones with row locators", async () => {
    const db: TestDb = makeTestDb("mentor-synth");
    const passageText =
      "Mark the true distances before you plan the march. A route that looks short on the map is often long in the mud.";
    const cards = await verifyAndBuildCards(db.handle, {
      answer: answer({
        perspectives: [
          {
            mentor: "Sun Tzu",
            stance: "Measure the ground.",
            confidence: 0.7,
            quotes: [
              { text: passageText.slice(0, 30), source_id: "s_p1", page: 2, line: 4 },
              { text: "The wings of strategy unfold only at dawn.", source_id: null, page: null, line: null },
            ],
            principles: [],
            caveats: [],
          },
        ],
      }),
      research: research([candidate("p_1", "Sun Tzu", passageText)]),
      usage: emptyUsage(),
    });

    expect(cards.verifiedQuotes).toHaveLength(1);
    expect(cards.verifiedQuotes[0].text).toBe(passageText.slice(0, 30));
    expect(cards.verifiedQuotes[0].passageId).toBe("p_1");
    expect(cards.verifiedQuotes[0].locators).toEqual([{ page: 2, lineFrom: 4, lineTo: 9 }]);
    // the answer JSON carries only verified quotes (UI renders verified=1)
    expect(cards.answer.perspectives[0].quotes).toHaveLength(1);
    expect(cards.perspectives[0].unverifiedQuotes).toEqual([
      "The wings of strategy unfold only at dawn.",
    ]);
    db.close();
  });

  test("composeProse: outside leads with the honest line; assess has no options", () => {
    const db: TestDb = makeTestDb("mentor-prose");
    void db;

    const outsideSegments = composeProse({
      mode: "advice",
      answer: answer({ meta: { mode: "outside", confidence: 0.2 } }),
      perspectives: [],
      citationsByIndex: new Map(),
    });
    expect(outsideSegments[0].text).toContain("does not cover this situation");

    const assessSegments = composeProse({
      mode: "assess",
      answer: enforceAnswer(answer(), {
        sessionMode: "assess",
        finalMode: "grounded",
        candidateCount: 1,
        sufficient: true,
        totalTokens: 10,
        synthesisProvider: "mock",
        synthesisDegraded: false,
      }),
      perspectives: [
        {
          mentor: "Sun Tzu",
          stance: "Measure the ground.",
          confidence: 0.7,
          quotes: [],
          unverifiedQuotes: ["some dropped text"],
          principles: [],
          caveats: [],
        },
      ],
      citationsByIndex: new Map(),
    });
    const assessText = assessSegments.map((segment) => segment.text).join("\n\n");
    expect(assessText).not.toContain("### Options");
    expect(assessText).toContain("paraphrase");
    expect(assessText.split("?").length - 1).toBeLessThanOrEqual(2);

    const adviceSegments = composeProse({
      mode: "advice",
      answer: answer({
        disagreements: ["Sun Tzu stresses terrain; the other voice stresses temper."],
      }),
      perspectives: [
        {
          mentor: "Sun Tzu",
          stance: "Measure the ground.",
          confidence: 0.7,
          quotes: [],
          unverifiedQuotes: [],
          principles: [],
          caveats: [],
        },
      ],
      citationsByIndex: new Map([
        [0, [{ text: "q", perspective: 0, passageId: "p", sourceId: "s", sourceTitle: null, mentorName: "Sun Tzu", kind: "markdown", knuId: null, locators: [{ page: 2, lineFrom: 4, lineTo: 9 }] }]],
      ]),
    });
    const adviceText = adviceSegments.map((segment) => segment.text).join("\n\n");
    expect(adviceText).toContain("### Options");
    expect(adviceText).toContain("Where your mentors disagree");
    const citationSegment = adviceSegments.find((segment) => segment.citations.length > 0);
    expect(citationSegment).toBeDefined();
  });
});
