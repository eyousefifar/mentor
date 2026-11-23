import { recordAgentRun } from "../db/repositories/agent-runs";
import { insertQuotes } from "../db/repositories/quotes";
import type { DbHandle } from "../db/client";
import { detectDistress, safetyResponse } from "../agent/safety";
import { verifyQuoteCandidates, type QuotablePassage, type VerifiedQuote } from "../agent/quotes";
import { insertMessage, listMessages, updateMessageContent } from "../chat/store";
import type { DiscoverTraceData, MentorUIMessageChunk, StageData } from "../chat/ui-message";
import { buildMemoryBlock, runMemoryPipeline } from "../memory";
import { chatStructured } from "../providers/chat";
import type { ProviderMode } from "../providers";
import { formulatePrompt, formulateSchema, formulateSystem, DISCOVER_FORMULATE_VERSION } from "../prompts/discover-formulate";
import { speakPrompt, speakSchema, speakSystem, DISCOVER_SPEAK_VERSION } from "../prompts/discover-speak";
import {
  asLanguage,
  episodeFollowUps,
  filledCount,
  keepKnown,
  languageFromModel,
  openIngredient,
  questionForTurn,
  sanitizeIngredients,
  settlePhase,
  spokenLine,
  type DiscoverLanguage,
  type DiscoverPhase,
  type Ingredient,
} from "./phase";
import {
  acceptsPassageOffer,
  asksForPattern,
  asksToSeePassage,
  calmOpening,
  cleanPlant,
  constrainMove,
  gateUtterance,
  hasConcreteSituation,
  intentForSpeaker,
  keepAnchor,
  offersPassage,
  QUESTION_MOVES,
  MOVE_FALLBACK,
  paraphrasesFact,
  passageExcerpt,
  type ConstrainedMove,
  type DiscoverSignals,
  type Move,
} from "./moves";
import { getDiscoveryTarget, loadTargetPassages, saveDiscoveryState, type DiscoveryTarget } from "./store";

export interface DiscoverSink {
  write(chunk: MentorUIMessageChunk): void;
}

function writeStage(sink: DiscoverSink, stage: StageData): void {
  sink.write({ type: "data-stage", data: stage });
}

function streamText(sink: DiscoverSink, text: string, id: string): void {
  sink.write({ type: "text-start", id });
  sink.write({ type: "text-delta", id, delta: text });
  sink.write({ type: "text-end", id });
}

function persist(
  handle: DbHandle,
  opts: { sessionId: string; messageId: string | null; content: string; answerJson: Record<string, unknown> },
): string {
  if (opts.messageId !== null) {
    updateMessageContent(handle, opts.messageId, opts.content, JSON.stringify(opts.answerJson));
    return opts.messageId;
  }
  return insertMessage(handle, {
    sessionId: opts.sessionId,
    role: "assistant",
    content: opts.content,
    answerJson: JSON.stringify(opts.answerJson),
  });
}

function transcriptFrom(handle: DbHandle, sessionId: string, skipId: string | null): string {
  return listMessages(handle, sessionId)
    .filter((message) => message.id !== skipId && message.content.trim().length > 0)
    .slice(-8)
    .map((message) => `${message.role}: ${message.content.slice(0, 500)}`)
    .join("\n");
}

function userTexts(handle: DbHandle, sessionId: string): string[] {
  return listMessages(handle, sessionId)
    .filter((message) => message.role === "user")
    .map((message) => message.content);
}

/** The last spoken assistant line. Skips the empty row inserted for this turn. */
function lastAssistantText(handle: DbHandle, sessionId: string, skipId: string | null): string | null {
  const messages = listMessages(handle, sessionId);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== "assistant") continue;
    if (skipId !== null && message.id === skipId) continue;
    if (message.content.trim().length === 0) continue;
    return message.content;
  }
  return null;
}

function resolveQuote(
  proposed: string | null,
  passages: QuotablePassage[],
): VerifiedQuote | null {
  if (passages.length === 0) return null;
  const candidates = [];
  if (proposed && proposed.trim().length > 0) {
    candidates.push({ text: proposed.trim(), perspective: 0, sourceId: passages[0]?.sourceId ?? null });
  }
  const excerpt = passageExcerpt(passages[0]?.text ?? "");
  if (excerpt.length > 0) {
    candidates.push({ text: excerpt, perspective: 0, sourceId: passages[0]?.sourceId ?? null });
  }
  const verified = verifyQuoteCandidates(candidates, passages).verified;
  return verified[0] ?? null;
}

