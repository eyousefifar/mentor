/**
 * Discover move policy. The model may propose a move. This function is the
 * one that decides. The conversationist cannot upgrade the result.
 *
 * Order matches the research note, with one explicit exception: asking to
 * see the passage (or answering yes after permission was asked) releases
 * one quote even when the user has not yet described a situation.
 */

export const MOVES = [
  "agenda",
  "reflect_simple",
  "reflect_complex",
  "reflect_double_sided",
  "affirm_specific",
  "summarize_check",
  "repair",
  "regulate",
  "elicit_model",
  "cost_question",
  "their_standard",
  "ask_permission",
  "offer_one_piece",
  "elicit_reaction",
  "reflect_discovery",
  "invite_implication",
  "decline_gracefully",
  "guiding_question",
] as const;

export type Move = (typeof MOVES)[number];

export type ProtocolState = "assess" | "de-escalate" | "decide";

export type Permission = "none" | "asked" | "granted";

export interface DiscoverSignals {
  arousal: "regulated" | "rising" | "flooded";
  rupture: "none" | "withdrawal" | "confrontation";
  hasSituation: boolean;
  summarized: boolean;
  /** This turn: they asked to see the passage, or said yes after we asked. */
  userAskedToSee: boolean;
  paraphrased: boolean;
  declined: boolean;
  permission: Permission;
  lastMove: Move | null;
  lastMoveResult: "landed" | "partly" | "missed" | "discord_up" | "not_applicable";
  proposed: Move;
  /** One ingredient is already filled with a span they said. */
  adjacent: boolean;
}

export interface ConstrainedMove {
  move: Move;
  downgraded: boolean;
  reason: string | null;
  /** Speak prompt may include the knowledge-unit fact. */
  allowFact: boolean;
  /** One verified passage span may be shown. */
  allowQuote: boolean;
  protocolState: ProtocolState;
}

const FACT_MOVES = new Set<Move>(["offer_one_piece", "elicit_reaction", "reflect_discovery"]);
const QUOTE_MOVES = new Set<Move>(["offer_one_piece", "elicit_reaction"]);
/** Moves that point at the thinking. They wait until their words already touch it. */
const AIMING = new Set<Move>([
  "cost_question",
  "their_standard",
  "invite_implication",
  "guiding_question",
  "ask_permission",
  "offer_one_piece",
  "elicit_reaction",
]);

export const QUESTION_MOVES = new Set<Move>([
  "agenda",
  "reflect_complex",
  "reflect_double_sided",
  "summarize_check",
  "elicit_model",
  "cost_question",
  "their_standard",
  "ask_permission",
  "elicit_reaction",
  "invite_implication",
  "guiding_question",
]);

export function isMove(value: string): value is Move {
  return (MOVES as readonly string[]).includes(value);
}

export function stepDown(move: Move): Move {
  switch (move) {
    case "guiding_question":
      return "invite_implication";
    case "invite_implication":
      return "reflect_discovery";
    case "reflect_discovery":
      return "elicit_reaction";
    case "elicit_reaction":
      return "reflect_simple";
    case "offer_one_piece":
      return "ask_permission";
    case "ask_permission":
      return "summarize_check";
    case "their_standard":
      return "elicit_model";
    case "cost_question":
      return "reflect_complex";
    case "summarize_check":
    case "reflect_double_sided":
    case "reflect_complex":
    case "affirm_specific":
      return "reflect_simple";
    case "elicit_model":
      return "agenda";
    case "agenda":
    case "reflect_simple":
    case "repair":
    case "regulate":
    case "decline_gracefully":
      return move;
  }
}

function protocolFor(move: Move, arousal: DiscoverSignals["arousal"]): ProtocolState {
  if (move === "regulate" || move === "repair" || arousal === "flooded") return "de-escalate";
  if (move === "guiding_question" || move === "invite_implication" || move === "decline_gracefully") {
    return "decide";
  }
  return "assess";
}

