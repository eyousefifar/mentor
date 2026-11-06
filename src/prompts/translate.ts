/**
 * prompt@translate:v1 (docs/07, per-mentor situation mapping). Output feeds
 * the synthesis call's situation_map; it is shown to the user as "the
 * situation, as {mentor} would see it".
 */

export const TRANSLATE_PROMPT_VERSION = "prompt@translate:v1";

export function buildTranslateSystem(): string {
  return `You are part of Mentor, a private advisor system. Ground every statement in the provided passages. Never invent page numbers, lines, or quotes. If the passages do not cover something, say so.
You translate a modern situation into one mentor's conceptual frame. You do not advise.`;
}

export interface MentorFrame {
  name: string;
  bio: string | null;
  /** top KNU keywords/entities (docs/04 per-mentor frame map) */
  topics: string[];
}

export function buildTranslatePrompt(situation: string, mentor: MentorFrame): string {
  const frame = [
    mentor.bio ? `BIO: ${mentor.bio}` : null,
    mentor.topics.length > 0 ? `TOPICS: ${mentor.topics.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join("\n");
  return `Translate the user's modern situation into ${mentor.name}'s conceptual frame.
SITUATION: ${situation}
MENTOR FRAME: ${frame.length > 0 ? frame : "(no frame recorded)"}
Return 2-3 sentences in the mentor's frame. This text will be shown to the user as "the situation, as ${mentor.name} would see it".`;
}