function withoutQuote(move: ConstrainedMove, reason: string): ConstrainedMove {
  return {
    ...move,
    move: "ask_permission",
    downgraded: true,
    reason,
    allowFact: false,
    allowQuote: false,
    protocolState: "assess",
  };
}

/**
 * One discover turn. The user message, when there is one, is already stored.
 * Opening turns pass content null and invent no user row.
 */
export async function runDiscover(
  handle: DbHandle,
  opts: {
    sessionId: string;
    content: string | null;
    messageId?: string | null;
    userMessageId?: string | null;
    showPassage?: boolean;
    language?: DiscoverLanguage;
    providers?: ProviderMode;
    sink: DiscoverSink;
  },
): Promise<void> {
  const assistantId = opts.messageId ?? null;
  if (assistantId !== null) {
    insertMessage(handle, {
      id: assistantId,
      sessionId: opts.sessionId,
      role: "assistant",
      content: "",
    });
  }

  if (opts.content && detectDistress(opts.content)) {
    writeStage(opts.sink, { stage: "safety", label: "pausing for safety" });
    const safety = safetyResponse();
    streamText(opts.sink, safety.text, "safety-text");
    const answerJson = {
      protocol_state: safety.protocolState,
      discover: true,
      safety: true,
      meta: { mode: "outside", confidence: 1 },
    };
    persist(handle, {
      sessionId: opts.sessionId,
      messageId: assistantId,
      content: safety.text,
      answerJson,
    });
    recordAgentRun(handle, {
      messageId: assistantId,
      stage: "safety_path",
      model: "none",
      promptVersion: "safety@hard-coded:v1",
      trace: { triggered: true, discover: true, modelCalls: 0 },
    });
    writeStage(opts.sink, { stage: "done", label: "done", mode: "outside" });
    return;
  }

  const target = getDiscoveryTarget(handle, opts.sessionId);
  if (!target) throw new Error("discover session has no thinking");

  if (target.status === "declined") {
    const text = MOVE_FALLBACK.decline_gracefully;
    streamText(opts.sink, text, "discover-text");
    persist(handle, {
      sessionId: opts.sessionId,
      messageId: assistantId,
      content: text,
      answerJson: { protocol_state: "decide", discover: true, move: "decline_gracefully" },
    });
    writeStage(opts.sink, { stage: "done", label: "done", mode: "grounded" });
    return;
  }

  const spoken = await speakTurn(handle, opts, target, assistantId);
  const messageId = persist(handle, {
    sessionId: opts.sessionId,
    messageId: assistantId,
    content: spoken.text,
    answerJson: {
      protocol_state: spoken.move.protocolState,
      discover: true,
      move: spoken.move.move,
      downgraded: spoken.move.downgraded,
      reason: spoken.move.reason,
      gate: spoken.gateReason,
      trace: spoken.trace,
      phase: spoken.phase,
      meta: { mode: "grounded", confidence: 0.5 },
    },
  });
  if (spoken.quote) {
    insertQuotes(handle, [
      {
        messageId,
        passageId: spoken.quote.passageId,
        knuId: spoken.quote.knuId,
        quote: spoken.quote.text,
        verified: 1,
        locatorsJson: JSON.stringify(spoken.quote.locators),
      },
    ]);
  }
  saveDiscoveryState(handle, opts.sessionId, {
    permission: spoken.permission,
    lastMove: spoken.move.move,
    formulationJson: JSON.stringify({
      phase: spoken.phase,
      language: spoken.language,
      known: spoken.known,
      ingredients: spoken.ingredients,
      alliance: spoken.alliance,
      falsifier: spoken.falsifier,
      nextQuestion: spoken.text,
      move: spoken.move.move,
      proposed: spoken.proposed,
      downgraded: spoken.move.downgraded,
      reason: spoken.move.reason,
      gate: spoken.gateReason,
    }),
  });
  recordAgentRun(handle, {
    messageId,
    stage: "discover_policy",
    model: "none",
    promptVersion: "policy@discover:v2",
    trace: {
      proposed: spoken.proposed,
      move: spoken.move.move,
      downgraded: spoken.move.downgraded,
      reason: spoken.move.reason,
      gate: spoken.gateReason,
      quoted: Boolean(spoken.quote),
    },
  });

  if (opts.content !== null) {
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
  }
  writeStage(opts.sink, { stage: "done", label: "done", mode: "grounded" });
}

