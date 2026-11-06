import type { DbHandle } from "../db/client";

/** Task classes from docs/01 provider model routing. */
export type TaskClass =
  "extraction" | "retrieval_decisions" | "memory_extract" | "synthesis" | "reflection";

export type ProviderName = "llamacpp" | "zai" | "avalai";

/** "auto" resolves via config.mockProviders; tests may force mock|live. */
export type ProviderMode = "mock" | "live" | "auto";

export interface ChatCallOptions {
  /** Storage handle for agent_runs logging (and nothing else). */
  db: DbHandle;
  taskClass: TaskClass;
  /** prompt@name:vN (ANCHOR invariant 10). */
  promptVersion: string;
  system?: string;
  prompt: string;
  messageId?: string | null;
  /** agent_runs.stage; defaults to taskClass. */
  stage?: string;
  temperature?: number;
  maxOutputTokens?: number;
  providers?: ProviderMode;
  /**
   * Override the task-class provider chain (docs/03 chunker escalation:
   * hard cases re-run the same call against the cloud chain). Ignored in
   * mock mode, which always answers deterministically.
   */
  chain?: ProviderName[];
}

export interface ProviderUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ChatCallResult {
  text: string;
  usage: ProviderUsage;
  /** provider that produced the answer: mock | llamacpp | zai | avalai */
  provider: ProviderName | "mock";
  model: string;
  /** agent_runs row id for this call */
  runId: string;
  /** total attempts across the chain (1 = first try, primary provider) */
  attempts: number;
  /** true when a non-primary provider produced the answer */
  degraded: boolean;
}

export interface ChatStreamHandle {
  textStream: AsyncIterable<string>;
  /** Resolves when the stream is fully consumed; logs the agent_runs row. */
  finished: Promise<ChatCallResult>;
}

export interface ChatStructuredOptions<T> extends ChatCallOptions {
  schema: import("zod").ZodType<T>;
}

/** Thrown when every provider in the chain failed (or none is configured). */
export class ProviderError extends Error {
  readonly traces: Record<string, unknown>[];

  constructor(message: string, traces: Record<string, unknown>[] = []) {
    super(message);
    this.name = "ProviderError";
    this.traces = traces;
  }
}

/** Thrown when a model returns content that violates the requested schema. */
export class SchemaViolationError extends ProviderError {
  constructor(message: string, traces: Record<string, unknown>[] = []) {
    super(message, traces);
    this.name = "SchemaViolationError";
  }
}
