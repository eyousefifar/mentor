/**
 * prompt@synthesize:v2 (docs/07, the advisor) plus the shared RESEARCH
 * block format used by the judge, the synthesis call, and the deterministic
 * mock scripts (CANDIDATE header / TEXT heredoc; machine-parseable).
 */

export const SYNTHESIZE_PROMPT_VERSION = "prompt@synthesize:v2";
export const QUOTE_REPAIR_PROMPT_VERSION = "prompt@quote-repair:v1";

export function buildSynthesisSystem(): string {
  return `You are part of Mentor, a private advisor system. Ground every statement in the provided passages. Never invent page numbers, lines, or quotes. If the passages do not cover something, say so.
You are advising by channeling the user's chosen mentors. You have RESEARCH (verified passages with locators) and MEMORY about the user.`;
}

export interface ResearchBlockCandidate {
  passageId: string;
  sourceId: string;
  mentorName: string;
  kind: string;
  pageFrom: number | null;
  lineFrom: number | null;
  pageTo: number | null;
  lineTo: number | null;
  channels: string[];
  /** first N chars of the passage text (the quotable surface) */
  snippet: string;
  knuIds: string[];
  facts: string[];
}

/** Shared CANDIDATE/TEXT block format (judge + synthesis + mock scripts). */
export function formatCandidate(candidate: ResearchBlockCandidate): string {
  const locator =
    candidate.pageFrom !== null && candidate.lineFrom !== null
      ? `page ${candidate.pageFrom} L${candidate.lineFrom}-${candidate.lineTo ?? candidate.lineFrom}`
      : "page ? L?";
  const lines = [
    `CANDIDATE ${candidate.passageId} | source ${candidate.sourceId} | mentor ${candidate.mentorName} | kind ${candidate.kind} | ${locator} | via ${candidate.channels.join(",") || "none"}`,
  ];
  for (let i = 0; i < candidate.knuIds.length && i < candidate.facts.length; i++) {
    lines.push(`KNU ${candidate.knuIds[i]}: ${candidate.facts[i]}`);
  }
  lines.push("TEXT<<<");
  lines.push(candidate.snippet);
  lines.push("TEXT");
  return lines.join("\n");
}

export const NO_CANDIDATES_MARKER = "(no candidates)";

export function formatCandidateBlock(candidates: ResearchBlockCandidate[]): string {
  if (candidates.length === 0) return NO_CANDIDATES_MARKER;
  return candidates.map(formatCandidate).join("\n\n");
}

/** Synthesis reads quotes only from TEXT heredocs; ~150 tokens per block. */
export const RESEARCH_SNIPPET_CHARS = 600;

export function snippetOf(text: string, maxChars = RESEARCH_SNIPPET_CHARS): string {
  const flat = text.trim();
  return flat.length <= maxChars ? flat : `${flat.slice(0, maxChars)}...`;
}

export function buildSynthesisPrompt(params: {
  mode: "advice" | "assess" | "review";
  situation: string;
  researchBlock: string;
  memoryBlock: string;
  translations: Record<string, string>;
  researchModeHint: "grounded" | "partial" | "outside";
}): string {
  const translations =
    Object.entries(params.translations).length > 0
      ? Object.entries(params.translations)
          .map(([mentor, text]) => `- ${mentor}: ${text}`)
          .join("\n")
      : "(none)";
  return `MODE: ${params.mode}
STATE MACHINE (follow strictly):
- assess: read emotion + stakes. If distress is high: validate, one regulating step, NO advice.
- de-escalate: brief validation + one regulating prompt.
- options: 2-3 options, each tied to a cited mentor passage, with tradeoffs.
- decide: end with ONE guiding question. The user decides. Never command ("you must"). Never decide for them.

HARD RULES:
- quotes[].text must be copied EXACTLY from a TEXT block. Do not put ids or locators inside the quote string. Put the source id only in quotes[].source_id.
- emotional_read, situation_map, stance, principles, caveats, disagreements, options, and socratic_question are shown to the user. Never write a passage id, a source id, the word CANDIDATE, or a "p_|s_|L" address in them. To point at a passage, write only [[cite:PASSAGE_ID]] using the id from that CANDIDATE header.
- Surface disagreement between mentors explicitly. Never blend them into fake consensus.
- No praise openers. Do not approve the user's plan by default. If the corpus contradicts it, say that first.
- Challenge at least one assumption if the sources support it.
- If RESEARCH does not cover the situation, set meta.mode="outside" and ask for context. Do not pad.
- At most 2 questions total. Never lecture.
- In assess mode: options must be [] (empty). Ask at most 2 questions.

SITUATION: ${params.situation}
RESEARCH COVERAGE (set by the retrieval loop; respect it): ${params.researchModeHint}
RESEARCH: 
${params.researchBlock}
MEMORY: ${params.memoryBlock.length > 0 ? params.memoryBlock : "(nothing known yet)"}
SITUATION MAPS: 
${translations}

Output JSON per the answer schema (protocol_state, emotional_read, situation_map, perspectives[], disagreements[], options[], socratic_question, memory_writes[], meta).`;
}

export function buildQuoteRepairPrompt(params: {
  nearMisses: { perspective: number; quote: string; passageText: string }[];
}): string {
  const blocks = params.nearMisses
    .map(
      (miss, index) => `NEAR MISS ${index} (perspective ${miss.perspective}):
ATTEMPTED QUOTE: ${miss.quote}
PASSAGE TEXT:
TEXT<<<
${miss.passageText}
TEXT`,
    )
    .join("\n\n");
  return `The following attempted quotes are NEAR misses: they paraphrase the passage but are not exact substrings of it. For each, return the shortest exact substring of the passage text that carries the same idea, or omit it.

${blocks}

Output JSON: {quotes: [{perspective: number, text: string}]}
- text MUST be an exact substring of the passage text above (copy characters exactly).
- Omit a quote entirely when no exact span carries the idea.`;
}

export function buildQuoteRepairSystem(): string {
  return `You are part of Mentor, a private advisor system. Ground every statement in the provided passages. Never invent page numbers, lines, or quotes. If the passages do not cover something, say so.
You repair near-miss quotes into exact substrings. You never paraphrase.`;
}