interface SpokenTurn {
  text: string;
  move: ConstrainedMove;
  proposed: Move;
  quote: VerifiedQuote | null;
  permission: DiscoveryTarget["permission"];
  gateReason: string | null;
  trace: DiscoverTraceData;
  phase: DiscoverPhase;
  language: DiscoverLanguage;
  known: string[];
  ingredients: Ingredient[];
  alliance: "cold" | "working";
  falsifier: string;
}

async function speakTurn(
  handle: DbHandle,
  opts: {
    sessionId: string;
    content: string | null;
    showPassage?: boolean;
    language?: DiscoverLanguage;
    providers?: ProviderMode;
    sink: DiscoverSink;
  },
  target: DiscoveryTarget,
  assistantId: string | null,
): Promise<SpokenTurn> {
  const passages = loadTargetPassages(handle, target);
  const users = userTexts(handle, opts.sessionId);
  const latest = opts.content ?? "";
  const language =
    opts.language !== undefined ? asLanguage(opts.language) : languageFromModel(target.formulationJson);
  const userAskedToSee =
    opts.showPassage === true ||
    asksToSeePassage(latest) ||
    acceptsPassageOffer(latest, lastAssistantText(handle, opts.sessionId, assistantId), target.lastMove);

  writeStage(opts.sink, { stage: "listening", label: "listening" });
  let memoryBlock = "";
  try {
    const memory = await buildMemoryBlock(handle, {
      query: latest.trim().length > 0 ? latest : target.fact,
      providers: opts.providers,
    });
    memoryBlock = memory.block;
  } catch (error) {
    console.error(
      "[memory] injection block failed:",
      error instanceof Error ? error.message : String(error),
    );
  }

  const formulated = await chatStructured({
    db: handle,
    taskClass: "synthesis",
    promptVersion: DISCOVER_FORMULATE_VERSION,
    stage: "discover_formulate",
    system: formulateSystem(),
    prompt: formulatePrompt({
      fact: target.fact,
      mentorName: target.mentorName,
      sourceTitle: target.sourceTitle,
      passages: passages.map((passage) => ({ id: passage.passageId, text: passage.text })),
      memoryBlock,
      transcript: transcriptFrom(handle, opts.sessionId, assistantId),
      lastMove: target.lastMove,
      permission: target.permission,
      status: target.status,
      priorModel: target.formulationJson,
      language,
    }),
    schema: formulateSchema,
    messageId: assistantId,
    temperature: 0.2,
    maxOutputTokens: 1200,
    providers: opts.providers,
  });

  const ordinaryTurns = users.filter((text) => text.trim().length >= 2 && !asksToSeePassage(text)).length;
  const opening = ordinaryTurns === 0 && !userAskedToSee;
  const ingredients = sanitizeIngredients(formulated.object.ingredients, users);
  const lastUser = users.length > 0 ? (users[users.length - 1] ?? "") : "";
  let signals: DiscoverSignals = {
    arousal: formulated.object.arousal,
    rupture: formulated.object.rupture,
    hasSituation: hasConcreteSituation(users),
    summarized: users.length > 0 && formulated.object.summarized,
    userAskedToSee,
    paraphrased:
      target.status === "discovered" || users.some((text) => paraphrasesFact(text, target.fact)),
    declined: target.status === "declined",
    permission: target.permission,
    lastMove: target.lastMove,
    lastMoveResult: formulated.object.lastMoveResult,
    proposed: formulated.object.move,
    adjacent: filledCount(ingredients) >= 1,
  };
  if (opening) signals = calmOpening(signals);
  let move = constrainMove(signals);
  let quote: VerifiedQuote | null = null;
  if (move.allowQuote) {
    quote = resolveQuote(formulated.object.quoteText, passages);
    if (!quote) move = withoutQuote(move, "no verifiable span");
  }
  if (!move.allowQuote) move = { ...move, allowFact: false };

  const settled = settlePhase({
    proposed: formulated.object.phase,
    userTurns: ordinaryTurns,
    filled: filledCount(ingredients),
    paraphrased: signals.paraphrased,
    hasSituation: signals.hasSituation,
    followUps: episodeFollowUps(users),
  });
  const known = keepKnown(formulated.object.known, memoryBlock, users);
  const anchor = opening ? null : keepAnchor(formulated.object.anchor, lastUser);
  let cleanedPlant = cleanPlant(formulated.object.plant, target.fact, false, opening ? null : lastUser);
  if (cleanedPlant && settled.phase !== "assemble" && asksForPattern(cleanedPlant)) cleanedPlant = null;
  const asked = questionForTurn({
    phase: settled.phase,
    plant: cleanedPlant,
    language,
    continued: !opening,
  });
  const speakPlant = opening ? asked : move.allowQuote || !QUESTION_MOVES.has(move.move) ? null : asked;

  writeStage(opts.sink, { stage: "thinking", label: "thinking" });
  const plant = speakPlant;
  const speakerCard = intentForSpeaker(
    move.move,
    opening
      ? "They just arrived and have not spoken. Ask the plant."
      : move.downgraded
        ? `Carry the move ${move.move}.`
        : formulated.object.intent,
    opening
      ? "They answer the one question."
      : move.downgraded
        ? "The user answers the one question, or corrects it."
        : formulated.object.successSignal,
    target.fact,
    move.allowFact,
  );
  const spoken = await chatStructured({
    db: handle,
    taskClass: "synthesis",
    promptVersion: DISCOVER_SPEAK_VERSION,
    stage: "discover_speak",
    system: speakSystem(),
    prompt: speakPrompt({
      move: move.move,
      intent: speakerCard.intent,
      successSignal: speakerCard.successSignal,
      protocolState: move.protocolState,
      transcript: transcriptFrom(handle, opts.sessionId, assistantId),
      fact: move.allowFact ? target.fact : null,
      quote: move.allowQuote && quote ? quote.text : null,
      plant,
      anchor,
      phase: settled.phase,
      theirWords: ingredients.filter((item) => item.state === "filled").map((item) => item.span),
      language,
    }),
    schema: speakSchema,
    messageId: assistantId,
    temperature: 0.4,
    maxOutputTokens: 400,
    providers: opts.providers,
  });

  const gated = gateUtterance(
    spoken.object.utterance,
    move.move,
    target.fact,
    move.allowFact,
    plant,
    opening,
    {
      phase: settled.phase,
      userTexts: users,
      stay: spokenLine(language, "stay"),
      anchor,
    },
  );
  const hideQuote = gated.reason === "false attribution";
  const trace: DiscoverTraceData = {
    arousal: formulated.object.arousal,
    rupture: formulated.object.rupture,
    summarized: signals.summarized,
    proposed: formulated.object.move,
    intent: formulated.object.intent,
    proposedPhase: formulated.object.phase,
    phase: settled.phase,
    alliance: ordinaryTurns < 1 ? "cold" : "working",
    known,
    ingredient: openIngredient(ingredients),
    proposedPlant: formulated.object.plant,
    anchor,
    plant,
    spokenMove: move.move,
    downgraded: move.downgraded,
    reason: move.reason,
    quoteAllowed: move.allowQuote,
    tried: spoken.object.utterance,
    replaced: gated.replaced,
    gate: gated.reason,
    usedPlant: gated.replaced && plant !== null && gated.text === plant,
  };
  streamText(opts.sink, gated.text, "discover-text");
  opts.sink.write({ type: "data-discover", data: trace });
  if (quote && move.allowQuote && !hideQuote) {
    opts.sink.write({
      type: "data-citation",
      data: {
        passageId: quote.passageId,
        mentor: quote.mentorName,
        quote: quote.text,
        sourceTitle: quote.sourceTitle,
        kind: quote.kind,
        locators: quote.locators,
      },
    });
  }

  let permission = target.permission;
  if (userAskedToSee) permission = "granted";
  else if (move.move === "ask_permission" && permission === "none" && offersPassage(gated.text)) {
    permission = "asked";
  }

  return {
    text: gated.text,
    move,
    proposed: formulated.object.move,
    quote: move.allowQuote && !hideQuote ? quote : null,
    permission,
    gateReason: gated.reason,
    trace,
    phase: settled.phase,
    language,
    known,
    ingredients,
    alliance: ordinaryTurns < 1 ? "cold" : "working",
    falsifier: formulated.object.falsifier,
  };
}
