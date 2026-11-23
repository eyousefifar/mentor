import { APICallError, generateText, Output, streamText, TypeValidationError } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { z } from "zod";
import { config } from "../config";
import { providerApiKey, providerBaseUrl, resolveAvalaiModel, resolveModel } from "./settings";
import { ProviderError, SchemaViolationError } from "./types";
import type { ChatCallOptions, ProviderName, ProviderUsage } from "./types";

/**
 * Live OpenAI-compatible adapter (docs/02): one provider class covers
 * llama.cpp, Z.AI, and AvalAI. Content-only parsing: the adapter reads
 * `message.content` via the SDK's text output and never reads
 * `reasoning_content` (Z.AI GLM thinking). Empty content is a failed call,
 * retried once (docs/02).
 */

const CHAT_TIMEOUT_MS = 120_000;
// The local MLX server embeds one batch at a time. A call still inside
// generate() keeps that lock after the client aborts, so the next attempt
// has to outlast the wait. 30s was aborting those queued batches.
const EMBED_TIMEOUT_MS = 120_000;
const MAX_ATTEMPTS = 3;
const BACKOFF_BASE_MS = 250;

/** Empty message.content (thinking-only response) is a failed call (docs/02). */
class EmptyContentError extends Error {
  constructor() {
    super("empty content from provider");
    this.name = "EmptyContentError";
  }
}

/** Deterministic failure: retrying cannot succeed (wrong dim, bad payload). */
class PermanentCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PermanentCallError";
  }
}

const providers = new Map<ProviderName, ReturnType<typeof createOpenAICompatible>>();

/** GLM-5.3-Flash always thinks. `low` is the lightest effort that API accepts. */
function zaiReasoning(provider: ProviderName): {
  providerOptions?: { zai: { reasoningEffort: "low" } };
} {
  if (provider !== "zai") return {};
  return { providerOptions: { zai: { reasoningEffort: "low" } } };
}

function getProvider(name: ProviderName) {
  let instance = providers.get(name);
  if (!instance) {
    const apiKey = providerApiKey(name);
    instance = createOpenAICompatible({
      name,
      baseURL: providerBaseUrl(name),
      ...(apiKey ? { apiKey } : {}),
      // Z.AI accepts json_schema. Without this flag the SDK sends json_object
      // and a mismatched object is stripped by zod defaults into zero facts.
      ...(name === "zai" ? { supportsStructuredOutputs: true } : {}),
    });
    providers.set(name, instance);
  }
  return instance;
}

export function resetProviderInstances(): void {
  providers.clear();
}

/** Z.AI thinking models can return empty content (docs/02): retried once. */
function isEmptyContent(text: string): boolean {
  return text.trim().length === 0;
}

function statusCodeOf(error: unknown): number | undefined {
  if (error instanceof APICallError) {
    const value = (error as { statusCode?: number }).statusCode;
    if (typeof value === "number") return value;
  }
  return undefined;
}

/** Retryable: network failures, 429, 5xx, timeouts. 4xx and dim mismatches are definitive. */
function isRetryableError(error: unknown): boolean {
  if (error instanceof PermanentCallError) return false;
  if (error instanceof TypeValidationError) return false;
  if (error instanceof ProviderError) return false;
  const status = statusCodeOf(error);
  if (status !== undefined) return status === 429 || status >= 500;
  // fetch network errors surface as TypeError ("fetch failed") or generic Errors
  return !(error instanceof ProviderError);
}

