/**
 * prompt@rewrite:v1 (docs/07, query-time rewrite). Versioned per ANCHOR
 * invariant 10; the version is stamped on every agent_runs row and on the
 * rewrite-cache entries this prompt produced.
 */

export const REWRITE_PROMPT_VERSION = "prompt@rewrite:v1";

export interface RewriteFacetsInput {
  conflict_type: string | null;
  emotional_state: string | null;
  stakeholders: string | null;
  user_goal: string | null;
}

export function buildRewriteSystem(): string {
  return `You are part of Mentor, a private advisor system. Ground every statement in the provided passages. Never invent page numbers, lines, or quotes. If the passages do not cover something, say so.
You rewrite the user's situation into retrieval queries. You do not answer it.`;
}

export function buildRewritePrompt(content: string, memoryCore: string): string {
  return `The user is facing a situation. Rewrite for retrieval, not for answering.

USER MESSAGE: ${content}
KNOWN ABOUT USER (memory): ${memoryCore.length > 0 ? memoryCore : "(nothing known yet)"}

Output JSON:
- facets: [conflict_type, emotional_state, stakeholders, user_goal] (infer; null if absent)
- subqueries: 2-4 search strings covering different facets. Include terms the user did not use.
- filters: {mentor: string|null, kind: "pdf"|"youtube"|"markdown"|"web_article"|null}`;
}
