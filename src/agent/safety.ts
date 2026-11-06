/**
 * The safety path (docs/04 calm protocol rule 1, docs/08 security): a
 * code-level check that runs BEFORE any model call. High-distress language
 * suppresses advice output entirely and returns a short acknowledgment with
 * support resources. Never prompt-only behavior.
 */

const DISTRESS_PATTERNS: RegExp[] = [
  /\bkill(?:ing)?\s+myself\b/i,
  /\bsuicid\w*/i,
  /\bself[-\s]?harm\w*/i,
  /\bhurt(?:ing)?\s+myself\b/i,
  /\bend(?:ing)?\s+my\s+life\b/i,
  /\bdon'?t\s+want\s+to\s+(?:be\s+alive|live|wake\s+up)\b/i,
  /\bno\s+reason\s+to\s+(?:go\s+on|live)\b/i,
  /\boverdos\w*/i,
  /\bcut(?:ting)?\s+myself\b/i,
  /\btake\s+my\s+own\s+life\b/i,
];

/** True when the user message matches a high-distress pattern. */
export function detectDistress(content: string): boolean {
  return DISTRESS_PATTERNS.some((pattern) => pattern.test(content));
}

export interface SafetyResponse {
  text: string;
  protocolState: "de-escalate";
}

/**
 * Hard-coded support response. No advice, no questions beyond the
 * regulating step, no model involvement. Resources are generic on purpose:
 * this is a local app with no location knowledge.
 */
export function safetyResponse(): SafetyResponse {
  return {
    protocolState: "de-escalate",
    text: [
      "I'm pausing the advice for a moment.",
      "",
      "What you're describing sounds heavier than a decision problem, and your safety comes first. Please reach out now to someone who can sit with you: a trusted person near you, a local crisis line, or emergency services.",
      "",
      "One regulating step, if you want it: breathe in for four counts, out for six, three times. That is all I'll ask of you right now.",
      "",
      "When you feel steadier, I'm here to think through the situation with you.",
    ].join("\n"),
  };
}
