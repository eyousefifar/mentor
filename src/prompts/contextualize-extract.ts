/**
 * prompt@contextualize-extract:v1 (docs/07, chunker stage 5). Versioned per
 * ANCHOR invariant 10; the version is stamped on every knowledge_units row
 * and every agent_runs row this prompt produces. Changing the template
 * requires a :vN bump (docs/07 version discipline).
 */

export const CONTEXTUALIZE_EXTRACT_PROMPT_VERSION = "prompt@contextualize-extract:v1";

/** docs/07 shared preamble for all Mentor prompts. */
const SHARED_PREAMBLE = `You are part of Mentor, a private advisor system. Ground every statement in the provided passages. Never invent page numbers, lines, or quotes. If the passages do not cover something, say so.`;

export interface PromptPassage {
  id: string;
  nodePath: string;
  pageFrom: number;
  lineFrom: number;
  pageTo: number;
  lineTo: number;
  /** exact slice of the source doc text for this passage */
  text: string;
  /** stage-4 sibling correlation (same source, cosine-sorted, capped at 8) */
  siblings: { passageId: string; score: number; snippet: string }[];
}

export interface ContextualizeDocContext {
  title: string;
  mentorName: string;
  /** one line per section heading path, e.g. "h1[1]/h2[1]  (pages 2-4)" */
  outlineLines: string[];
}

export function buildExtractionSystem(escalated: boolean): string {
  const retry = escalated
    ? "\nThis is a retry with a stronger cloud model: the previous output was rejected for low confidence or invalid structure. Be stricter and more literal."
    : "";
  return `${SHARED_PREAMBLE}${retry}\nYou process passages from one source and return only JSON matching the requested schema.`;
}

/** One passage block; the TEXT heredoc keeps the exact passage text intact. */
function passageBlock(passage: PromptPassage): string {
  const lines = [
    `PASSAGE ${passage.id} | ${passage.nodePath} | page ${passage.pageFrom} lines ${passage.lineFrom}-${passage.lineTo}`,
    "TEXT<<<",
    passage.text,
    "TEXT",
  ];
  if (passage.siblings.length > 0) {
    for (const sibling of passage.siblings) {
      lines.push(`SIBLING ${sibling.passageId} score=${sibling.score.toFixed(3)} ${sibling.snippet}`);
    }
  }
  return lines.join("\n");
}

export function buildExtractionPrompt(
  doc: ContextualizeDocContext,
  passages: PromptPassage[],
): string {
  return `You process passages from one source: "${doc.title}" by ${doc.mentorName}.

DOCUMENT OUTLINE (authoritative for context):
${doc.outlineLines.length > 0 ? doc.outlineLines.join("\n") : "(no headings recorded)"}

BATCH (passages in reading order):
${passages.map(passageBlock).join("\n\n")}

For EACH passage output:
1. context: 1-2 sentences situating it in the document (what section, what argument).
2. propositions: atomic, self-contained facts the source asserts there. Each proposition must stand alone without pronouns. Include:
   - topics[], entities[], tone (directive|cautionary|principle|story), confidence 0-1
   - locators: the page/line numbers of THIS passage you saw above. Copy them exactly.
   - related: other passage ids in the batch that support, contradict, or extend it.

Rules:
- propositions are claims the SOURCE makes, not your opinions.
- never merge two ideas into one proposition.
- if a passage is filler (transitions, thanks), return no propositions for it.
- output only JSON matching the schema.`;
}
