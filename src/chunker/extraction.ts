import { z } from "zod";

/**
 * Stage 5 output contract (docs/03): zod-validated, content only. The model
 * echoes locators but stored locators are re-derived from passage rows in
 * the write path (src/chunker/locate.ts). Escalation rubric: confidence
 * below EXTRACTION_MIN_CONFIDENCE, or a schema-invalid output, sends the
 * batch back through the cloud chain (docs/03 stage 5).
 */

export const EXTRACTION_TONES = ["directive", "cautionary", "principle", "story"] as const;
export const EXTRACTION_RELATIONS = ["supports", "contradicts", "extends"] as const;

export const extractionLocatorSchema = z.object({
  page: z.number().int().min(1),
  line_start: z.number().int().min(1),
  line_end: z.number().int().min(1),
});

export const extractionPropositionSchema = z.object({
  passage_id: z.string().min(1),
  fact: z.string().min(1),
  topics: z.array(z.string().min(1)).max(12).default([]),
  entities: z.array(z.string().min(1)).max(24).default([]),
  tone: z.enum(EXTRACTION_TONES).default("principle"),
  locators: z.array(extractionLocatorSchema).max(12).default([]),
  related: z
    .array(
      z.object({
        passage_id: z.string().min(1),
        rel: z.enum(EXTRACTION_RELATIONS),
      }),
    )
    .max(12)
    .default([]),
  confidence: z.number().min(0).max(1),
});

export const extractionOutputSchema = z.object({
  contexts: z
    .array(z.object({ passage_id: z.string().min(1), context: z.string().min(1) }))
    .max(64)
    .default([]),
  propositions: z.array(extractionPropositionSchema).max(200).default([]),
});

export type ExtractionOutput = z.infer<typeof extractionOutputSchema>;
export type ExtractionProposition = z.infer<typeof extractionPropositionSchema>;

/** docs/03 escalation rubric: below this, the batch escalates to cloud. */
export const EXTRACTION_MIN_CONFIDENCE = 0.55;

/**
 * docs/03 escalation rubric: transcript/dialogue-heavy passages pre-empt
 * the local model. Density = quote-mark chars / chars over the batch.
 */
export const QUOTE_DENSITY_ESCALATION = 0.1;

const QUOTE_CHARS = /["\u201c\u201d\u00ab\u00bb\u201e]/g;

export function quoteDensity(text: string): number {
  if (text.length === 0) return 0;
  const quotes = text.match(QUOTE_CHARS)?.length ?? 0;
  return quotes / text.length;
}

/** Length-weighted quote density across a batch of passages. */
export function batchQuoteDensity(passages: { text: string }[]): number {
  let quotes = 0;
  let chars = 0;
  for (const passage of passages) {
    quotes += passage.text.match(QUOTE_CHARS)?.length ?? 0;
    chars += passage.text.length;
  }
  return chars === 0 ? 0 : quotes / chars;
}

export interface ExtractionAssessment {
  /**
   * true when no escalation is needed: every proposition that references a
   * known passage id carries confidence >= EXTRACTION_MIN_CONFIDENCE.
   */
  ok: boolean;
  /** propositions whose passage_id is in the batch (the only writable ones) */
  usable: ExtractionProposition[];
  /** propositions referencing passages outside this batch; dropped */
  droppedUnknown: number;
  /** usable propositions below the confidence floor */
  lowConfidence: number;
}

/**
 * Business validation over the schema-valid output: propositions must point
 * at passages of THIS batch (anything else is dropped, not escalated - the
 * scripted/mock default output for unrelated ids must not burn rounds), and
 * low confidence on in-batch propositions triggers escalation.
 */
export function assessExtraction(
  output: ExtractionOutput,
  knownPassageIds: ReadonlySet<string>,
): ExtractionAssessment {
  const usable: ExtractionProposition[] = [];
  let droppedUnknown = 0;
  let lowConfidence = 0;
  for (const proposition of output.propositions) {
    if (!knownPassageIds.has(proposition.passage_id)) {
      droppedUnknown += 1;
      continue;
    }
    if (proposition.fact.trim().length === 0) {
      droppedUnknown += 1;
      continue;
    }
    usable.push(proposition);
    if (proposition.confidence < EXTRACTION_MIN_CONFIDENCE) lowConfidence += 1;
  }
  return { ok: usable.length > 0 && lowConfidence === 0, usable, droppedUnknown, lowConfidence };
}
