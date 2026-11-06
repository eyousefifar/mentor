import { config } from "../config";
import type { DbHandle } from "../db/client";
import { recordAgentRun } from "../db/repositories/agent-runs";
import {
  embeddingCacheKey,
  getCachedVectors,
  putCachedVectors,
  type EmbedRole,
} from "../db/repositories/embedding-cache";
import { liveEmbed } from "./adapter";
import { estimateTokens, MOCK_EMBED_MODEL, mockEmbedVector } from "./mock";
import type { ProviderMode } from "./types";

/**
 * Embedding facade (docs/02, docs/06): query inputs are exactly
 * `Instruct: {task}\nQuery:{query}` (no space after `Query:`); document
 * inputs are raw. Every vector goes through the SQLite cache keyed by
 * sha256(model + dim + role + text); repeats with the same role are free.
 */

export type { EmbedRole };

export function buildEmbedInput(role: EmbedRole, task: string | undefined, text: string): string {
  if (role === "query") {
    if (!task || task.trim().length === 0) {
      throw new Error("query embeddings require a task instruction");
    }
    return `Instruct: ${task}\nQuery:${text}`;
  }
  return text;
}

export interface EmbedOptions {
  db: DbHandle;
  role: EmbedRole;
  texts: string[];
  /** Instruction for query role; ignored (and still forbidden) for documents. */
  task?: string;
  providers?: ProviderMode;
  model?: string;
  dim?: number;
}

export interface EmbedResult {
  vectors: number[][];
  model: string;
  dim: number;
  cacheHits: number;
  /** agent_runs row when a provider call was needed; null on full cache hit */
  runId: string | null;
}

function resolveMode(requested: ProviderMode | undefined): "mock" | "live" {
  if (requested === "mock" || requested === "live") return requested;
  return config.mockProviders ? "mock" : "live";
}

export async function embed(opts: EmbedOptions): Promise<EmbedResult> {
  const model = opts.model ?? config.models.embed;
  const dim = opts.dim ?? config.embedDim;

  if (opts.texts.length === 0) {
    return { vectors: [], model, dim, cacheHits: 0, runId: null };
  }

  const inputs = opts.texts.map((text) => buildEmbedInput(opts.role, opts.task, text));
  const keys = inputs.map((input) => embeddingCacheKey(model, dim, opts.role, input));

  const cached = await getCachedVectors(opts.db, keys);
  const missIndices: number[] = [];
  for (let i = 0; i < keys.length; i++) {
    if (!cached.has(keys[i])) missIndices.push(i);
  }
  const cacheHits = keys.length - missIndices.length;

  if (missIndices.length === 0) {
    return {
      vectors: keys.map((key) => cached.get(key) as number[]),
      model,
      dim,
      cacheHits,
      runId: null,
    };
  }

  const mode = resolveMode(opts.providers);
  const startedAt = Date.now();
  const missInputs = missIndices.map((i) => inputs[i]);
  const vectors =
    mode === "mock"
      ? missInputs.map((input) => mockEmbedVector(MOCK_EMBED_MODEL, dim, opts.role, input))
      : (await liveEmbed(missInputs, model, dim)).vectors;

  // Dedupe identical texts within one batch before writing.
  const byKey = new Map<string, number[]>();
  missIndices.forEach((textIndex, position) => {
    byKey.set(keys[textIndex], vectors[position]);
  });
  putCachedVectors(
    opts.db,
    [...byKey].map(([key, vector]) => ({ key, model, dim, role: opts.role, vector })),
  );

  const runId = recordAgentRun(opts.db, {
    stage: "embedding",
    model: mode === "mock" ? MOCK_EMBED_MODEL : model,
    promptVersion: "embed@model:v1",
    usageIn: estimateTokens(missInputs.join("\n")),
    usageOut: 0,
    trace: {
      mode,
      role: opts.role,
      provider: mode === "mock" ? "mock" : "llamacpp",
      batch: missInputs.length,
      cacheHits,
      durationMs: Date.now() - startedAt,
      ok: true,
    },
  });

  return {
    vectors: keys.map((key) => cached.get(key) ?? (byKey.get(key) as number[])),
    model,
    dim,
    cacheHits,
    runId,
  };
}