/**
 * The first turn has no user words. Hot labels from memory or from the fact
 * are not about this conversation. They do not know a fact was picked.
 */
export function calmOpening(signals: DiscoverSignals): DiscoverSignals {
  return {
    ...signals,
    arousal: "regulated",
    rupture: "none",
    lastMoveResult: "not_applicable",
    paraphrased: false,
    proposed: signals.proposed === "regulate" || signals.proposed === "repair" ? "agenda" : signals.proposed,
  };
}

export function constrainMove(signals: DiscoverSignals): ConstrainedMove {
  let move = signals.proposed;
  let reason: string | null = null;
  const set = (next: Move, why: string) => {
    if (move !== next) {
      move = next;
      reason = why;
    }
  };

  if (signals.declined) {
    set("decline_gracefully", "declined");
  } else if (signals.arousal === "flooded" || signals.rupture === "confrontation") {
    if (move !== "regulate" && move !== "repair") {
      set(signals.rupture === "confrontation" ? "repair" : "regulate", "hot");
    }
  } else if (signals.paraphrased) {
    if (move !== "reflect_discovery" && move !== "invite_implication" && move !== "guiding_question") {
      set("reflect_discovery", "paraphrased");
    }
  } else if (signals.lastMoveResult === "discord_up") {
    if (move !== "repair" && move !== "reflect_simple") set("repair", "discord");
  } else if (signals.lastMoveResult === "missed" && signals.lastMove === move) {
    set(stepDown(move), "missed");
  } else if (signals.userAskedToSee) {
    if (move !== "offer_one_piece") set("offer_one_piece", "asked to see");
  } else if (!signals.hasSituation) {
    if (move !== "agenda" && move !== "elicit_model") set("agenda", "no situation");
  } else if (!signals.adjacent && AIMING.has(move)) {
    set("reflect_simple", "not adjacent");
  } else if (move === "offer_one_piece" || move === "elicit_reaction") {
    const allowed = signals.summarized && signals.permission === "granted";
    if (!allowed) {
      set(signals.summarized ? "ask_permission" : "summarize_check", "quote not released");
    }
  }

  return {
    move,
    downgraded: reason !== null,
    reason,
    allowFact: FACT_MOVES.has(move),
    allowQuote: QUOTE_MOVES.has(move),
    protocolState: protocolFor(move, signals.arousal),
  };
}

/** Code-owned line for a move. No command words. No fact text. */
export const MOVE_FALLBACK: Record<Move, string> = {
  agenda: "What has been taking the most room in your days lately?",
  reflect_simple: "Say a bit more about what happened.",
  reflect_complex: "There is a real stake in how you are telling this. What part do you want to stay with?",
  reflect_double_sided: "Part of you holds one read, and part of you holds another. Which one is louder right now?",
  affirm_specific: "You keep coming back to something that matters to you here.",
  summarize_check: "I want to be sure I have your account. What did I miss?",
  repair: "I moved ahead of you. I want your account of it first.",
  regulate: "This landed hot. What do you want from this conversation right now?",
  elicit_model: "How are you seeing it, in your own words?",
  cost_question: "What would it cost you if this thinking were partly right?",
  their_standard: "What standard do you already trust for deciding whether an idea fits?",
  ask_permission: "There is a passage behind this thinking. Do you want it, or not now?",
  offer_one_piece: "What, if anything, fits, and what does not?",
  elicit_reaction: "What fits in that passage, and what does not?",
  reflect_discovery: "You put it in your own words. I am going to leave it there.",
  invite_implication: "If that is the read, what changes in the situation you described?",
  decline_gracefully: "Leaving this thinking here. Your read can stand.",
  guiding_question: "What, if anything, will you do with this?",
};

