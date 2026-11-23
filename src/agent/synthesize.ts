import { config } from "../config";
import type { DbHandle } from "../db/client";
import { chatStream, chatStructured, type ChatCallResult, type ProviderMode } from "../providers";
import {
  buildTranslatePrompt,
  buildTranslateSystem,
  TRANSLATE_PROMPT_VERSION,
  type MentorFrame,
} from "../prompts/translate";
import {
  buildQuoteRepairPrompt,
  buildQuoteRepairSystem,
  buildSynthesisPrompt,
  buildSynthesisSystem,
  formatCandidateBlock,
  QUOTE_REPAIR_PROMPT_VERSION,
  SYNTHESIZE_PROMPT_VERSION,
} from "../prompts/synthesize";
import { toBlockCandidates } from "./judge";
import type { ResearchOutcome } from "./loop";
import {
  quoteRepairSchema,
  synthesisAnswerSchema,
  translateOutputSchema,
  type SynthesisAnswer,
} from "./schemas";
import {
  normalizeQuoteText,
  reverifyRepaired,
  verifyQuoteCandidates,
  type QuotablePassage,
  type QuoteCandidate,
  type VerifiedQuote,
} from "./quotes";

/**
 * Synthesis (docs/04): one cloud-grade streaming call produces the answer
 * JSON; the code then (a) verifies every quote against stored passages,
 * (b) enforces mode/protocol rules (assess has no options; meta.mode is
 * code-owned), (c) composes the prose + citation segments for the UI stream.
 */

export const TOTAL_TOKEN_BUDGET = 9000;
export const MAX_TRANSLATE_CALLS = 3;

export interface SynthesisUsage {
  translateIn: number;
  translateOut: number;
  synthesisIn: number;
  synthesisOut: number;
  repairIn: number;
  repairOut: number;
}

export function emptyUsage(): SynthesisUsage {
  return {
    translateIn: 0,
    translateOut: 0,
    synthesisIn: 0,
    synthesisOut: 0,
    repairIn: 0,
    repairOut: 0,
  };
}

export function totalUsage(usage: SynthesisUsage): number {
  return (
    usage.translateIn +
    usage.translateOut +
    usage.synthesisIn +
    usage.synthesisOut +
    usage.repairIn +
    usage.repairOut
  );
}

export class SynthesisError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SynthesisError";
  }
}

/** Per-mentor situation translation (docs/07 prompt@translate:v1). */
export async function translateSituations(
  handle: DbHandle,
  opts: {
    situation: string;
    mentors: MentorFrame[];
    messageId?: string | null;
    providers?: ProviderMode;
    usage: SynthesisUsage;
  },
): Promise<Record<string, string>> {
  const translations: Record<string, string> = {};
  const targets = opts.mentors.slice(0, MAX_TRANSLATE_CALLS);
  for (const mentor of targets) {
    try {
      const result = await chatStructured<{ translation: string }>({
        db: handle,
        taskClass: "extraction",
        promptVersion: TRANSLATE_PROMPT_VERSION,
        system: buildTranslateSystem(),
        prompt: buildTranslatePrompt(opts.situation, mentor),
        messageId: opts.messageId ?? null,
        stage: "translate",
        temperature: 0.3,
        providers: opts.providers,
        schema: translateOutputSchema,
      });
      translations[mentor.name] = result.object.translation;
      opts.usage.translateIn += result.usage.inputTokens;
      opts.usage.translateOut += result.usage.outputTokens;
    } catch {
      // translation is a garnish, not a gate: skip the mentor on failure
    }
  }
  return translations;
}

