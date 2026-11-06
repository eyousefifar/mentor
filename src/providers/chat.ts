import { config } from "../config";
import { recordAgentRun } from "../db/repositories/agent-runs";
import { sha256hex } from "./mock";
import { MOCK_CHAT_MODEL, mockChatChunks, mockChatComplete, mockChatStructured } from "./mock";
import { PROVIDER_CHAINS, providerConfigured } from "./settings";
import { liveComplete, liveStream, liveStructured, type AttemptTrace } from "./adapter";
import {
  ProviderError,
  SchemaViolationError,
  type ChatCallOptions,
  type ChatCallResult,
  type ChatStreamHandle,
  type ChatStructuredOptions,
  type ProviderMode,
  type ProviderName,
  type ProviderUsage,
} from "./types";

/**
 * Facade over the mock and live adapters. Every call records one agent_runs
 * row (docs/11 trace discipline) with a redacted trace: hashes and lengths
 * only, never API keys, headers, or raw prompt text.
 */

function resolveMode(requested: ProviderMode | undefined): "mock" | "live" {
  if (requested === "mock" || requested === "live") return requested;
  return config.mockProviders ? "mock" : "live";
}

function baseTrace(opts: ChatCallOptions, mode: "mock" | "live"): Record<string, unknown> {
  return {
    mode,
    taskClass: opts.taskClass,
    escalated: Boolean(opts.chain),
    promptSha: sha256hex(opts.prompt).slice(0, 12),
    promptChars: opts.prompt.length,
    systemChars: opts.system?.length ?? 0,
  };
}

function skipTrace(provider: ProviderName, reason: string): AttemptTrace {
  return { provider, model: "-", attempt: 0, durationMs: 0, error: `skipped: ${reason}` };
}

function logFailedRun(
  opts: ChatCallOptions,
  model: string,
  traces: Record<string, unknown>[],
): string {
  return recordAgentRun(opts.db, {
    messageId: opts.messageId ?? null,
    stage: opts.stage ?? opts.taskClass,
    model,
    promptVersion: opts.promptVersion,
    usageIn: 0,
    usageOut: 0,
    trace: { ...baseTrace(opts, "live"), ok: false, traces },
  });
}

function mockResult(opts: ChatCallOptions, text: string, usage: ProviderUsage): ChatCallResult {
  const runId = recordAgentRun(opts.db, {
    messageId: opts.messageId ?? null,
    stage: opts.stage ?? opts.taskClass,
    model: MOCK_CHAT_MODEL,
    promptVersion: opts.promptVersion,
    usageIn: usage.inputTokens,
    usageOut: usage.outputTokens,
    trace: {
      ...baseTrace(opts, "mock"),
      ok: true,
      provider: "mock",
      model: MOCK_CHAT_MODEL,
      attempts: 1,
      degraded: false,
    },
  });
  return {
    text,
    usage,
    provider: "mock",
    model: MOCK_CHAT_MODEL,
    runId,
    attempts: 1,
    degraded: false,
  };
}

interface LiveSuccess {
  text: string;
  usage: ProviderUsage;
  finishReason: string;
  attempts: number;
  traces: AttemptTrace[];
  model: string;
}

function liveResult(
  opts: ChatCallOptions,
  provider: ProviderName,
  success: LiveSuccess,
  startedAt: number,
): ChatCallResult {
  const chainHead = (opts.chain ?? PROVIDER_CHAINS[opts.taskClass])[0];
  const runId = recordAgentRun(opts.db, {
    messageId: opts.messageId ?? null,
    stage: opts.stage ?? opts.taskClass,
    model: success.model,
    promptVersion: opts.promptVersion,
    usageIn: success.usage.inputTokens,
    usageOut: success.usage.outputTokens,
    trace: {
      ...baseTrace(opts, "live"),
      ok: true,
      provider,
      model: success.model,
      attempts: success.attempts,
      degraded: provider !== chainHead,
      finishReason: success.finishReason,
      durationMs: Date.now() - startedAt,
      retries: success.traces,
    },
  });
  return {
    text: success.text,
    usage: success.usage,
    provider,
    model: success.model,
    runId,
    attempts: success.attempts,
    degraded: provider !== PROVIDER_CHAINS[opts.taskClass][0],
  };
}

