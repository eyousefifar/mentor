/**
 * prompt@memory-decide:v1 (docs/07, diff vs existing). One line per
 * candidate: "Fact N: ACTION - reason". The block formats below are the
 * machine contract shared with the deterministic mock scripts in
 * src/agent/mock-scripting.ts; changing them is a prompt version bump.
 */

export const MEMORY_DECIDE_PROMPT_VERSION = "prompt@memory-decide:v1";

export interface DecideCandidateLine {
  index: number; // 1-based
  subject: string;
  type: string;
  content: string;
  confidence: number;
  validFrom: string | null;
  validUntil: string | null;
}

export interface DecideExistingLine {
  id: string;
  content: string;
  validFrom: string | null;
  validUntil: string | null;
  status: string;
}

/** `N. subject=... | type=... | content=... | conf=... | from=... | until=...` */
export function formatDecideCandidate(candidate: DecideCandidateLine): string {
  const rest = [
    `subject=${candidate.subject}`,
    `type=${candidate.type}`,
    `content=${candidate.content}`,
    `conf=${candidate.confidence.toFixed(2)}`,
    `from=${candidate.validFrom ?? "-"}`,
    `until=${candidate.validUntil ?? "-"}`,
  ].join(" | ");
  return `${candidate.index}. ${rest}`;
}

/** `id | content | valid_from->valid_until | status` (docs/07). */
export function formatDecideExisting(fact: DecideExistingLine): string {
  const until = fact.validUntil ?? "present";
  return `${fact.id} | ${fact.content} | ${fact.validFrom ?? "?"}->${until} | ${fact.status}`;
}

export function buildMemoryDecideSystem(): string {
  return `You are part of Mentor, a private advisor system. Ground every statement in the provided passages. Never invent page numbers, lines, or quotes. If the passages do not cover something, say so.
You decide memory operations. You never invent ids that were not listed.`;
}

export function buildMemoryDecidePrompt(params: {
  candidates: DecideCandidateLine[];
  existing: DecideExistingLine[];
}): string {
  const candidateBlock =
    params.candidates.length > 0
      ? params.candidates.map(formatDecideCandidate).join("\n")
      : "(no candidates)";
  const existingBlock =
    params.existing.length > 0 ? params.existing.map(formatDecideExisting).join("\n") : "(none)";
  return `You decide memory operations for candidate facts given similar existing memories.

CANDIDATES:
${candidateBlock}
EXISTING SIMILAR:
${existingBlock}

One line per candidate: "Fact N: ACTION - reason" where ACTION is exactly ADD, UPDATE <id>, SUPERSEDE <id>, DELETE <id>, or SKIP.
- UPDATE only when same subject, scope, entity, and property; say why it is the same subject.
- Permanent replacement: SUPERSEDE + stated effective date. Time-bounded state: ADD with the dates in the reason; never UPDATE an enduring fact.
- SKIP duplicates or non-durable. DELETE only on explicit retraction. Never touch another subject's memory.`;
}