function backoffDelay(attempt: number): number {
  return BACKOFF_BASE_MS * 2 ** (attempt - 1) + Math.floor(Math.random() * 100);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface AttemptTrace {
  provider: ProviderName;
  model: string;
  attempt: number;
  durationMs: number;
  error?: string;
  retryable?: boolean;
  [key: string]: unknown;
}

interface AttemptSuccess {
  text: string;
  usage: ProviderUsage;
  finishReason: string;
  attempts: number;
  traces: AttemptTrace[];
  model: string;
}

async function resolveModelId(provider: ProviderName): Promise<string | null> {
  if (provider === "avalai" && !config.avalai.model) return resolveAvalaiModel();
  return resolveModel(provider);
}

/** Run generateText against one provider with retries. Throws ProviderError. */
export async function liveComplete(
  provider: ProviderName,
  opts: ChatCallOptions,
): Promise<AttemptSuccess> {
  const modelId = await resolveModelId(provider);
  if (!modelId) {
    throw new ProviderError(`avalai model id unresolved; skipping provider`, [
      { provider, error: "model id unresolved (set MODEL_AVALAI or fix /models)" },
    ]);
  }

  const traces: AttemptTrace[] = [];
  let emptyContentRetries = 0;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const startedAt = Date.now();
    try {
      const result = await generateText({
        model: getProvider(provider).chatModel(modelId),
        system: opts.system,
        prompt: opts.prompt,
        temperature: opts.temperature,
        maxOutputTokens: opts.maxOutputTokens,
        ...zaiReasoning(provider),
        abortSignal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
      });
      // Content-only: result.text is built from message.content text parts.
      // reasoning_content lands in result.reasoning and is never read.
      if (isEmptyContent(result.text)) {
        if (emptyContentRetries === 0) {
          emptyContentRetries++;
          traces.push({
            provider,
            model: modelId,
            attempt,
            durationMs: Date.now() - startedAt,
            error: "empty content (thinking-only response)",
            retryable: true,
          });
          continue;
        }
        throw new ProviderError(`${provider} returned empty content after retry`, [
          ...traces,
          {
            provider,
            model: modelId,
            attempt,
            durationMs: Date.now() - startedAt,
            error: "empty content",
          },
        ]);
      }
      return {
        text: result.text,
        usage: {
          inputTokens: result.usage.inputTokens ?? 0,
          outputTokens: result.usage.outputTokens ?? 0,
        },
        finishReason: result.finishReason,
        attempts: attempt,
        traces,
        model: modelId,
      };
    } catch (error) {
      traces.push({
        provider,
        model: modelId,
        attempt,
        durationMs: Date.now() - startedAt,
        error: String(error instanceof Error ? error.message : error).slice(0, 200),
        retryable: isRetryableError(error),
      });
      if (attempt < MAX_ATTEMPTS && isRetryableError(error)) {
        await sleep(backoffDelay(attempt));
        continue;
      }
      throw new ProviderError(
        `${provider} failed: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`,
        traces,
      );
    }
  }
  throw new ProviderError(`${provider} exhausted attempts`, traces);
}

/** Structured output: generateText + Output.object (never generateObject). */
export async function liveStructured<T>(
  provider: ProviderName,
  opts: ChatCallOptions,
  schema: z.ZodType<T>,
): Promise<AttemptSuccess & { object: T }> {
  const modelId = await resolveModelId(provider);
  if (!modelId) {
    throw new ProviderError(`avalai model id unresolved; skipping provider`, [
      { provider, error: "model id unresolved" },
    ]);
  }

  const traces: AttemptTrace[] = [];
  let violationRetries = 0;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const startedAt = Date.now();
    try {
      const result = await generateText({
        model: getProvider(provider).chatModel(modelId),
        system: opts.system,
        prompt: opts.prompt,
        temperature: opts.temperature,
        maxOutputTokens: opts.maxOutputTokens,
        output: Output.object({ schema }),
        ...zaiReasoning(provider),
        abortSignal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
      });
      if (isEmptyContent(result.text)) {
        throw new EmptyContentError();
      }
      return {
        // result.output is the schema-validated object; result.text is raw JSON.
        object: result.output,
        text: result.text,
        usage: {
          inputTokens: result.usage.inputTokens ?? 0,
          outputTokens: result.usage.outputTokens ?? 0,
        },
        finishReason: result.finishReason,
        attempts: attempt,
        traces,
        model: modelId,
      };
    } catch (error) {
      // Schema violations (TypeValidationError) and empty content both retry
      // once per docs/02 and docs/11, then fail the provider.
      const violation = error instanceof TypeValidationError || error instanceof EmptyContentError;
      traces.push({
        provider,
        model: modelId,
        attempt,
        durationMs: Date.now() - startedAt,
        error: String(error instanceof Error ? error.message : error).slice(0, 200),
        retryable: violation || isRetryableError(error),
      });
      // docs/11: schema violation = retry once, then escalate/fail.
      if (violation && violationRetries === 0) {
        violationRetries++;
        continue;
      }
      if (attempt < MAX_ATTEMPTS && isRetryableError(error)) {
        await sleep(backoffDelay(attempt));
        continue;
      }
      throw new SchemaViolationError(
        `${provider} structured output failed: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`,
        traces,
      );
    }
  }
  throw new SchemaViolationError(`${provider} structured output exhausted attempts`, traces);
}

