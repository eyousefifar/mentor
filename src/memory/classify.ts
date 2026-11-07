import type { MemoryFactType } from "../db/repositories/memory-facts";
import { significantWords } from "./similarity";
import type { CandidateFact } from "./types";

/**
 * Deterministic classification of extract bullets into typed candidate
 * facts (docs/05: "models only judge content"; types, subjects, dates and
 * confidence parsing are code). Accepts the optional markers the extract
 * prompt's output may carry: "(conf 0.8)", "(from 2024-11)", "(until
 * 2025-03)", and a "(2024-11->)" or "(2024-11->2025-03)" validity prefix.
 */

const NO_FACTS_MARKER = "no durable facts to retain";

const TYPE_RULES: { type: MemoryFactType; re: RegExp }[] = [
  {
    // boundaries are hard filters, never ordinary preferences: a
    // prohibition word near an advice/discussion verb, or "boundary"
    type: "boundary",
    re: /\b(?:never|do not|don't|no more|stop)\b[^.]{0,40}?\b(?:talk|talking|discuss|discussing|bring|advise|advice|advising|mention|mentions|give)\b|\b(?:no|never) (?:advice|advising) (?:about|on|regarding)\b|\bboundar(?:y|ies)\b/i,
  },
  {
    type: "goal",
    re: /\b(goals?|wants? to|plans? to|planning to|aims? to|hopes? to|trying to|aspires? to|wants? a promotion)\b/i,
  },
  {
    type: "preference",
    re: /\b(prefer(?:s|red)?|likes?|dislikes?|loves?|hates?|wants?|enjoys?|favors?)\b/i,
  },
  {
    // the user's own behavior outranks the mentioned entity (docs/05
    // example: "avoids confronting manager" is a coping pattern)
    type: "coping_pattern",
    re: /\b(avoid|avoids|avoiding|avoids confrontation|tends? to|procrastinat(?:es|ing|e)?|pattern|habit|always|instinct|instinctively|reflexively)\b/i,
  },
  {
    type: "relationship",
    re: /\b(manager|partner|spouse|wife|husband|girlfriend|boyfriend|fianc[ée]e?|friend|colleague|coworker|boss|team|mother|father|mom|dad|brother|sister|son|daughter|child|children|therapist|mentor|mentor's?)\b/i,
  },
  {
    type: "event",
    re: /\b(conflict|argument|fight|fight|dispute|meeting|conversation|incident|happened|occurred|yesterday|last (week|month|year)|dealing with)\b|\d{4}-\d{2}/,
  },
  {
    type: "identity",
    re: /\b(is a|is an|works? as|role|job|career|lives? in|years old|stud(y|ies|ying)|values|identity|engineer|designer|teacher|student|founder)\b/i,
  },
];

const DECAY_BY_TYPE: Record<string, "none" | "slow" | "temporary"> = {
  identity: "none",
  preference: "slow",
  relationship: "none",
  goal: "none",
  event: "none",
  coping_pattern: "slow",
  boundary: "none",
};

export function toIsoOrNull(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const text = raw.trim();
  if (text.length === 0 || text === "-") return null;
  const parsed = Date.parse(text);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString();
}

interface ParsedBullet {
  content: string;
  confidence: number | null;
  validFrom: string | null;
  validUntil: string | null;
}

function parseMarkers(rawLine: string): ParsedBullet {
  let text = rawLine.trim();
  let confidence: number | null = null;
  let validFrom: string | null = null;
  let validUntil: string | null = null;

  // (conf 0.8) / (confidence 0.8)
  const confMatch = text.match(/\((?:conf(?:idence)?)\s*[:=]?\s*(\d(?:\.\d+)?)\s*\)/i);
  if (confMatch) {
    confidence = Number(confMatch[1]);
    text = text.replace(confMatch[0], "");
  }
  // (from 2024-11) / (since 2024-11)
  const fromMatch = text.match(/\((?:from|since)\s+([^)]+)\)/i);
  if (fromMatch) {
    validFrom = toIsoOrNull(fromMatch[1]);
    text = text.replace(fromMatch[0], "");
  }
  // (until 2025-03) / (through 2025-03) / (ttl 30d)
  const untilMatch = text.match(/\((?:until|through|expires?)\s+([^)]+)\)/i);
  if (untilMatch) {
    validUntil = toIsoOrNull(untilMatch[1]);
    text = text.replace(untilMatch[0], "");
  }
  // (2024-11->) or (2024-11->2025-03) prefix
  const rangeMatch = text.match(/^\s*\(([^()\s]+)\s*->\s*([^()\s]*)\)\s*/);
  if (rangeMatch) {
    validFrom = validFrom ?? toIsoOrNull(rangeMatch[1]);
    if (rangeMatch[2]) validUntil = validUntil ?? toIsoOrNull(rangeMatch[2]);
    text = text.replace(rangeMatch[0], "");
  }
  return {
    content: text
      .replace(/\s+/g, " ")
      .trim()
      .replace(/[.!?]+$/, ""),
    confidence,
    validFrom,
    validUntil,
  };
}