const COMMAND = /\b(must|should|need to|you have to)\b/i;
const DIAGNOSIS = /\b(you(?:'re| are) defensive|your ego|you(?:'re| are) resistant)\b/i;
/** Naming the claim, instead of letting them notice it. */
const CLAIM_PREVIEW = /\b(mentor claim|the thinking|this idea)\b/i;
/** Pointing at the pinned card instead of asking about their life. */
const META_QUESTION = /\b(where does this meet|where this meets|how does this (meet|land|fit|apply))\b/i;
/** Spoken as if they already know the frame, or as if a turn already went badly. */
const ASSUMES_FRAME = /\b(landed hot|this conversation|you picked|what do you want from)\b/i;
/** Leaving what they just said in order to point at a hidden topic. */
const LEAVES_TOPIC =
  /\b(something else|set (?:the |that |this )?.{0,40}aside|talk about something)\b|کنار بگذار|چیز دیگه|چیز دیگری/i;
/** Asking them to name the link before two of their own spans are on the table. */
const PATTERN_ASK = /\bwhat pattern\b|\bpattern do you\b|\bwhat do you make of\b|چه الگو|چه ربطی/i;
const GLUE = new Set([
  "that",
  "this",
  "with",
  "from",
  "have",
  "been",
  "what",
  "when",
  "your",
  "they",
  "them",
  "then",
  "just",
  "like",
  "about",
  "into",
  "their",
  "there",
  "would",
  "could",
  "where",
  "which",
  "while",
  "does",
  "doing",
]);
/** Attributing words to them. */
const FALSE_ATTRIBUTION = /\byou said\b|\byou were saying\b|گفتی|گفتید/i;

/** What the conversationist is supposed to do for this move. No fact text. */
export const MOVE_JOB: Record<Move, string> = {
  agenda: "Invite one recent episode from their life. Do not point at the pinned card. Do not name the topic.",
  reflect_simple: "Reflect one concrete thing they said, then ask them to say a bit more about it.",
  reflect_complex: "Reflect the stake in their account, then ask which part they want to stay with.",
  reflect_double_sided: "Reflect two pulls in their account, then ask which is louder.",
  affirm_specific: "Name one specific thing they keep coming back to. No question required.",
  summarize_check: "Summarize their account in their words, then ask what you missed.",
  repair: "Own that you moved ahead of them, then ask for their account.",
  regulate: "Acknowledge that this landed hot, then ask what they want from the conversation right now.",
  elicit_model: "Ask how they see their situation, in their own words.",
  cost_question: "Ask what it would cost them if their current read were only partly right. Do not state the claim.",
  their_standard: "Ask what standard they already trust for deciding whether an idea fits.",
  ask_permission: "Say a passage is available. Ask whether they want it. Do not preview what it says.",
  offer_one_piece:
    "Show the one released span as the mentor's words, then ask what fits and what does not. Do not say they said it.",
  elicit_reaction: "Ask what fits in the passage they just saw, and what does not.",
  reflect_discovery: "Reflect that they put it in their own words. Do not add a further reason.",
  invite_implication: "Ask what changes in the situation they described if their read holds.",
  decline_gracefully: "Leave the thinking. Do not argue.",
  guiding_question: "Ask what, if anything, they will do with this.",
};

export function asksToSeePassage(text: string): boolean {
  return /\b(show me|just show|show the (passage|quote|thinking|line)|read (it|the passage) to me)\b/i.test(
    text,
  );
}

export function acceptsOffer(text: string): boolean {
  return /^(yes|yeah|yep|sure|ok|okay|please|آره|بله)\b/i.test(text.trim());
}

/** The assistant line is an actual offer of the passage, not a vague pivot. */
export function offersPassage(text: string): boolean {
  return /\bpassage\b/i.test(text) || /متن اصلی|نقل‌قول/.test(text);
}

/**
 * "Yeah sure" counts only after this session asked to show a passage.
 * A yes to any other question stays in the conversation.
 */
export function acceptsPassageOffer(
  latest: string,
  lastAssistant: string | null,
  lastMove: Move | null,
): boolean {
  if (lastMove !== "ask_permission" || !lastAssistant) return false;
  if (!offersPassage(lastAssistant)) return false;
  return acceptsOffer(latest);
}

