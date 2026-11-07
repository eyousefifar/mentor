/**
 * Client-side span location using the same normalization contract as the
 * quote verifier (ANCHOR invariant 1): casefold, collapsed whitespace,
 * straightened quotes. A quote is only highlighted when its normalized form
 * is a substring of the normalized passage; token overlap never counts.
 */

const SQUASH: Record<string, string> = {
  "\u2018": "'",
  "\u2019": "'",
  "\u201a": "'",
  "\u201b": "'",
  "\u201c": '"',
  "\u201d": '"',
  "\u201e": '"',
};

function straightenChar(ch: string): string {
  return SQUASH[ch] ?? ch;
}

interface Normalized {
  /** normalized text, one char per entry of the index map */
  text: string;
  /** map[i] = raw index in the original string for normalized char i */
  map: number[];
}

function normalizeWithMap(raw: string): Normalized {
  let text = "";
  const map: number[] = [];
  let inSpace = true;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = straightenChar(raw[i] as string);
    if (/\s/.test(ch)) {
      if (inSpace) continue;
      text += " ";
      map.push(i);
      inSpace = true;
      continue;
    }
    inSpace = false;
    // casefold via toLowerCase; keep the raw start index for the span
    const folded = ch.toLowerCase();
    for (const part of folded) {
      text += part;
      map.push(i);
    }
  }
  return { text: text.trimEnd(), map: map.slice(0, text.length) };
}

export function normalizeText(raw: string): string {
  return normalizeWithMap(raw).text;
}

export interface HighlightSpan {
  start: number;
  end: number;
}

/**
 * Locate `quote` inside `passageText`. Returns the raw-string span to wrap,
 * or null when the normalized quote is not a substring of the normalized
 * passage (the verifier would have dropped the quote; belt and suspenders).
 */
export function locateQuote(passageText: string, quote: string): HighlightSpan | null {
  const needle = normalizeText(quote);
  if (needle.length === 0) return null;

  const exact = passageText.indexOf(quote);
  if (exact !== -1) {
    return { start: exact, end: exact + quote.length };
  }

  const { text, map } = normalizeWithMap(passageText);
  const at = text.indexOf(needle);
  if (at === -1) return null;

  const start = map[at];
  const endChar = map[at + needle.length - 1];
  if (start === undefined || endChar === undefined) return null;
  return { start, end: endChar + 1 };
}
