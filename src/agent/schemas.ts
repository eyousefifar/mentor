import { z } from "zod";
import { SOURCE_KINDS } from "../ingest/types";

/**
 * Model-output contracts for the advisor (docs/04). Zod validates every
 * model boundary; the agent code (not the model) owns budgets, modes, and
 * quote acceptance (ANCHOR invariant 1).
 */

export const sourceKindFilter = z.enum(SOURCE_KINDS).nullable();

export const rewriteOutputSchema = z.object({
  facets: z.object({
    conflict_type: z.string().nullable(),
    emotional_state: z.string().nullable(),
    stakeholders: z.string().nullable(),
    user_goal: z.string().nullable(),
  }),
  subqueries: z.array(z.string().min(1)).min(2).max(4),
  filters: z.object({
    mentor: z.string().nullable(),
    kind: sourceKindFilter,
  }),
});

export type RewriteOutput = z.infer<typeof rewriteOutputSchema>;

export const judgeOutputSchema = z.object({
  sufficient: z.boolean(),
  gaps: z.array(z.string().min(1)).max(10).default([]),
  page_reads: z
    .array(
      z.object({
        source_id: z.string().min(1),
        page: z.number().int().min(1),
      }),
    )
    .max(2)
    .default([]),
  reason: z.string().min(1),
});

export type JudgeOutput = z.infer<typeof judgeOutputSchema>;

export const translateOutputSchema = z.object({
  translation: z.string().min(1),
});

export type TranslateOutput = z.infer<typeof translateOutputSchema>;

/** One model-quoted span; verification happens against passage rows only. */
export const modelQuoteSchema = z.object({
  text: z.string().min(1),
  source_id: z.string().nullable().default(null),
  page: z.number().int().min(1).nullable().default(null),
  line: z.number().int().min(1).nullable().default(null),
});

export const synthesisAnswerSchema = z.object({
  protocol_state: z.enum(["assess", "de-escalate", "options", "decide"]),
  emotional_read: z.string().min(1),
  situation_map: z.record(z.string(), z.string()),
  perspectives: z
    .array(
      z.object({
        mentor: z.string().min(1),
        stance: z.string().min(1),
        confidence: z.number().min(0).max(1),
        quotes: z.array(modelQuoteSchema).max(6).default([]),
        principles: z.array(z.string().min(1)).max(6).default([]),
        caveats: z.array(z.string().min(1)).max(6).default([]),
      }),
    )
    .max(8)
    .default([]),
  disagreements: z.array(z.string().min(1)).max(6).default([]),
  options: z
    .array(
      z.object({
        label: z.string().min(1),
        basis: z
          .array(
            z.object({
              mentor: z.string().min(1),
              locator: z.string().min(1),
            }),
          )
          .max(4)
          .default([]),
        tradeoffs: z.string().min(1),
      }),
    )
    .max(4)
    .default([]),
  socratic_question: z.string().min(1),
  memory_writes: z
    .array(
      z.object({
        type: z.enum([
          "identity",
          "preference",
          "relationship",
          "goal",
          "event",
          "coping_pattern",
          "boundary",
        ]),
        content: z.string().min(1),
      }),
    )
    .max(6)
    .default([]),
  meta: z.object({
    mode: z.enum(["grounded", "partial", "outside"]),
    confidence: z.number().min(0).max(1),
    // Code-owned honesty fields (docs/09 Phase 8 provider-outage behavior):
    // which provider actually served the answer and whether the synthesis
    // chain fell back off its primary head. enforceAnswer always overwrites
    // both from the provider result; model-emitted values are never used.
    provider: z.enum(["llamacpp", "zai", "avalai", "mock", "none"]).optional(),
    degraded: z.boolean().optional(),
  }),
});

export type SynthesisAnswer = z.infer<typeof synthesisAnswerSchema>;

/** Strict quote-repair retry (docs/04 quote verification). */
export const quoteRepairSchema = z.object({
  quotes: z
    .array(
      z.object({
        perspective: z.number().int().min(0),
        text: z.string().min(1),
      }),
    )
    .max(8)
    .default([]),
});

export type QuoteRepairOutput = z.infer<typeof quoteRepairSchema>;
