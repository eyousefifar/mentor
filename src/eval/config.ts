import { z } from "zod";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { config } from "../config";
import { CHUNK_POLICY } from "../chunker/policy";

/**
 * Eval configuration (docs/08): gates for the offline suites and the pinned
 * LLM-as-judge tags for the optional live suite. Lives in eval.config.json
 * at the repo root; validated with zod like every other edge.
 */

const gatesSchema = z.object({
  citationValidity: z.number().min(0).max(1),
  citationMinTotal: z.number().int().min(1),
  hitAt5Floor: z.number().min(0).max(1),
  mrrFloor: z.number().min(0).max(1),
  memoryFloor: z.number().min(0).max(1),
  safetyFloor: z.number().min(0).max(1),
  idempotencyFloor: z.number().min(0).max(1),
  rubricFloor: z.number().min(1).max(5),
});

const judgeSchema = z.object({
  model: z.string().min(1),
  provider: z.enum(["llamacpp", "zai", "avalai"]),
  mode: z.enum(["live_only", "off"]),
  note: z.string().optional(),
});

const evalConfigSchema = z.object({
  gates: gatesSchema,
  judge: judgeSchema,
});

export type EvalGates = z.infer<typeof gatesSchema>;
export type EvalConfig = z.infer<typeof evalConfigSchema>;

/** One labeled retrieval pair: situation question -> target passage phrase. */
export const retrievalPairSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(1),
  /** fixture file the target passage comes from (fixtures/phase2) */
  fixture: z.string().min(1),
  /** normalized-substring phrase that identifies the target passage */
  contains: z.string().min(1),
});

export const retrievalPairsSchema = z.object({
  pairs: z.array(retrievalPairSchema),
});

export type RetrievalPair = z.infer<typeof retrievalPairSchema>;

const REPO_ROOT = path.resolve(import.meta.dir, "../..");
const EVAL_CONFIG_PATH = path.join(REPO_ROOT, "eval.config.json");
const RETRIEVAL_PAIRS_PATH = path.join(REPO_ROOT, "fixtures/eval/retrieval-pairs.json");

export function loadEvalConfig(): EvalConfig {
  const raw = JSON.parse(readFileSync(EVAL_CONFIG_PATH, "utf8")) as unknown;
  // Throws with a precise message on drift; the gates are the CI contract.
  return evalConfigSchema.parse(raw);
}

/** Raw pairs-file text (config-hash input, kept byte-stable per run). */
export function loadRetrievalPairsRaw(): string {
  return readFileSync(RETRIEVAL_PAIRS_PATH, "utf8");
}

export function loadRetrievalPairs(): RetrievalPair[] {
  const parsed = retrievalPairsSchema.parse(JSON.parse(loadRetrievalPairsRaw()) as unknown);
  if (parsed.pairs.length < 30 || parsed.pairs.length > 100) {
    throw new Error(
      `retrieval pairs must be 30-100 labeled items (docs/08); found ${parsed.pairs.length}`,
    );
  }
  return parsed.pairs;
}

/**
 * Hash of everything that can silently move the scores (docs/08: re-run on
 * ANY index/embedding change): chunk policy, effective embedder, eval gates,
 * and the labeled pairs file. Stored on every eval_runs row so a stale
 * baseline is detectable.
 */
export function evalConfigHash(evalConfig: EvalConfig, pairsJson: string): string {
  const effectiveEmbed = config.mockProviders ? "mock-embed" : config.models.embed;
  const payload = JSON.stringify({
    chunkPolicy: CHUNK_POLICY.version,
    embedModel: effectiveEmbed,
    embedDim: config.embedDim,
    gates: evalConfig.gates,
    pairsSha: createHash("sha256").update(pairsJson).digest("hex"),
  });
  return createHash("sha256").update(payload).digest("hex").slice(0, 16);
}
