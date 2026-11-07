/**
 * prompt@memory-extract:v1 (docs/07, after each exchange). Free-form bullet
 * output on purpose (memory-nexus fact-write pattern): the parse and the
 * classification into typed candidate facts is deterministic code in
 * src/memory/classify.ts, never the model.
 */

export const MEMORY_EXTRACT_PROMPT_VERSION = "prompt@memory-extract:v1";

/** One conversation message in the extraction tail. */
export interface MemoryTailMessage {
  role: string;
  content: string;
}

const MESSAGE_CHARS = 400;

function clip(text: string, maxChars: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= maxChars ? flat : `${flat.slice(0, maxChars)}...`;
}

export function formatTailMessages(messages: MemoryTailMessage[]): string {
  if (messages.length === 0) return "(empty conversation)";
  return messages
    .map((message) => `${message.role.toUpperCase()}: ${clip(message.content, MESSAGE_CHARS)}`)
    .join("\n");
}

export function buildMemoryExtractSystem(): string {
  return `You are part of Mentor, a private advisor system. Ground every statement in the provided passages. Never invent page numbers, lines, or quotes. If the passages do not cover something, say so.
You extract durable facts about the user for a long-term memory system. You never invent facts.`;
}

export function buildMemoryExtractPrompt(messages: MemoryTailMessage[]): string {
  return `You extract durable facts about the user from a conversation for a long-term memory system.

CONVERSATION TAIL:
${formatTailMessages(messages)}

Output free-form, one fact per line, starting with "- ". Closed world: only facts explicitly stated or directly implied. Prefer durable facts: identity, preferences, relationships, job, goals, boundaries, coping patterns. Nothing transient. Preserve the stated subject (a named person is not automatically the user). Include numbers and dates when stated. If nothing durable: output exactly "- No durable facts to retain."`;
}