export interface LiveStreamHandle {
  textStream: AsyncIterable<string>;
  model: string;
  finished: Promise<{
    text: string;
    usage: ProviderUsage;
    finishReason: string;
    traces: AttemptTrace[];
  }>;
}

/** Synthesis streaming: streamText; usage resolves when consumption ends. */
export function liveStream(
  provider: ProviderName,
  opts: ChatCallOptions,
): Promise<LiveStreamHandle> {
  return (async (): Promise<LiveStreamHandle> => {
    const modelId = await resolveModelId(provider);
    if (!modelId) {
      throw new ProviderError(`avalai model id unresolved; skipping provider`, [
        { provider, error: "model id unresolved" },
      ]);
    }
    const result = streamText({
      model: getProvider(provider).chatModel(modelId),
      system: opts.system,
      prompt: opts.prompt,
      temperature: opts.temperature,
      maxOutputTokens: opts.maxOutputTokens,
      ...zaiReasoning(provider),
      abortSignal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
    });
    return {
      textStream: result.textStream,
      model: modelId,
      finished: (async () => {
        const [usage, finishReason] = await Promise.all([result.usage, result.finishReason]);
        return {
          text: await result.text,
          usage: { inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 },
          finishReason,
          traces: [],
        };
      })(),
    };
  })();
}

export interface EmbedHttpResponse {
  vectors: number[][];
  model: string;
}

/** llama.cpp embeddings (OpenAI-compatible POST /embeddings, port 8081). */
export async function liveEmbed(
  texts: string[],
  modelId: string,
  dim: number,
): Promise<EmbedHttpResponse> {
  const apiKey = providerApiKey("llamacpp");
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(`${config.llamacpp.embedUrl}/embeddings`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({ model: modelId, input: texts }),
        signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
      });
      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        lastError = new Error(`embed endpoint ${response.status}`);
        if (retryable && attempt < MAX_ATTEMPTS) {
          await sleep(backoffDelay(attempt));
          continue;
        }
        throw lastError;
      }
      const body = (await response.json()) as {
        data?: { index?: number; embedding?: number[] }[];
      };
      const data = [...(body.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      if (data.length !== texts.length) {
        throw new PermanentCallError(
          `embed endpoint returned ${data.length} vectors for ${texts.length} inputs`,
        );
      }
      for (const item of data) {
        if (!Array.isArray(item.embedding) || item.embedding.length !== dim) {
          throw new PermanentCallError(
            `embed endpoint returned dim ${item.embedding?.length ?? "none"}, expected ${dim} (EMBED_DIM/rebuild projections)`,
          );
        }
      }
      return { vectors: data.map((item) => item.embedding as number[]), model: modelId };
    } catch (error) {
      lastError = error;
      if (attempt < MAX_ATTEMPTS && isRetryableError(error)) {
        await sleep(backoffDelay(attempt));
        continue;
      }
      throw new ProviderError(
        `embedding call failed: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`,
      );
    }
  }
  throw new ProviderError(
    `embedding call failed: ${String(lastError instanceof Error ? lastError.message : lastError).slice(0, 200)}`,
  );
}
