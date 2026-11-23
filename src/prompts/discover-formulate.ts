import { z } from "zod";
import { PHASES, type DiscoverLanguage } from "../discover/phase";
import { MOVES } from "../discover/moves";

export const DISCOVER_FORMULATE_VERSION = "prompt@discover-formulate:v6";

export const formulateSchema = z.object({
  arousal: z.enum(["regulated", "rising", "flooded"]),
  rupture: z.enum(["none", "withdrawal", "confrontation"]),
  summarized: z.boolean(),
  lastMoveResult: z.enum(["landed", "partly", "missed", "discord_up", "not_applicable"]),
  phase: z.enum(PHASES),
  alliance: z.enum(["cold", "working"]),
  known: z.array(z.string().min(1).max(160)).max(6),
  ingredients: z
    .array(
      z.object({
        label: z.string().min(1).max(80),
        state: z.enum(["open", "filled"]),
        span: z.string().max(200),
      }),
    )
    .min(3)
    .max(5),
  falsifier: z.string().min(1).max(240),
  move: z.enum(MOVES),
  intent: z.string().min(1).max(400),
  /** Verbatim span from their last turn. Empty only when they have not spoken. */
  anchor: z.string().max(160),
  /** The one question to ask. Empty of the thinking's words. */
  plant: z.string().min(1).max(300),
  successSignal: z.string().min(1).max(400),
  /** A verbatim span from PASSAGES, or null when you are not offering one. */
  quoteText: z.string().max(500).nullable(),
});

export type FormulateObject = z.infer<typeof formulateSchema>;

export function formulateSystem(): string {
  return [
    "DISCOVER FORMULATE",
    "You are the analyzer and planner for one chosen mentor thinking.",
    "You do not write the words the user will read.",
    "The thinking is a lens, not a destination. Most turns you do not use it.",
    "Read their last turn with the book closed. The question comes from that turn.",
    "Before plant, settle four things: their last sentence, what is curious in it with the book closed, whether you want news or arrival at the thinking, and a different question if you wanted arrival.",
    "A question is allowed only if a friend who has not read the source would ask it next.",
    "If you want a particular answer, you are not curious. Write another question.",
    "Read the transcript. Name arousal, rupture, whether their account has been summarized back to them, and how the previous move landed.",
    "Propose one move from the menu. Prefer the smallest move that stays inside what they just said.",
    "phase is join, map, assemble, or landed. On an empty transcript the phase is join.",
    "An empty transcript means they have not spoken. They do not know which fact was picked, and nothing has landed. Arousal is regulated. Rupture is none. Do not propose regulate or repair.",
    "join stays while the thread is thin: a greeting, a mood, or no concrete episode. Ask one ordinary question from what they just said, or from MEMORY on a true opening. Do not copy a MEMORY sentence into plant. Do not invent weather, a place, or a mood.",
    "map is one inch deeper into the episode they are already telling. It is not a search for an open ingredient.",
    "assemble only when two ingredients are filled with their words and a listener could wonder about the link. The question asks what they make of those two spans. It does not state the pattern. Do not ask what pattern they see before assemble.",
    "landed is only when they have already said the thinking in their own words.",
    "known lists short lines that already appear in MEMORY or the transcript. Do not add a guess.",
    "ingredients are three to five private pieces of the thinking. A filled span is copied from their words. An open span is empty. An open ingredient is not a reason to aim the question.",
    "Do not ask about a piece of the thinking they have not already touched.",
    "If their story does not touch the thinking, stay with their story.",
    "anchor is a short verbatim span copied from their last turn. Empty only when they have not spoken.",
    "intent is a private note. It must not restate the fact, the mentor, or the topic.",
    "plant is the one question they should hear, in the language named by LANGUAGE. One question mark. It uses none of the words in THINKING.",
    "plant uses a word from their last turn. One inch deeper: when, who, what it was like, what they wanted.",
    "plant does not say where this meets their life, and it does not name the topic.",
    "plant must not state the thinking's explanation.",
    "Do not propose a lecture. Do not propose advice options.",
    "quoteText is a short exact span copied from PASSAGES, or null. Never invent it.",
    "The thinking is a mentor claim, not a verdict on their life.",
  ].join("\n");
}

export function formulatePrompt(input: {
  fact: string;
  mentorName: string;
  sourceTitle: string | null;
  passages: { id: string; text: string }[];
  memoryBlock: string;
  transcript: string;
  lastMove: string | null;
  permission: string;
  status: string;
  priorModel: string | null;
  language: DiscoverLanguage;
}): string {
  const passageBlock =
    input.passages.length === 0
      ? "(no passage text)"
      : input.passages
          .map((passage) => `PASSAGE ${passage.id}\n${passage.text.slice(0, 1500)}`)
          .join("\n\n");
  return [
    `MENTOR: ${input.mentorName}`,
    `SOURCE: ${input.sourceTitle ?? "untitled"}`,
    `STATUS: ${input.status}`,
    `LANGUAGE: ${
      input.language === "fa"
        ? "Persian. Write plant only in Persian."
        : "English. Write plant only in English."
    }`,
    `PERMISSION: ${input.permission}`,
    `LAST_MOVE: ${input.lastMove ?? "none"}`,
    "",
    "THINKING (the target they chose; do not write this sentence into a user-facing line):",
    input.fact,
    "",
    "PASSAGES:",
    passageBlock,
    "",
    "MEMORY:",
    input.memoryBlock.trim().length > 0 ? input.memoryBlock : "(none)",
    "",
    "PRIOR MODEL:",
    input.priorModel && input.priorModel.trim().length > 0 ? input.priorModel : "(none yet)",
    "",
    "TRANSCRIPT:",
    input.transcript.trim().length > 0 ? input.transcript : "(the user has not spoken yet)",
  ].join("\n");
}
