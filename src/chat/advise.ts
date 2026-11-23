import type { DbHandle } from "../db/client";
import { config } from "../config";
import { recordAgentRun } from "../db/repositories/agent-runs";
import { listMentorFrames } from "../db/repositories/mentor-frames";
import { insertQuotes } from "../db/repositories/quotes";
import { detectDistress, safetyResponse } from "../agent/safety";
import { runResearch, type LoopStageEvent, type ResearchOutcome } from "../agent/loop";
import {
  composeProse,
  emptyUsage,
  enforceAnswer,
  runSynthesis,
  totalUsage,
  translateSituations,
  verifyAndBuildCards,
} from "../agent/synthesize";
import type { VerifiedQuote } from "../agent/quotes";
import type { ProviderMode } from "../providers";
import {
  applyBoundaryFilters,
  buildMemoryBlock,
  loadBoundaryFacts,
  runMemoryPipeline,
  type MemoryBlockResult,
} from "../memory";
import { insertMessage, updateMessageContent, type SessionMode } from "./store";

/** Advice, assess, and review. Discover has its own runner. */
type AdviceMode = Exclude<SessionMode, "discover">;
import type { MentorUIMessageChunk, StageData } from "./ui-message";

/**
 * Advisor orchestration (docs/01 src/chat): safety path first (code, not
 * prompt), research loop, per-mentor synthesis, exact quote verification,
 * persistence of messages + quotes, and the UI-message stream emission.
 */

/** Minimal writer surface (satisfied by the AI SDK UIMessageStreamWriter). */
export interface AdviseSink {
  write(chunk: MentorUIMessageChunk): void;
}

export interface AdviseResult {
  answerJson: Record<string, unknown>;
  prose: string;
  quotes: VerifiedQuote[];
  research: ResearchOutcome;
  safety: boolean;
  totalTokens: number;
}

const EMPTY_RESEARCH: ResearchOutcome = {
  facets: { conflict_type: null, emotional_state: null, stakeholders: null, user_goal: null },
  subqueries: [],
  filters: { mentor: null, kind: null },
  candidates: [],
  pages: [],
  verdict: null,
  verdicts: [],
  sufficient: false,
  hops: 0,
  searches: 0,
  pageFetches: 0,
  cacheHit: false,
  researchTokensIn: 0,
  researchTokensOut: 0,
  hydeApplied: false,
  loopBrokenBy: "exhausted",
  finalMode: "outside",
  runId: "",
};

function writeStage(sink: AdviseSink, stage: StageData): void {
  sink.write({ type: "data-stage", data: stage });
}

function onLoopStage(sink: AdviseSink): (event: LoopStageEvent) => void {
  return (event) => writeStage(sink, { stage: event.stage, label: event.label });
}

