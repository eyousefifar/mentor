import { z } from "zod";
import type { MemoryFactRow, MemoryFactType, MemoryOp } from "../db/repositories/memory-facts";

/**
 * docs/05 pipeline shapes. The model proposes (free-form bullets, decide
 * lines, reflection JSON); every op below is executed by deterministic code.
 */

/** A classified extract bullet, ready for the decide stage. */
export interface CandidateFact {
  /** original bullet text, verbatim (audit payload) */
  raw: string;
  type: MemoryFactType | string;
  subject: string;
  predicate: string;
  content: string;
  confidence: number;
  validFrom: string | null;
  validUntil: string | null;
  decayClass: "none" | "slow" | "temporary";
  /** ids of same-batch candidates merged into this one (dedup provenance) */
  mergedFrom: string[];
}

/** One parsed model decision, before deterministic enforcement. */
export interface ParsedDecision {
  candidateIndex: number; // 1-based
  action: MemoryOp | string;
  targetId: string | null;
  reason: string;
}

/** A decision after code enforcement (coercions recorded). */
export interface OpDecision {
  candidate: CandidateFact;
  action: MemoryOp;
  targetId: string | null;
  reason: string;
  /** set when code overrode the model's proposed action */
  coerced: string | null;
}

export interface AppliedOp {
  op: MemoryOp;
  factId: string;
  reason: string;
  coerced: string | null;
}

/** prompt@reflect:v1 output contract (zod at the model boundary). */
export const reflectionOutputSchema = z.object({
  digest: z.array(z.string().min(1)).max(12).default([]),
  patterns: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        description: z.string().max(500).default(""),
        memberFactIds: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  consolidation: z
    .object({
      merges: z
        .array(
          z.object({
            keepId: z.string().min(1),
            dropId: z.string().min(1),
            reason: z.string().max(300).default(""),
          }),
        )
        .default([]),
      contradictions: z
        .array(
          z.object({
            keepId: z.string().min(1),
            dropId: z.string().min(1),
            resolution: z.string().max(300).default(""),
          }),
        )
        .default([]),
      promote: z
        .array(
          z.object({
            name: z.string().max(120).default(""),
            bullet: z.string().min(1).max(300),
            memberFactIds: z.array(z.string()).default([]),
          }),
        )
        .default([]),
    })
    .default({ merges: [], contradictions: [], promote: [] }),
  decay: z
    .object({ archiveFactIds: z.array(z.string()).default([]) })
    .default({ archiveFactIds: [] }),
});

export type ReflectionOutput = z.infer<typeof reflectionOutputSchema>;

/** Injection block result (docs/05 hard budget ~600 tokens). */
export interface MemoryBlockResult {
  /** exact string injected into the synthesis prompt MEMORY: slot */
  block: string;
  /** core identity/boundary lines (rewrite prompt KNOWN ABOUT USER slot) */
  core: string;
  boundaries: MemoryFactRow[];
  includedIds: string[];
  excluded: { id: string; reason: string }[];
  themeLine: string | null;
  approxTokens: number;
  /** relevance scores of considered relevant-pool facts (post boost/gate) */
  relevance: { id: string; score: number; included: boolean }[];
}
