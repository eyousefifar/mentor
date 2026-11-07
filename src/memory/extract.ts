import type { DbHandle } from "../db/client";
import { chatComplete, type ProviderMode } from "../providers";
import {
  MEMORY_EXTRACT_PROMPT_VERSION,
  buildMemoryExtractPrompt,
  buildMemoryExtractSystem,
  type MemoryTailMessage,
} from "../prompts/memory-extract";
import { classifyBullets, extractBulletLines } from "./classify";
import type { CandidateFact } from "./types";

/**
 * docs/05 Extract stage: one local-small-model call per exchange tail,
 * free-form bullets, deterministic classification afterwards. No facts are
 * invented here: unparseable prose and the explicit no-facts marker drop
 * out, and callers decide what to do with an empty candidate list.
 */

export interface ExtractResult {
  candidates: CandidateFact[];
  usageIn: number;
  usageOut: number;
  runId: string;
  raw: string;
}

export async function extractCandidates(
  handle: DbHandle,
  opts: {
    tail: MemoryTailMessage[];
    messageId?: string | null;
    providers?: ProviderMode;
    now?: Date;
  },
): Promise<ExtractResult> {
  const now = opts.now ?? new Date();
  const result = await chatComplete({
    db: handle,
    taskClass: "memory_extract",
    promptVersion: MEMORY_EXTRACT_PROMPT_VERSION,
    system: buildMemoryExtractSystem(),
    prompt: buildMemoryExtractPrompt(opts.tail),
    messageId: opts.messageId ?? null,
    stage: "memory_extract",
    temperature: 0.2,
    providers: opts.providers,
  });
  const candidates = classifyBullets(extractBulletLines(result.text), now);
  return {
    candidates,
    usageIn: result.usage.inputTokens,
    usageOut: result.usage.outputTokens,
    runId: result.runId,
    raw: result.text,
  };
}
