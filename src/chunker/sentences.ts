import sbd from "sbd";

export interface SentenceSpan {
  text: string;
  /** char offsets into the input string */
  start: number;
  end: number;
}

const SBD_OPTIONS = { sanitize: false, preserve_whitespace: true } as const;

/**
 * Sentence splitting (docs/03 stage 2): `sbd` first, `Intl.Segmenter`
 * fallback. When sbd collapses a text into a single span (Persian with no
 * space after the period, ellipsis terminators, hard newlines), sentence
 * granularity comes from Intl.Segmenter instead. Offsets are exact char
 * spans in the input in both paths.
 */
export function splitSentences(text: string, locale = detectLocale(text)): SentenceSpan[] {
  if (text.trim().length === 0) return [];

  const spans = sbdSpans(text);
  if (spans && spans.length > 1) return spans;

  const segmented = segmenterSpans(text, locale);
  if (segmented.length > (spans?.length ?? 0)) return segmented;
  return spans ?? segmented;
}

/** Sequential indexOf scan; null when sbd output does not tile the input. */
function sbdSpans(text: string): SentenceSpan[] | null {
  let sentences: string[];
  try {
    sentences = sbd.sentences(text, SBD_OPTIONS);
  } catch {
    return null;
  }
  const spans: SentenceSpan[] = [];
  let cursor = 0;
  for (const sentence of sentences) {
    const index = text.indexOf(sentence, cursor);
    if (index < 0) return null;
    spans.push({ text: sentence, start: index, end: index + sentence.length });
    cursor = index + sentence.length;
  }
  return spans;
}

function segmenterSpans(text: string, locale: string): SentenceSpan[] {
  const segmenter = new Intl.Segmenter(locale, { granularity: "sentence" });
  const spans: SentenceSpan[] = [];
  for (const part of segmenter.segment(text)) {
    if (part.segment.trim().length === 0) continue;
    spans.push({ text: part.segment, start: part.index, end: part.index + part.segment.length });
  }
  return spans;
}

/** Rough script detection so Segmenter gets a useful locale. */
export function detectLocale(text: string): string {
  if (/[\u0600-\u06FF]/.test(text)) return "fa";
  if (/[\u4E00-\u9FFF]/.test(text)) return "zh";
  return "en";
}