/** Strip code fences and prose around a JSON object, then parse. */
export function parseAnswerJson(raw: string): unknown {
  let text = raw.trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) text = fence[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new SynthesisError("synthesis output contained no JSON object");
  }
  try {
    return JSON.parse(text.slice(start, end + 1)) as unknown;
  } catch (error) {
    throw new SynthesisError(
      `synthesis JSON parse failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export interface SynthesisRun {
  answer: SynthesisAnswer;
  rawText: string;
  usage: SynthesisUsage;
  runId: string | null;
  /** ms from stream start to the first chunk (docs/06 perf table) */
  firstTokenMs: number | null;
  /** provider that produced the final answer object (docs/09 Phase 8 honesty) */
  provider: ChatCallResult["provider"];
  /** true when a non-primary provider in the synthesis chain served it */
  degraded: boolean;
  /** true when both the stream and the one retry failed to produce a schema-valid answer */
  forcedOutside: boolean;
}

/**
 * Stream the synthesis call, parse + validate the answer, and retry ONCE
 * strictly via a non-streaming structured call when validation fails.
 */
export async function runSynthesis(
  handle: DbHandle,
  opts: {
    mode: "advice" | "assess" | "review";
    situation: string;
    research: ResearchOutcome;
    memoryBlock: string;
    translations: Record<string, string>;
    messageId?: string | null;
    providers?: ProviderMode;
    usage: SynthesisUsage;
    onStage?: (stage: string, label: string) => void;
  },
): Promise<SynthesisRun> {
  const prompt = buildSynthesisPrompt({
    mode: opts.mode,
    situation: opts.situation,
    researchBlock: formatCandidateBlock(toBlockCandidates(opts.research.candidates)),
    memoryBlock: opts.memoryBlock,
    translations: opts.translations,
    researchModeHint: opts.research.finalMode,
  });
  const pageContext =
    opts.research.pages.length > 0
      ? `\nPAGE CONTEXT (read pages; supporting context, never citable):\n${opts.research.pages
          .map((page) => `- source ${page.sourceId} page ${page.page}: ${page.text.slice(0, 400)}`)
          .join("\n")}`
      : "";

  opts.onStage?.("synthesizing", "synthesizing the answer");
  const stream = await chatStream({
    db: handle,
    taskClass: "synthesis",
    promptVersion: SYNTHESIZE_PROMPT_VERSION,
    system: buildSynthesisSystem(),
    prompt: prompt + pageContext,
    messageId: opts.messageId ?? null,
    stage: "synthesizing",
    temperature: 0.4,
    providers: opts.providers,
  });

  let rawText = "";
  let firstTokenMs: number | null = null;
  const streamStartedAt = Date.now();
  try {
    for await (const chunk of stream.textStream) {
      if (firstTokenMs === null) firstTokenMs = Date.now() - streamStartedAt;
      rawText += chunk;
    }
  } catch (error) {
    // committed mid-stream failure: drain the finished promise (it logs the
    // failed agent_runs row and would otherwise reject unobserved), count
    // whatever usage already landed, and fail the caller honestly.
    const drained = await stream.finished.catch(() => null);
    if (drained) {
      opts.usage.synthesisIn += drained.usage.inputTokens;
      opts.usage.synthesisOut += drained.usage.outputTokens;
    }
    throw error;
  }
  const streamResult: ChatCallResult = await stream.finished;
  opts.usage.synthesisIn += streamResult.usage.inputTokens;
  opts.usage.synthesisOut += streamResult.usage.outputTokens;
  let answerProvider: ChatCallResult["provider"] = streamResult.provider;
  let answerDegraded = streamResult.degraded;

  let parsed: unknown;
  try {
    parsed = parseAnswerJson(rawText);
  } catch {
    parsed = undefined;
  }
  const parseResult =
    parsed === undefined
      ? { success: false as const, data: undefined }
      : synthesisAnswerSchema.safeParse(parsed);
  if (parseResult.success) {
    return {
      answer: parseResult.data,
      rawText,
      usage: opts.usage,
      runId: streamResult.runId,
      firstTokenMs,
      provider: answerProvider,
      degraded: answerDegraded,
      forcedOutside: false,
    };
  }

  // One strict retry. A second failure becomes an honest outside answer
  // with no quotes, instead of killing the turn on unparsable JSON.
  try {
  const retry = await chatStructured<SynthesisAnswer>({
    db: handle,
    taskClass: "synthesis",
    promptVersion: SYNTHESIZE_PROMPT_VERSION,
    system: buildSynthesisSystem(),
    prompt: `${prompt}${pageContext}\n\nYour previous reply was not valid JSON per the schema. Return ONLY the JSON object.`,
    messageId: opts.messageId ?? null,
    stage: "synthesizing_retry",
    temperature: 0.2,
    providers: opts.providers,
    schema: synthesisAnswerSchema,
  });
  opts.usage.repairIn += retry.usage.inputTokens;
  opts.usage.repairOut += retry.usage.outputTokens;
  answerProvider = retry.provider;
  answerDegraded = retry.degraded;
  return {
    answer: retry.object,
    rawText: retry.text,
    usage: opts.usage,
    runId: retry.runId,
    firstTokenMs: null,
    provider: answerProvider,
    degraded: answerDegraded,
    forcedOutside: false,
  };
  } catch {
    return {
      answer: outsideAnswer(),
      rawText,
      usage: opts.usage,
      runId: streamResult.runId,
      firstTokenMs,
      provider: answerProvider,
      degraded: true,
      forcedOutside: true,
    };
  }
}

/** No perspectives and no quotes. enforceAnswer must keep mode `outside`. */
function outsideAnswer(): SynthesisAnswer {
  return {
    protocol_state: "assess",
    emotional_read: "The model reply could not be read as a sourced answer.",
    situation_map: {},
    perspectives: [],
    disagreements: [],
    options: [],
    socratic_question: "What part of this situation do you most want to think through?",
    memory_writes: [],
    meta: { mode: "outside", confidence: 0 },
  };
}

/**
 * Code-owned enforcement (docs/04 hard rules): assess strips options;
 * meta.mode is computed from the loop, not trusted from the model.
 */
export function enforceAnswer(
  answer: SynthesisAnswer,
  params: {
    sessionMode: "advice" | "assess" | "review";
    finalMode: ResearchOutcome["finalMode"];
    candidateCount: number;
    sufficient: boolean;
    totalTokens: number;
    /** provider that served synthesis; stamped into meta (docs/09 Phase 8) */
    synthesisProvider: ChatCallResult["provider"];
    /** true when synthesis fell back off the primary chain head */
    synthesisDegraded: boolean;
  },
): SynthesisAnswer {
  const enforced: SynthesisAnswer = { ...answer };

  if (params.sessionMode === "assess") {
    enforced.options = [];
  }

  let mode: SynthesisAnswer["meta"]["mode"] = params.finalMode;
  if (params.finalMode === "partial" && answer.meta.mode === "outside" && !params.sufficient) {
    // The model may declare "outside" when partial research does not cover
    // the question; that is the more honest label.
    mode = "outside";
  }
  if (params.totalTokens > TOTAL_TOKEN_BUDGET && params.finalMode === "grounded") {
    mode = "partial"; // overrun degrades honestly (ANCHOR invariant 5)
  }
  if (params.candidateCount === 0) {
    mode = "outside";
  }
  // Provider honesty is code-owned: overwrite whatever the model emitted.
  enforced.meta = {
    ...answer.meta,
    mode,
    provider: params.synthesisProvider,
    degraded: params.synthesisDegraded,
  };
  return enforced;
}

/** Strict quote repair: ONE retry asking for shorter exact spans. */
export async function repairNearMisses(
  handle: DbHandle,
  opts: {
    nearMisses: { candidate: QuoteCandidate; bestPassageId: string }[];
    passages: QuotablePassage[];
    messageId?: string | null;
    providers?: ProviderMode;
    usage: SynthesisUsage;
  },
): Promise<{ perspective: number; text: string }[]> {
  if (opts.nearMisses.length === 0) return [];
  const blocks = opts.nearMisses.slice(0, 4).map((miss) => {
    const passage = opts.passages.find((p) => p.passageId === miss.bestPassageId);
    return {
      perspective: miss.candidate.perspective,
      quote: miss.candidate.text,
      passageText: passage?.text ?? "",
    };
  });
  try {
    const result = await chatStructured<{ quotes: { perspective: number; text: string }[] }>({
      db: handle,
      taskClass: "synthesis",
      promptVersion: QUOTE_REPAIR_PROMPT_VERSION,
      system: buildQuoteRepairSystem(),
      prompt: buildQuoteRepairPrompt({ nearMisses: blocks }),
      messageId: opts.messageId ?? null,
      stage: "quote_repair",
      temperature: 0,
      providers: opts.providers,
      schema: quoteRepairSchema,
    });
    opts.usage.repairIn += result.usage.inputTokens;
    opts.usage.repairOut += result.usage.outputTokens;
    return result.object.quotes;
  } catch {
    return [];
  }
}

export interface PerspectiveCard {
  mentor: string;
  stance: string;
  confidence: number;
  /** verified quotes only (chips render verified=1, docs/04) */
  quotes: VerifiedQuote[];
  /** dropped model quotes; the card renders as paraphrase-unverified */
  unverifiedQuotes: string[];
  principles: string[];
  caveats: string[];
}

export interface SynthesizedAnswer {
  answer: SynthesisAnswer;
  perspectives: PerspectiveCard[];
  verifiedQuotes: VerifiedQuote[];
  usage: SynthesisUsage;
}

/**
 * Verify the answer's quotes against the candidate passages (the only
 * citable pool), run the single strict retry for near-misses, and build the
 * perspective cards. The answer object is rewritten so perspectives[].quotes
 * contains ONLY verified quotes with passage-row locators.
 */
export async function verifyAndBuildCards(
  handle: DbHandle,
  opts: {
    answer: SynthesisAnswer;
    research: ResearchOutcome;
    messageId?: string | null;
    providers?: ProviderMode;
    usage: SynthesisUsage;
  },
): Promise<SynthesizedAnswer> {
  const passages: QuotablePassage[] = opts.research.candidates.map((candidate) => ({
    passageId: candidate.passageId,
    sourceId: candidate.sourceId,
    sourceTitle: candidate.sourceTitle,
    mentorName: candidate.mentorName,
    kind: candidate.kind,
    nodePath: candidate.nodePath,
    pageFrom: candidate.pageFrom,
    lineFrom: candidate.lineFrom,
    pageTo: candidate.pageTo,
    lineTo: candidate.lineTo,
    text: candidate.text,
  }));

  const candidates: QuoteCandidate[] = [];
  for (const [index, perspective] of opts.answer.perspectives.entries()) {
    for (const quote of perspective.quotes) {
      candidates.push({
        text: quote.text,
        sourceId: quote.source_id ?? null,
        page: quote.page ?? null,
        line: quote.line ?? null,
        perspective: index,
      });
    }
  }

  const verification = verifyQuoteCandidates(candidates, passages);

  if (verification.nearMisses.length > 0) {
    const repairs = await repairNearMisses(handle, {
      nearMisses: verification.nearMisses,
      passages,
      messageId: opts.messageId ?? null,
      providers: opts.providers,
      usage: opts.usage,
    });
    const alreadyVerified = new Set(
      verification.verified.map((quote) => normalizeQuoteText(quote.text)),
    );
    const repaired = reverifyRepaired(repairs, passages, alreadyVerified);
    verification.verified.push(...repaired.verified);
  }

  // The live model sometimes writes the citation only in prose and leaves
  // quotes[]. One repair call asks for an exact span. Mock mode stays
  // scripted: an empty quotes array is a deliberate fixture, not a miss.
  if (
    verification.verified.length === 0 &&
    passages.length > 0 &&
    opts.answer.perspectives.length > 0 &&
    !config.mockProviders &&
    opts.providers !== "mock"
  ) {
    const repairs = await repairNearMisses(handle, {
      nearMisses: passages.slice(0, 4).map((passage, index) => ({
        candidate: {
          text:
            opts.answer.perspectives[Math.min(index, opts.answer.perspectives.length - 1)]?.stance ||
            "the claim",
          perspective: Math.min(index, opts.answer.perspectives.length - 1),
          sourceId: passage.sourceId,
        },
        bestPassageId: passage.passageId,
      })),
      passages,
      messageId: opts.messageId ?? null,
      providers: opts.providers,
      usage: opts.usage,
    });
    const alreadyVerified = new Set(
      verification.verified.map((quote) => normalizeQuoteText(quote.text)),
    );
    const repaired = reverifyRepaired(repairs, passages, alreadyVerified);
    verification.verified.push(...repaired.verified);
  }

  const quotesByPerspective = new Map<number, VerifiedQuote[]>();
  for (const quote of verification.verified) {
    const list = quotesByPerspective.get(quote.perspective) ?? [];
    list.push(quote);
    quotesByPerspective.set(quote.perspective, list);
  }

  const perspectives: PerspectiveCard[] = opts.answer.perspectives.map((perspective, index) => {
    const quotes = quotesByPerspective.get(index) ?? [];
    const unverified = perspective.quotes
      .filter(
        (quote) =>
          !quotes.some(
            (verified) => normalizeQuoteText(verified.text) === normalizeQuoteText(quote.text),
          ),
      )
      .map((quote) => quote.text);
    return {
      mentor: perspective.mentor,
      stance: perspective.stance,
      confidence: perspective.confidence,
      quotes,
      unverifiedQuotes: unverified,
      principles: perspective.principles,
      caveats: perspective.caveats,
    };
  });

  const answer: SynthesisAnswer = {
    ...opts.answer,
    perspectives: opts.answer.perspectives.map((perspective, index) => ({
      ...perspective,
      quotes: (quotesByPerspective.get(index) ?? []).map((quote) => ({
        text: quote.text,
        source_id: quote.sourceId,
        page: quote.locators[0]?.page ?? null,
        line: quote.locators[0]?.lineFrom ?? null,
      })),
    })),
  };

  return {
    answer,
    perspectives,
    verifiedQuotes: verification.verified,
    usage: opts.usage,
  };
}

export interface ProseSegment {
  text: string;
  citations: VerifiedQuote[];
}

/** Compose the streamed prose (text parts + citation parts, in order). */
export function composeProse(params: {
  mode: "advice" | "assess" | "review";
  answer: SynthesisAnswer;
  perspectives: PerspectiveCard[];
  citationsByIndex: Map<number, VerifiedQuote[]>;
}): ProseSegment[] {
  const segments: ProseSegment[] = [];
  const push = (text: string, citations: VerifiedQuote[] = []) => {
    if (text.trim().length > 0 || citations.length > 0) segments.push({ text, citations });
  };

  if (params.answer.meta.mode === "outside") {
    push(
      `**The corpus does not cover this situation.** ${params.answer.emotional_read}\n\n${params.answer.socratic_question}`,
    );
    return segments;
  }

  const opening =
    params.mode === "assess"
      ? `**Assessment** (${params.answer.protocol_state})\n\n${params.answer.emotional_read}`
      : `**Reading the situation** (${params.answer.protocol_state})\n\n${params.answer.emotional_read}`;
  push(opening);

  const mapEntries = Object.entries(params.answer.situation_map);
  if (mapEntries.length > 0) {
    push(
      `**How your mentors would frame it**\n${mapEntries
        .map(([mentor, text]) => `- *${mentor}*: ${text}`)
        .join("\n")}`,
    );
  }

  for (const [index, perspective] of params.perspectives.entries()) {
    let text = `### ${perspective.mentor}\n\n${perspective.stance}`;
    if (perspective.principles.length > 0) {
      text += `\n\n**Principles:**\n${perspective.principles.map((p) => `- ${p}`).join("\n")}`;
    }
    if (perspective.caveats.length > 0) {
      text += `\n\n**Caveats:**\n${perspective.caveats.map((c) => `- ${c}`).join("\n")}`;
    }
    if (perspective.quotes.length === 0) {
      text += `\n\n_No verbatim quote verified for this perspective; treat it as paraphrase._`;
    }
    push(text, params.citationsByIndex.get(index) ?? []);
  }

  if (params.answer.disagreements.length > 0) {
    push(
      `### Where your mentors disagree\n${params.answer.disagreements
        .map((d) => `- ${d}`)
        .join("\n")}`,
    );
  }

  if (params.answer.options.length > 0) {
    push(
      `### Options\n${params.answer.options
        .map(
          (option, index) =>
            `${index + 1}. **${option.label}** — ${option.tradeoffs}${
              option.basis.length > 0
                ? ` (basis: ${option.basis.map((b) => `${b.mentor} ${b.locator}`).join("; ")})`
                : ""
            }`,
        )
        .join("\n")}`,
    );
  }

  push(`**Your call:** ${params.answer.socratic_question}`);
  return segments;
}
