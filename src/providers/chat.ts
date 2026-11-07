import { config } from "../config";
import { recordAgentRun } from "../db/repositories/agent-runs";
import { sha256hex } from "./mock";
import { MOCK_CHAT_MODEL, mockChatChunks, mockChatComplete, mockChatStructured } from "./mock";
import { PROVIDER_CHAINS, providerConfigured } from "./settings";
import {
  liveComplete,
  liveStream,
  liveStructured,
  type AttemptTrace,
  type LiveStreamHandle,
} from "./adapter";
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
  // degraded is judged against the EFFECTIVE chain head (a chunker
  // escalation's chain head is its own first provider, docs/03 stage 5).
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
    degraded: provider !== chainHead,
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

  // docs/09 Phase 8 provider-outage behavior: a provider that fails BEFORE
  // its first streamed chunk (closed port, refused connection, unresolved
  // model id) falls to the next provider in the chain, so a closed cloud
  // degrades to local-only instead of failing the answer. A failure AFTER
  // the stream committed to a provider surfaces as a stream error; the
  // synthesis caller treats that honestly (schema retry or hard failure).
  const chain = opts.chain ?? PROVIDER_CHAINS[opts.taskClass];
  const configured = chain.filter((provider) => providerConfigured(provider));
  if (configured.length === 0) {
    const runId = logFailedRun(opts, "none", [skipTrace("llamacpp", "unreachable")]);
    throw new ProviderError(`no configured provider for ${opts.taskClass} (run ${runId})`);
  }

  const traces: AttemptTrace[] = [];
  const startedAt = Date.now();
  // Holder object: the winner is assigned inside the generator closure, so
  // a bare `let` defeats TS narrowing at the consumer below.
  const state: { winner: { provider: ProviderName; model: string; handle: LiveStreamHandle } | null } =
    { winner: null };
  let failure: unknown = null;
  let release = (): void => {};
  const settled = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fail = (error: unknown): void => {
    if (failure === null) failure = error;
    release();
  };
  const messageOf = (error: unknown): string =>
    String(error instanceof Error ? error.message : error).slice(0, 200);

  async function* streamFromChain(): AsyncIterable<string> {
    try {
      for (const provider of configured) {
        let handle: LiveStreamHandle;
        try {
          handle = await liveStream(provider, opts);
        } catch (error) {
          traces.push(skipTrace(provider, messageOf(error)));
          continue;
        }
        // streamText surfaces failures through its settled promises; a handle
        // abandoned below (refused before the first chunk) would otherwise
        // reject with no observer and crash the process. The original
        // promise stays intact for the success path's `await`.
        void handle.finished.catch(() => {});
        let emitted = false;
        try {
          for await (const chunk of handle.textStream) {
            if (!emitted) {
              emitted = true;
              state.winner = { provider, model: handle.model, handle };
            }
            yield chunk;
          }
          if (!emitted) {
            traces.push(skipTrace(provider, "empty stream (no chunks)"));
            continue;
          }
          release();
          return;
        } catch (error) {
          if (!emitted) {
            traces.push(skipTrace(provider, messageOf(error)));
            continue;
          }
          traces.push({
            provider,
            model: handle.model,
            attempt: 1,
            durationMs: 0,
            error: messageOf(error),
            phase: "mid_stream",
          });
          fail(error);
          throw error;
        }
      }
      fail(new ProviderError("all providers failed before the first streamed chunk", traces));
    } finally {
      if (state.winner === null) {
        // consumer aborted (or the walk ended) with no committed provider
        if (failure === null) fail(new ProviderError("stream produced no output", traces));
      } else {
        release();
      }
    }
  }

  const finished = (async (): Promise<ChatCallResult> => {
    await settled;
    const winner = state.winner;
    if (winner === null) {
      const runId = logFailedRun(opts, "none", traces);
      const error =
        failure instanceof ProviderError
          ? failure
          : new ProviderError(`stream failed (run ${runId})`, traces);
      throw error;
    }
    try {
      const success = await winner.handle.finished;
      return liveResult(
        opts,
        winner.provider,
        {
          ...success,
          attempts: configured.indexOf(winner.provider) + 1,
          model: winner.model,
          traces: [...traces, ...success.traces],
        },
        startedAt,
      );
    } catch {
      const runId = logFailedRun(opts, winner.model, traces);
      throw new ProviderError(`stream failed (run ${runId})`, traces);
    }
  })();
  return { textStream: streamFromChain(), finished };
}

export { SchemaViolationError };
