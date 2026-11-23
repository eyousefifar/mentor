/**
 * Discover phase policy. The planner proposes a phase and a question.
 * This module decides. Join while the thread is still thin: no concrete
 * episode, or no reply after that episode. Map is one inch deeper into
 * the episode, and only after that reply. Assemble only when two
 * ingredients are filled with their words. Landed only when their
 * sentence paraphrases the fact. Answering once does not promote the phase.
 */

import { asksToSeePassage, distinctiveFactWords, hasConcreteSituation } from "./moves";

export const PHASES = ["join", "map", "assemble", "landed"] as const;
export type DiscoverPhase = (typeof PHASES)[number];

export const DAY_QUESTION = "How's your day going?";
export const STAY_QUESTION = "What part of that is taking the most room?";

export type DiscoverLanguage = "en" | "fa";

export function asLanguage(value: unknown): DiscoverLanguage {
  return value === "fa" ? "fa" : "en";
}

export function languageFromModel(json: string | null): DiscoverLanguage {
  if (!json) return "en";
  try {
    const parsed = JSON.parse(json) as { language?: unknown };
    return asLanguage(parsed.language);
  } catch {
    return "en";
  }
}

const SPOKEN: Record<DiscoverLanguage, { day: string; stay: string; landed: string }> = {
  en: {
    day: DAY_QUESTION,
    stay: STAY_QUESTION,
    landed: "You put it in your own words. I am going to leave it there.",
  },
  fa: {
    day: "امروز روزت چطور می‌گذرد؟",
    stay: "کدام بخشش بیشتر جا گرفته؟",
    landed: "با حرف خودت گفتی. همین‌جا می‌گذارمش.",
  },
};

export function spokenLine(language: DiscoverLanguage, key: "day" | "stay" | "landed"): string {
  return SPOKEN[language][key];
}

export interface Ingredient {
  label: string;
  state: "open" | "filled";
  span: string;
}

export interface SettledPhase {
  phase: DiscoverPhase;
  stepped: boolean;
  reason: string | null;
}

export function isPhase(value: string): value is DiscoverPhase {
  return (PHASES as readonly string[]).includes(value);
}

export function settlePhase(input: {
  proposed: DiscoverPhase;
  userTurns: number;
  filled: number;
  paraphrased: boolean;
  /** A concrete episode is already in their words. */
  hasSituation: boolean;
  /** Replies after that episode. The episode itself does not count. */
  followUps: number;
}): SettledPhase {
  let phase = input.proposed;
  let reason: string | null = null;
  const set = (next: DiscoverPhase, why: string) => {
    if (phase !== next) {
      phase = next;
      reason = why;
    }
  };

  const withThem = input.hasSituation && input.followUps >= 1;
  if (input.paraphrased) set("landed", "their sentence");
  else if (input.userTurns < 1) set("join", "no answer yet");
  else if (!withThem) {
    if (phase !== "join") set("join", "still with them");
  } else if (phase === "landed") set(input.filled >= 2 ? "assemble" : "map", "not their sentence yet");
  else if (phase === "assemble" && input.filled < 2) set("map", "need two ingredients");

  return { phase, stepped: reason !== null, reason };
}

/**
 * Replies after the first concrete episode. A request to see the passage
 * does not count, and neither does the episode itself.
 */
export function episodeFollowUps(userTexts: string[]): number {
  let seenEpisode = false;
  let followUps = 0;
  for (const text of userTexts) {
    const trimmed = text.trim();
    if (trimmed.length < 2 || asksToSeePassage(trimmed)) continue;
    if (!seenEpisode) {
      if (hasConcreteSituation([trimmed])) seenEpisode = true;
      continue;
    }
    followUps += 1;
  }
  return followUps;
}

/** A filled ingredient counts only when they actually said the span. */
export function sanitizeIngredients(proposed: Ingredient[], userTexts: string[]): Ingredient[] {
  const transcript = userTexts.join("\n").toLowerCase();
  const cleaned = proposed.slice(0, 5).map((item) => {
    const span = item.span.trim();
    const filled = span.length >= 12 && transcript.includes(span.toLowerCase());
    const label = item.label.trim().slice(0, 80);
    return {
      label: label.length > 0 ? label : "their situation",
      state: filled ? ("filled" as const) : ("open" as const),
      span: filled ? span : "",
    };
  });
  const defaults = ["what their week is full of", "who is in the picture", "what they want from this stretch"];
  for (const label of defaults) {
    if (cleaned.length >= 3) break;
    cleaned.push({ label, state: "open", span: "" });
  }
  return cleaned.slice(0, 5);
}

export function filledCount(ingredients: Ingredient[]): number {
  return ingredients.filter((item) => item.state === "filled").length;
}

/** First open ingredient, for the inspect dialog. */
export function openIngredient(ingredients: Ingredient[]): string | null {
  return ingredients.find((item) => item.state === "open")?.label ?? null;
}

/**
 * A short piece of durable memory that does not repeat the fact.
 * Returns null when memory is empty or every line names the fact.
 */
export function memoryHook(memoryBlock: string, fact: string): string | null {
  const banned = new Set(distinctiveFactWords(fact));
  for (const raw of memoryBlock.split("\n")) {
    let line = raw.replace(/^\s*-\s*/, "").trim();
    if (line.length === 0 || /^boundary\b/i.test(line)) continue;
    line = line.replace(/^\([^)]*\)\s*/, "").replace(/\s*\(conf\s+[0-9.]+\)\s*$/i, "").trim();
    const content = line.includes(": ") ? line.split(": ").slice(1).join(": ").trim() : line;
    if (content.length < 8) continue;
    const words = content.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
    if (words.some((word) => word.length >= 6 && banned.has(word))) continue;
    return content.split(/\s+/).slice(0, 8).join(" ");
  }
  return null;
}

/**
 * The one question this turn may ask. Memory is never pasted into it.
 * A clean plant is used. Otherwise the code line for this phase and language.
 */
export function questionForTurn(input: {
  phase: DiscoverPhase;
  plant: string | null;
  language: DiscoverLanguage;
  /** They have already spoken. A missing question stays with that, not the day. */
  continued?: boolean;
}): string {
  if (input.plant) return input.plant;
  if (input.phase === "landed") return spokenLine(input.language, "landed");
  if (!input.continued && input.phase === "join") return spokenLine(input.language, "day");
  return spokenLine(input.language, "stay");
}

/** Known lines kept only when they already appear in memory or in what they said. */
export function keepKnown(lines: string[], memoryBlock: string, userTexts: string[]): string[] {
  const hay = `${memoryBlock}\n${userTexts.join("\n")}`.toLowerCase();
  const kept: string[] = [];
  for (const line of lines) {
    const text = line.trim();
    if (text.length < 8 || text.length > 160) continue;
    if (!hay.includes(text.toLowerCase())) continue;
    kept.push(text);
    if (kept.length >= 6) break;
  }
  return kept;
}