async function runLiveChain<T extends LiveSuccess>(
  opts: ChatCallOptions,
  call: (provider: ProviderName) => Promise<T>,
): Promise<{ result: ChatCallResult; success: T }> {
  const traces: Record<string, unknown>[] = [];
  const startedAt = Date.now();
  const chain = opts.chain ?? PROVIDER_CHAINS[opts.taskClass];

  for (const provider of chain) {
    if (!providerConfigured(provider)) {
      traces.push(skipTrace(provider, provider === "llamacpp" ? "unreachable" : "no api key"));
      continue;
    }
    try {
      const success = await call(provider);
      const result = liveResult(opts, provider, success, startedAt);
      return { result, success };
    } catch (error) {
      if (error instanceof ProviderError) {
        traces.push(...error.traces);
      } else {
        traces.push(
          skipTrace(provider, String(error instanceof Error ? error.message : error).slice(0, 200)),
        );
      }
    }
  }

  const runId = logFailedRun(opts, "none", traces);
  throw new ProviderError(`all providers failed for ${opts.taskClass} (run ${runId})`, traces);
}

/** Plain completion (non-stream). Deterministic under MOCK_PROVIDERS=1. */
export async function chatComplete(opts: ChatCallOptions): Promise<ChatCallResult> {
  const mode = resolveMode(opts.providers);
  if (mode === "mock") {
    const { text, usage } = mockChatComplete({
      taskClass: opts.taskClass,
      model: MOCK_CHAT_MODEL,
      system: opts.system,
      prompt: opts.prompt,
      temperature: opts.temperature,
      maxOutputTokens: opts.maxOutputTokens,
    });
    return mockResult(opts, text, usage);
  }
  const { result } = await runLiveChain(opts, (provider) => liveComplete(provider, opts));
  return result;
}

/**
 * Structured completion: generateText + Output.object in the live path,
 * schema-validated deterministic instance in the mock path.
 * Never calls generateObject (docs/11).
 */
export async function chatStructured<T>(
  opts: ChatStructuredOptions<T>,
): Promise<ChatCallResult & { object: T }> {
  const mode = resolveMode(opts.providers);
  if (mode === "mock") {
    const { text, object, usage } = mockChatStructured(
      {
        taskClass: opts.taskClass,
        model: MOCK_CHAT_MODEL,
        system: opts.system,
        prompt: opts.prompt,
        temperature: opts.temperature,
        maxOutputTokens: opts.maxOutputTokens,
      },
      opts.schema,
    );
    return { ...mockResult(opts, text, usage), object };
  }
  const { result, success } = await runLiveChain(opts, (provider) =>
    liveStructured(provider, opts, opts.schema),
  );
  return { ...result, object: success.object as T };
}

/**
 * Streaming completion for synthesis. Consumes the mock/live text stream;
 * the agent_runs row lands when the stream finishes (or is closed early).
 */
export async function chatStream(opts: ChatCallOptions): Promise<ChatStreamHandle> {
  const mode = resolveMode(opts.providers);
  if (mode === "mock") {
    const { text, usage } = mockChatComplete({
      taskClass: opts.taskClass,
      model: MOCK_CHAT_MODEL,
      system: opts.system,
      prompt: opts.prompt,
      temperature: opts.temperature,
      maxOutputTokens: opts.maxOutputTokens,
    });
    const chunks = mockChatChunks(text);
    let complete = (): void => {};
    const done = new Promise<void>((resolve) => {
      complete = resolve;
    });
    async function* textStream(): AsyncIterable<string> {
      try {
        for (const chunk of chunks) {
          yield chunk;
        }
      } finally {
        complete();
      }
    }
    const finished = (async (): Promise<ChatCallResult> => {
      await done;
      return mockResult(opts, text, {
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
      });
    })();
    return { textStream: textStream(), finished };
  }

  const chain = PROVIDER_CHAINS[opts.taskClass];
  const provider = chain.find((p) => providerConfigured(p));
  if (!provider) {
    const runId = logFailedRun(opts, "none", [skipTrace("llamacpp", "unreachable")]);
    throw new ProviderError(`no configured provider for ${opts.taskClass} (run ${runId})`);
  }
  const handle = await liveStream(provider, opts);
  const startedAt = Date.now();
  const finished = (async (): Promise<ChatCallResult> => {
    try {
      const success = await handle.finished;
      return liveResult(
        opts,
        provider,
        { ...success, attempts: 1, model: handle.model },
        startedAt,
      );
    } catch (error) {
      const traces = [
        skipTrace(provider, String(error instanceof Error ? error.message : error).slice(0, 200)),
      ];
      const runId = logFailedRun(opts, "none", traces);
      throw new ProviderError(`stream failed (run ${runId})`, traces);
    }
  })();
  return { textStream: handle.textStream, finished };
}

export { SchemaViolationError };