function questionMarks(text: string): number {
  return text.match(/[?\u061F]/g)?.length ?? 0;
}

function words(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).filter((word) => word.length >= 3);
}

/** True when `text` restates the fact closely enough to count as discovery. */
export function paraphrasesFact(text: string, fact: string): boolean {
  const factWords = words(fact);
  if (factWords.length === 0) return false;
  const textWords = new Set(words(text));
  const significant = factWords.filter((word) => word.length >= 4);
  const basis = significant.length >= 3 ? significant : factWords;
  let hits = 0;
  for (const word of basis) {
    if (textWords.has(word)) hits += 1;
  }
  if (hits >= 3 && hits / basis.length >= 0.5) return true;
  if (factWords.length >= 4) {
    const stream = words(text).join(" ");
    for (let i = 0; i <= factWords.length - 4; i += 1) {
      const gram = factWords.slice(i, i + 4).join(" ");
      if (stream.includes(gram)) return true;
    }
  }
  return false;
}

/** Fact words long enough to name the topic. Short glue words are ignored. */
export function distinctiveFactWords(fact: string): string[] {
  return [...new Set(words(fact).filter((word) => word.length >= 6))];
}

function distinctiveHits(text: string, fact: string): number {
  const distinctive = new Set(distinctiveFactWords(fact));
  if (distinctive.size === 0) return 0;
  const seen = new Set<string>();
  for (const word of words(text)) {
    if (distinctive.has(word)) seen.add(word);
  }
  return seen.size;
}

/** True when a line previews the claim instead of letting them notice it. */
export function previewsFact(text: string, fact: string): boolean {
  if (CLAIM_PREVIEW.test(text)) return true;
  return distinctiveHits(text, fact) >= 2;
}

/**
 * The planner's question, or null when it names the claim, points at the
 * card, or is not one question. The inspect dialog keeps the original.
 */
export function asksForPattern(text: string): boolean {
  return PATTERN_ASK.test(text);
}

/** A content word from their last turn appears in the question. */
export function sharesLastTurn(plant: string, lastUser: string): boolean {
  const theirs = new Set(words(lastUser).filter((word) => word.length >= 4 && !GLUE.has(word)));
  if (theirs.size === 0) return false;
  return words(plant).some((word) => word.length >= 4 && theirs.has(word));
}

/** Kept only when it is a short verbatim span of their last turn. */
export function keepAnchor(anchor: string, lastUser: string): string | null {
  const span = anchor.trim();
  if (span.length < 4 || span.length > 160) return null;
  if (!lastUser.toLowerCase().includes(span.toLowerCase())) return null;
  return span;
}

export function cleanPlant(
  plant: string,
  fact: string,
  allowFact: boolean,
  lastUser: string | null = null,
): string | null {
  const text = plant.trim();
  const questions = questionMarks(text);
  if (questions !== 1 || text.length < 12 || text.length > 300) return null;
  if (COMMAND.test(text) || DIAGNOSIS.test(text) || CLAIM_PREVIEW.test(text) || META_QUESTION.test(text)) {
    return null;
  }
  if (!allowFact && fact.trim().length > 0 && (distinctiveHits(text, fact) >= 1 || paraphrasesFact(text, fact))) {
    return null;
  }
  if (lastUser !== null && lastUser.trim().length > 0 && !sharesLastTurn(text, lastUser)) return null;
  return text;
}

/**
 * Intent and success text for the conversationist. When this move may not
 * carry the fact, one distinctive fact word is enough to swap in a local
 * instruction. The planner's original intent is kept for the inspect dialog.
 */
