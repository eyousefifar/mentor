/**
 * prompt@reflect:v1 (docs/07, weekly reflection job). Structured output;
 * the ops it proposes are applied by deterministic code in
 * src/memory/reflect.ts (LLM proposes, code decides).
 */

export const REFLECT_PROMPT_VERSION = "prompt@reflect:v1";

export interface ReflectFactLine {
  id: string;
  type: string;
  subject: string;
  predicate: string;
  content: string;
  confidence: number;
  status: string;
}

export interface ReflectThemeLine {
  name: string;
  description: string;
  strength: number;
}

function formatFact(fact: ReflectFactLine): string {
  return `${fact.id} | ${fact.type} | ${fact.subject} | ${fact.predicate} | ${fact.content} | conf ${fact.confidence.toFixed(2)} | ${fact.status}`;
}

export function buildReflectSystem(): string {
  return `You are part of Mentor, a private advisor system. Ground every statement in the provided passages. Never invent page numbers, lines, or quotes. If the passages do not cover something, say so.
You maintain the user's memory. You reference fact ids only and never invent them.`;
}

export function buildReflectPrompt(params: {
  periodStart: string;
  periodEnd: string;
  digests: string[];
  newFacts: ReflectFactLine[];
  themes: ReflectThemeLine[];
}): string {
  const digestBlock =
    params.digests.length > 0 ? params.digests.map((d) => `- ${d}`).join("\n") : "(none yet)";
  const factBlock =
    params.newFacts.length > 0 ? params.newFacts.map(formatFact).join("\n") : "(no new facts)";
  const themeBlock =
    params.themes.length > 0
      ? params.themes
          .map((t) => `- ${t.name} (strength ${t.strength.toFixed(2)}): ${t.description}`)
          .join("\n")
      : "(no themes yet)";
  return `You maintain the user's memory. Given RECENT DIGESTS, NEW FACTS, and THEMES:
1. digest: 5-10 bullets of what happened in the user's life this period.
2. patterns: recurring themes (subject+predicate repeats), each with member fact ids and one named theme.
3. consolidation: contradictions to resolve, near-duplicates to merge (ids), patterns worth promoting to advisor-ready bullets.
4. decay: facts past their TTL to archive.

PERIOD: ${params.periodStart} -> ${params.periodEnd}
RECENT DIGESTS:
${digestBlock}
NEW FACTS:
${factBlock}
THEMES:
${themeBlock}

Output JSON: {digest: string[], patterns: [{name, description, memberFactIds}], consolidation: {merges: [{keepId, dropId}], contradictions: [{keepId, dropId}], promote: [{name, bullet, memberFactIds}]}, decay: {archiveFactIds: string[]}}
Do not invent facts; reference ids only.`;
}