export async function advise(
  handle: DbHandle,
  opts: {
    sessionId: string;
    content: string;
    mode: AdviceMode;
    messageId?: string | null;
    /** id of the persisted user message (memory provenance, docs/05) */
    userMessageId?: string | null;
    providers?: ProviderMode;
    sink: AdviseSink;
  },
): Promise<AdviseResult> {
  const assistantId = opts.messageId ?? null;

  // When the route pre-generates the assistant message id (so the UI stream
  // can name the message from the start), the row must exist before any
  // agent_runs row references it (FK messages.id). Create pending, fill later.
  if (assistantId !== null) {
    insertMessage(handle, {
      id: assistantId,
      sessionId: opts.sessionId,
      role: "assistant",
      content: "",
    });
  }

  // ---- Safety path (docs/04 hard rule 1): code check BEFORE any model. ----
  if (detectDistress(opts.content)) {
    writeStage(opts.sink, { stage: "safety", label: "pausing for safety" });
    const safety = safetyResponse();
    const textId = "safety-text";
    opts.sink.write({ type: "text-start", id: textId });
    opts.sink.write({ type: "text-delta", id: textId, delta: safety.text });
    opts.sink.write({ type: "text-end", id: textId });
    const answerJson = {
      protocol_state: safety.protocolState,
      emotional_read: "",
      situation_map: {},
      perspectives: [],
      disagreements: [],
      options: [],
      socratic_question: "",
      memory_writes: [],
      // the safety path runs no models; honesty means saying so (docs/09)
      meta: { mode: "outside", confidence: 1, provider: "none", degraded: false },
      safety: true,
    };
    if (assistantId === null) {
      insertMessage(handle, {
        sessionId: opts.sessionId,
        role: "assistant",
        content: safety.text,
        answerJson: JSON.stringify(answerJson),
      });
    } else {
      updateMessageContent(handle, assistantId, safety.text, JSON.stringify(answerJson));
    }
    recordAgentRun(handle, {
      messageId: assistantId,
      stage: "safety_path",
      model: "none",
      promptVersion: "safety@hard-coded:v1",
      trace: { triggered: true, modelCalls: 0 },
    });
    return {
      answerJson,
      prose: safety.text,
      quotes: [],
      research: EMPTY_RESEARCH,
      safety: true,
      totalTokens: 0,
    };
  }

  // ---- Memory injection block (docs/05, hard 600-token budget). --------
  // Built after the safety gate (the safety path runs no models at all);
  // degrades honestly to an empty block on failure; never blocks advice.
  const pipelineStartedAt = Date.now();
  let memory: MemoryBlockResult;
  try {
    memory = await buildMemoryBlock(handle, {
      query: opts.content,
      providers: opts.providers,
    });
  } catch (error) {
    console.error(
      "[memory] injection block failed:",
      error instanceof Error ? error.message : String(error),
    );
    memory = {
      block: "",
      core: "",
      boundaries: [],
      includedIds: [],
      excluded: [],
      themeLine: null,
      approxTokens: 0,
      relevance: [],
    };
  }
  const memoryInjectMs = Date.now() - pipelineStartedAt;

  // ---- Boundary hard filters (docs/05, docs/08): code, not prompt text.
  // Applied before retrieval (inside runResearch) and again right before
  // synthesis; loaded from the truth tables so they hold even when the
  // injection block build degraded.
  const boundaryFacts = loadBoundaryFacts(handle);

  // ---- Research loop (rewrite -> retrieve -> judge -> page fetch). ----
  const researchStartedAt = Date.now();
  const research = await runResearch(handle, {
    content: opts.content,
    messageId: assistantId,
    memoryCore: memory.core,
    boundaries: boundaryFacts,
    providers: opts.providers,
    onStage: onLoopStage(opts.sink),
  });
  const researchMs = Date.now() - researchStartedAt;

  // Second boundary application (docs/08) before synthesis: everything the
  // synthesis prompt consumes is filtered a second time - the candidate
  // list synthesis + quote verification see, AND the fetched pages that
  // feed the PAGE CONTEXT block (restricted content on a judged page must
  // not steer advice either). An emptied corpus degrades the mode honestly
  // instead of prompting the model with boundary-violating passages; pages
  // are "supporting context, never citable", so dropping them does not
  // change the candidate-driven mode.
  const boundaryRecheck = applyBoundaryFilters(
    research.candidates,
    boundaryFacts,
    (candidate) => candidate.text,
  );
  const pageRecheck = applyBoundaryFilters(research.pages, boundaryFacts, (page) => page.text);
  const filteredResearch: ResearchOutcome =
    boundaryRecheck.droppedIndexes.length === 0 && pageRecheck.droppedIndexes.length === 0
      ? research
      : {
          ...research,
          candidates: boundaryRecheck.kept,
          pages: pageRecheck.kept,
          finalMode:
            boundaryRecheck.kept.length === 0 && research.candidates.length > 0
              ? "outside"
              : research.finalMode,
        };
  if (boundaryRecheck.droppedIndexes.length > 0 || pageRecheck.droppedIndexes.length > 0) {
    recordAgentRun(handle, {
      messageId: assistantId,
      stage: "boundary_filter",
      model: "none",
      promptVersion: "memory@boundary-filter:v1",
      trace: {
        phase: "pre_synthesis",
        dropped: boundaryRecheck.droppedIndexes.length,
        droppedPages: pageRecheck.droppedIndexes.length,
        kept: boundaryRecheck.kept.length,
        keptPages: pageRecheck.kept.length,
        boundaries: boundaryFacts.map((fact) => fact.id),
      },
    });
  }

  // ---- Synthesis (per-mentor frames, streaming call, buffered). ----
  const usage = emptyUsage();
  const frames = listMentorFrames(handle, filteredResearch.filters);
  const translateStartedAt = Date.now();
  const translations = await translateSituations(handle, {
    situation: opts.content,
    mentors: frames,
    messageId: assistantId,
    providers: opts.providers,
    usage,
  });
  const translateMs = Date.now() - translateStartedAt;

  const synthesisStartedAt = Date.now();
  const run = await runSynthesis(handle, {
    mode: opts.mode,
    situation: opts.content,
    research: filteredResearch,
    memoryBlock: memory.block,
    translations,
    messageId: assistantId,
    providers: opts.providers,
    usage,
    onStage: (stage, label) => writeStage(opts.sink, { stage: stage as StageData["stage"], label }),
  });
  const synthesisMs = Date.now() - synthesisStartedAt;

  // ---- Quote verification (trust boundary; one strict retry inside). ----
  const verifyStartedAt = Date.now();
  const cards = await verifyAndBuildCards(handle, {
    answer: run.answer,
    research: filteredResearch,
    messageId: assistantId,
    providers: opts.providers,
    usage,
  });
  const verifyMs = Date.now() - verifyStartedAt;

  // ---- Code-owned enforcement (assess strips options; mode is ours). ----
  const totalTokens = totalUsage(usage) + research.researchTokensIn + research.researchTokensOut;
  const answer = enforceAnswer(cards.answer, {
    sessionMode: opts.mode,
    finalMode: run.forcedOutside ? "outside" : filteredResearch.finalMode,
    candidateCount: run.forcedOutside ? 0 : filteredResearch.candidates.length,
    sufficient: run.forcedOutside ? false : filteredResearch.sufficient,
    totalTokens,
    synthesisProvider: run.provider,
    synthesisDegraded: run.degraded,
  });

  const citationsByIndex = new Map<number, VerifiedQuote[]>();
  for (const quote of cards.verifiedQuotes) {
    const list = citationsByIndex.get(quote.perspective) ?? [];
    list.push(quote);
    citationsByIndex.set(quote.perspective, list);
  }

  const segments = composeProse({
    mode: opts.mode,
    answer,
    perspectives: cards.perspectives,
    citationsByIndex,
  });

  // ---- Stream prose; citation parts follow the text that cites them. ----
  for (const segment of segments) {
    const textId = `t_${Math.random().toString(36).slice(2, 10)}`;
    opts.sink.write({ type: "text-start", id: textId });
    const chunkSize = 220;
    for (let i = 0; i < segment.text.length; i += chunkSize) {
      opts.sink.write({
        type: "text-delta",
        id: textId,
        delta: segment.text.slice(i, i + chunkSize),
      });
    }
    opts.sink.write({ type: "text-end", id: textId });
    for (const citation of segment.citations) {
      opts.sink.write({
        type: "data-citation",
        data: {
          passageId: citation.passageId,
          mentor: citation.mentorName,
          quote: citation.text,
          sourceTitle: citation.sourceTitle,
          kind: citation.kind,
          locators: citation.locators,
        },
      });
    }
  }

  // ---- Persist assistant message + verified quotes (docs/04). ----
  const answerJson: Record<string, unknown> = {
    ...answer,
    generated: {
      hops: research.hops,
      searches: research.searches,
      pageFetches: research.pageFetches,
      hydeApplied: research.hydeApplied,
      rewriteCacheHit: research.cacheHit,
      loopBrokenBy: research.loopBrokenBy,
      totalTokens,
    },
  };
  const content = segments.map((segment) => segment.text).join("\n\n");
  let assistantMessageId: string;
  if (assistantId !== null) {
    updateMessageContent(handle, assistantId, content, JSON.stringify(answerJson));
    assistantMessageId = assistantId;
  } else {
    assistantMessageId = insertMessage(handle, {
      sessionId: opts.sessionId,
      role: "assistant",
      content,
      answerJson: JSON.stringify(answerJson),
    });
  }
  insertQuotes(
    handle,
    cards.verifiedQuotes.map((quote) => ({
      messageId: assistantMessageId,
      passageId: quote.passageId,
      knuId: quote.knuId,
      quote: quote.text,
      verified: 1,
      locatorsJson: JSON.stringify(quote.locators),
    })),
  );

  // ---- Query-path perf span (docs/06 measurement discipline). One
  // agent_runs row per advise with per-stage wall time; `bun run
  // perf:report` aggregates these into the p50/p95 budget table.
  recordAgentRun(handle, {
    messageId: assistantMessageId,
    stage: "chat_pipeline",
    model: "none",
    promptVersion: "pipeline@perf:v1",
    trace: {
      mock: config.mockProviders,
      sessionMode: opts.mode,
      finalMode: filteredResearch.finalMode,
      hops: research.hops,
      searches: research.searches,
      pageFetches: research.pageFetches,
      quotesVerified: cards.verifiedQuotes.length,
      memoryInjectMs,
      researchMs,
      translateMs,
      synthesisMs,
      firstTokenMs: run.firstTokenMs,
      verifyMs,
      totalMs: Date.now() - pipelineStartedAt,
    },
  });

  // ---- Memory pipeline (docs/05): Extract -> Decide -> Ops after the
  // exchange. Memory is secondary to advice: a pipeline failure must not
  // fail the chat response, so it is swallowed after logging.
  try {
    await runMemoryPipeline(handle, {
      sessionId: opts.sessionId,
      sourceMessageId: opts.userMessageId ?? null,
      providers: opts.providers,
    });
  } catch (error) {
    console.error(
      "[memory] pipeline failed:",
      error instanceof Error ? error.message : String(error),
    );
  }

  writeStage(opts.sink, { stage: "done", label: "done", mode: answer.meta.mode });

  return {
    answerJson,
    prose: content,
    quotes: cards.verifiedQuotes,
    research: filteredResearch,
    safety: false,
    totalTokens,
  };
}
