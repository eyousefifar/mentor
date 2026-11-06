/**
 * prompt@judge:v1 (docs/07, sufficiency rubric). The rubric is scored by
 * the model per docs/04; the loop code enforces budgets, loop detection,
 * and the final mode, never the model.
 */

export const JUDGE_PROMPT_VERSION = "prompt@judge:v1";

export function buildJudgeSystem(): string {
  return `You are part of Mentor, a private advisor system. Ground every statement in the provided passages. Never invent page numbers, lines, or quotes. If the passages do not cover something, say so.
You judge whether retrieved evidence is sufficient to answer the user's situation. You do not answer it.`;
}

export interface JudgeFacetsInput {
  conflict_type: string | null;
  emotional_state: string | null;
  stakeholders: string | null;
  user_goal: string | null;
}

export function buildJudgePrompt(
  facets: JudgeFacetsInput,
  candidateBlock: string,
): string {
  const facetLines = Object.entries(facets)
    .map(([key, value]) => `- ${key}: ${value ?? "(absent)"}`)
    .join("\n");
  return `QUESTION FACETS:
${facetLines}

CANDIDATES (passages + KNUs with locators):
${candidateBlock}

Score each facet 0-2 on: coverage, specificity, source_fit, citation_integrity, disagreement_flagged.
Verdict JSON: {sufficient, gaps: string[], page_reads: [{source_id, page}], reason}
- page_reads ONLY when a named locator's full page is genuinely needed; max 2.
- sufficient=true only if every facet >=1 and mean >=1.5.`;
}