/** "my manager" -> manager; "our team" -> team; else the named subject; else user. */
export function subjectOf(text: string): string {
  const possessive = text.match(/\b(?:my|our)\s+([a-z][a-z'-]{2,20})\b/i);
  if (possessive) return possessive[1].toLowerCase();
  const named = text.match(/\b(?:user|user's)\s+([a-z][a-z'-]{2,20})\b/i);
  if (
    named &&
    ![
      "is",
      "was",
      "prefers",
      "prefers",
      "faced",
      "dealing",
      "wants",
      "plans",
      "avoids",
      "feels",
      "thinks",
    ].includes(named[1].toLowerCase())
  ) {
    return named[1].toLowerCase();
  }
  return "user";
}

/** "conflict style: avoids confronting" -> "conflict style"; else first words. */
export function predicateOf(content: string): string {
  const labeled = content.match(/^([\p{L}][\p{L}\s'-]{1,38}):\s+\S/iu);
  if (labeled && !/\d/.test(labeled[1])) {
    return labeled[1].trim().toLowerCase();
  }
  const words = significantWords(content, 3);
  return words.length > 0 ? words.join(" ") : content.slice(0, 24).toLowerCase();
}

export function classifyType(content: string): MemoryFactType {
  for (const rule of TYPE_RULES) {
    if (rule.re.test(content)) return rule.type;
  }
  return "identity";
}

const DEFAULT_CONFIDENCE = 0.75;

/**
 * One extract bullet -> typed candidate fact. Unparseable lines return
 * null (they are dropped, never invented into facts).
 */
export function classifyBullet(rawLine: string, now: Date): CandidateFact | null {
  const stripped = rawLine.replace(/^\s*[-*\u2022]\s*/, "").trim();
  if (stripped.length === 0) return null;
  if (stripped.toLowerCase().includes(NO_FACTS_MARKER)) return null;
  const parsed = parseMarkers(stripped);
  if (parsed.content.length < 4) return null;
  const type = classifyType(parsed.content);
  const subject = subjectOf(parsed.content);
  return {
    raw: stripped,
    type,
    subject,
    predicate: predicateOf(parsed.content),
    content: parsed.content,
    confidence: parsed.confidence ?? DEFAULT_CONFIDENCE,
    validFrom: parsed.validFrom ?? now.toISOString(),
    validUntil: parsed.validUntil,
    decayClass: parsed.validUntil ? "temporary" : (DECAY_BY_TYPE[type] ?? "none"),
    mergedFrom: [],
  };
}

export function classifyBullets(lines: string[], now: Date): CandidateFact[] {
  const candidates: CandidateFact[] = [];
  for (const line of lines) {
    // strict bullet form: prose lines are dropped, never invented into facts
    if (!/^\s*[-*\u2022]\s+/.test(line)) continue;
    const candidate = classifyBullet(line, now);
    if (candidate) candidates.push(candidate);
  }
  return candidates;
}

/** Bullets are "- ..." lines; anything else in the model output is prose. */
export function extractBulletLines(modelText: string): string[] {
  return modelText
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[-*\u2022]\s+/.test(line) && !line.toLowerCase().includes(NO_FACTS_MARKER));
}
