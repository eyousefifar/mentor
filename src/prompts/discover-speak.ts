import { z } from "zod";
import type { DiscoverLanguage } from "../discover/phase";
import { MOVE_JOB, type Move } from "../discover/moves";

export const DISCOVER_SPEAK_VERSION = "prompt@discover-speak:v6";

export const speakSchema = z.object({
  utterance: z.string().min(1).max(1200),
  dropped: z.string().max(300),
});

export type SpeakObject = z.infer<typeof speakSchema>;

const FACT_MOVES = new Set<Move>(["offer_one_piece", "elicit_reaction", "reflect_discovery"]);
const QUOTE_MOVES = new Set<Move>(["offer_one_piece", "elicit_reaction"]);

export function speakMayCarryFact(move: Move): boolean {
  return FACT_MOVES.has(move);
}

export function speakMayCarryQuote(move: Move): boolean {
  return QUOTE_MOVES.has(move);
}

export function speakSystem(): string {
  return [
    "DISCOVER SPEAK",
    "You are the only voice the user hears.",
    "You are in the room with them. You do not have a hidden point to land.",
    "Say the one move you were given. Do not add a second move.",
    "JOB is a constraint. Do not say the job aloud.",
    "If ANCHOR is present, start from that span. One short reflection, offered as a guess they can correct. Use the span itself.",
    "If PLANT is present, ask that question and no other. You may put the reflection in front of it.",
    "Someone who has never read the source could have asked this.",
    "On join, the question is ordinary. They may not know a fact was picked. Do not say anything landed, and do not ask what they want from this conversation.",
    "On map, stay inside the episode they are telling. Do not ask what pattern they see.",
    "On assemble, summarize only THEIR WORDS, then ask what they make of those spans. Do not supply the pattern.",
    "If PLANT is absent, one short reflection in their words, then one question, unless the job says no question.",
    "At most one question. No must, should, need to, or you have to.",
    "Use their words for their view. No praise. No diagnosis.",
    "Do not improve their story. Do not add a meaning they did not use.",
    "Do not steer toward a topic they have not opened.",
    "Do not say mentor claim, the thinking, or this idea.",
    "Do not ask where this meets their life. Do not point at the card.",
    "Do not offer a choice between their story and the claim. Do not preview the topic.",
    "If FACT or QUOTE is absent, do not guess either one and do not mention that a claim exists.",
    "A QUOTE is the mentor's words. Never introduce it with you said or گفتی.",
    "Write the utterance only in the language named by LANGUAGE. Do not switch language mid-sentence.",
    "Persian is everyday speech, not a translated essay.",
    "If PLANT is in another language, ask that same question in LANGUAGE.",
    "dropped is an empty string when you said the move, or a short reason when you had to leave part of it out.",
  ].join("\n");
}

/**
 * The speak prompt. `fact` and `quote` are included only when this move is
 * allowed to carry them. Callers pass null otherwise, and the blocks are omitted.
 */
export function speakPrompt(input: {
  move: Move;
  intent: string;
  successSignal: string;
  protocolState: string;
  transcript: string;
  fact: string | null;
  quote: string | null;
  plant: string | null;
  anchor: string | null;
  phase: string;
  theirWords: string[];
  language: DiscoverLanguage;
}): string {
  const lines = [
    `PHASE: ${input.phase}`,
    `LANGUAGE: ${
      input.language === "fa"
        ? "Persian. Write the utterance only in Persian."
        : "English. Write the utterance only in English."
    }`,
    `MOVE: ${input.move}`,
    `JOB: ${MOVE_JOB[input.move]}`,
    `INTENT: ${input.intent}`,
    `SUCCESS: ${input.successSignal}`,
    `PROTOCOL: ${input.protocolState}`,
  ];
  if (input.phase === "assemble" && input.theirWords.length > 0) {
    lines.push("", "THEIR WORDS (summarize only these):", ...input.theirWords.map((span) => `- ${span}`));
  }
  if (input.anchor !== null && input.anchor.trim().length > 0) {
    lines.push("", "ANCHOR (their words; use this span):", input.anchor);
  }
  if (input.plant !== null) {
    lines.push("", "PLANT (ask this question):", input.plant);
  }
  if (input.fact !== null && speakMayCarryFact(input.move)) {
    lines.push("", "FACT (you may refer to this wording):", input.fact);
  }
  if (input.quote !== null && speakMayCarryQuote(input.move)) {
    lines.push(
      "",
      "QUOTE (the mentor's words, not the user's; copy this span if you cite it; do not add another quote):",
      input.quote,
    );
  }
  const transcript = input.transcript.trim();
  if (transcript.length === 0) {
    lines.push(
      "",
      "ARRIVAL: they have not spoken. They do not know a fact was picked. Nothing has landed. Ask PLANT only.",
    );
  }
  lines.push("", "TRANSCRIPT:", transcript.length > 0 ? transcript : "(the user has not spoken yet)");
  return lines.join("\n");
}