export function intentForSpeaker(
  move: Move,
  intent: string,
  successSignal: string,
  fact: string,
  allowFact: boolean,
): { intent: string; successSignal: string } {
  if (allowFact) return { intent, successSignal };
  const localIntent = `Reflect their last words and ask one question for the move ${move}. Do not name the thinking.`;
  const localSuccess = "They answer the one question, or correct it.";
  const leaked = (value: string) => CLAIM_PREVIEW.test(value) || distinctiveHits(value, fact) >= 1;
  return {
    intent: leaked(intent) ? localIntent : intent,
    successSignal: leaked(successSignal) ? localSuccess : successSignal,
  };
}

export function hasConcreteSituation(userTexts: string[]): boolean {
  return userTexts.some((text) => {
    const trimmed = text.trim();
    if (trimmed.length < 40) return false;
    if (asksToSeePassage(trimmed) && trimmed.length < 80) return false;
    return true;
  });
}

export interface GatedUtterance {
  text: string;
  replaced: boolean;
  reason: string | null;
}

/**
 * Replace a conversationist line that commands, diagnoses, stacks questions,
 * or states the fact on a move that is not allowed to carry it.
 */
export function attributesUnsaidWords(utterance: string, fact: string, userTexts: string[]): boolean {
  if (!FALSE_ATTRIBUTION.test(utterance)) return false;
  const hay = userTexts.join("\n").toLowerCase();
  const quoted = [...utterance.matchAll(/['"«]([^'"»]{12,})['"»]/g)].map((match) => match[1] ?? "");
  if (quoted.some((span) => !hay.includes(span.toLowerCase()))) return true;
  const userBlob = userTexts.join(" ");
  if ((previewsFact(utterance, fact) || paraphrasesFact(utterance, fact)) && !paraphrasesFact(userBlob, fact)) {
    return true;
  }
  return false;
}

export function gateUtterance(
  utterance: string,
  move: Move,
  fact: string,
  allowFact: boolean,
  plant: string | null = null,
  opening = false,
  context: { phase?: string; userTexts?: string[]; stay?: string; anchor?: string | null } = {},
): GatedUtterance {
  const questions = questionMarks(utterance);
  const userTexts = context.userTexts ?? [];
  const anchor = context.anchor?.trim() ?? "";
  let reason: string | null = null;
  if (COMMAND.test(utterance)) reason = "command";
  else if (DIAGNOSIS.test(utterance)) reason = "diagnosis";
  else if (attributesUnsaidWords(utterance, fact, userTexts)) reason = "false attribution";
  else if ((context.phase === "join" || context.phase === "map") && LEAVES_TOPIC.test(utterance)) {
    reason = "changes subject";
  } else if (anchor.length > 0 && !utterance.toLowerCase().includes(anchor.toLowerCase())) {
    reason = "left their words";
  } else if (questions > 1) reason = "stacked questions";
  else if (QUESTION_MOVES.has(move) && questions !== 1) reason = "missing question";
  else if (META_QUESTION.test(utterance)) reason = "meta question";
  else if (opening && ASSUMES_FRAME.test(utterance)) reason = "assumes context";
  else if (!allowFact && fact.trim().length > 0 && (previewsFact(utterance, fact) || paraphrasesFact(utterance, fact))) {
    reason = "fact leak";
  }
  if (reason === null) return { text: utterance.trim(), replaced: false, reason: null };
  const stay =
    context.stay &&
    (reason === "changes subject" || reason === "false attribution" || reason === "left their words")
      ? context.stay
      : null;
  const safePlant = plant && (opening || QUESTION_MOVES.has(move)) ? plant : null;
  return { text: stay ?? safePlant ?? MOVE_FALLBACK[move], replaced: true, reason };
}

/** A contiguous slice of a passage. Exact-substring verification accepts it. */
export function passageExcerpt(text: string): string {
  const start = text.search(/\S/);
  if (start < 0) return "";
  const body = text.slice(start);
  if (body.length <= 240) return body;
  const window = body.slice(0, 240);
  const period = window.lastIndexOf(".");
  const cut = period >= 40 ? period + 1 : 240;
  return body.slice(0, cut);
}
