/**
 * prompt@hyde:v1 (docs/07, conditional HyDE). The loop runs this ONLY on
 * hop 1 when the keyword channels came back empty while dense found
 * something (docs/04: conditional, never default).
 */

export const HYDE_PROMPT_VERSION = "prompt@hyde:v1";

export function buildHydeSystem(): string {
  return `You are part of Mentor, a private advisor system. Ground every statement in the provided passages. Never invent page numbers, lines, or quotes. If the passages do not cover something, say so.
You write one short corpus-style passage for retrieval. You do not answer the user.`;
}

export function buildHydePrompt(query: string, mentor: string | null): string {
  return `Write a 3-5 sentence paragraph that would be the ideal passage in ${
    mentor ?? "a mentor"
  }'s voice answering: ${query}. Do not answer the user; imitate the corpus style so its vocabulary can be retrieved.`;
}
