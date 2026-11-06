import { createHash } from "node:crypto";
import type { DbHandle } from "../db/client";
import { normalizeForMatch } from "../chunker/normalize";
import { getCachedRewrite, putCachedRewrite } from "../db/repositories/rewrite-cache";
import { chatStructured, type ProviderMode } from "../providers";
import { REWRITE_PROMPT_VERSION, buildRewritePrompt, buildRewriteSystem } from "../prompts/rewrite";
import { rewriteOutputSchema, type RewriteOutput } from "./schemas";

/**
 * Query rewrite (docs/04): facets + 2-4 subqueries + filters, cached under
 * the normalized query hash for 7 days (cache hits skip the model).
 */

export interface RewriteResult extends RewriteOutput {
  cacheHit: boolean;
  usageIn: number;
  usageOut: number;
  runId: string | null;
}

function cacheKey(content: string): string {
  return createHash("sha256").update(normalizeForMatch(content)).digest("hex");
}

export async function rewriteQuery(
  handle: DbHandle,
  opts: {
    content: string;
    memoryCore: string;
    messageId?: string | null;
    providers?: ProviderMode;
  },
): Promise<RewriteResult> {
  const key = cacheKey(opts.content);
  const cached = getCachedRewrite(handle, key);
  if (cached) {
    return { ...cached, cacheHit: true, usageIn: 0, usageOut: 0, runId: null };
  }

  const result = await chatStructured<RewriteOutput>({
    db: handle,
    taskClass: "retrieval_decisions",
    promptVersion: REWRITE_PROMPT_VERSION,
    system: buildRewriteSystem(),
    prompt: buildRewritePrompt(opts.content, opts.memoryCore),
    messageId: opts.messageId ?? null,
    stage: "rewriting",
    temperature: 0.2,
    providers: opts.providers,
    schema: rewriteOutputSchema,
  });

  putCachedRewrite(handle, key, {
    facets: result.object.facets,
    subqueries: result.object.subqueries,
    filters: result.object.filters,
  });
  return {
    ...result.object,
    cacheHit: false,
    usageIn: result.usage.inputTokens,
    usageOut: result.usage.outputTokens,
    runId: result.runId,
  };
}
