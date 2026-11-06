import { createHash } from "node:crypto";
import type { z } from "zod";
import { instanceFromSchema } from "./mock-schema";
import type { ProviderUsage, TaskClass } from "./types";

/**
 * Scripted mock provider (docs/11): deterministic, offline, no sockets.
 * Same interface as the live adapter. Tests may register scripts that match
 * by request shape; the default response is derived from a sha256 digest of
 * the request, so identical inputs always yield identical outputs.
 */

export const MOCK_CHAT_MODEL = "mock-chat";
export const MOCK_EMBED_MODEL = "mock-embed";

export interface MockChatRequest {
  taskClass: TaskClass;
  model: string;
  system?: string;
  prompt: string;
  temperature?: number;
  maxOutputTokens?: number;
}

export interface MockScript {
  match?: (req: MockChatRequest) => boolean;
  /** Replacement completion text (plain + stream). */
  text?: string | ((req: MockChatRequest) => string);
  /** Replacement structured object; must satisfy the call's schema. */
  object?: unknown | ((req: MockChatRequest) => unknown);
}

let scripts: MockScript[] = [];

export function setMockScripts(next: MockScript[]): void {
  scripts = [...next];
}

export function clearMockScripts(): void {
  scripts = [];
}

export function sha256hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Deterministic token estimate: ~4 chars per token, at least 1. */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function usageFor(inputText: string, outputText: string): ProviderUsage {
  return {
    inputTokens: estimateTokens(inputText),
    outputTokens: estimateTokens(outputText),
  };
}

function matchScript(req: MockChatRequest, want: "text" | "object"): MockScript | null {
  for (const script of scripts) {
    if (script[want] === undefined) continue;
    if (!script.match || script.match(req)) return script;
  }
  return null;
}

export function mockChatText(req: MockChatRequest): string {
  const script = matchScript(req, "text");
  if (script) {
    return typeof script.text === "function" ? script.text(req) : (script.text as string);
  }
  const digest = sha256hex(`${req.taskClass}|${req.model}|${req.system ?? ""}|${req.prompt}`).slice(
    0,
    12,
  );
  return `[mock:${req.taskClass}] Deterministic mock completion ${digest}.`;
}

export interface MockChatCompleteResult {
  text: string;
  usage: ProviderUsage;
}

export function mockChatComplete(req: MockChatRequest): MockChatCompleteResult {
  const text = mockChatText(req);
  return {
    text,
    usage: usageFor(`${req.system ?? ""}${req.prompt}`, text),
  };
}

export interface MockChatStructuredResult<T> {
  text: string;
  object: T;
  usage: ProviderUsage;
}

export function mockChatStructured<T>(
  req: MockChatRequest,
  schema: z.ZodType<T>,
): MockChatStructuredResult<T> {
  const script = matchScript(req, "object");
  const object =
    script !== undefined && script !== null
      ? typeof script.object === "function"
        ? (script.object as (req: MockChatRequest) => unknown)(req)
        : script.object
      : instanceFromSchema(schema);
  const parsed = schema.safeParse(object);
  if (!parsed.success) {
    throw new Error(
      `mock scripted object violates its schema: ${parsed.error.issues[0]?.message ?? "unknown"}`,
    );
  }
  const text = JSON.stringify(object);
  return { text, object: parsed.data, usage: usageFor(`${req.system ?? ""}${req.prompt}`, text) };
}

/** Split deterministic text into fixed chunks; mock streaming has no timing. */
export function mockChatChunks(text: string, chunkCount = 4): string[] {
  if (text.length === 0) return [""];
  const size = Math.max(1, Math.ceil(text.length / chunkCount));
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks;
}

/**
 * Deterministic pseudo-embedding: sha256-seeded floats normalized to unit
 * length. Same (model, dim, role, text) -> identical vector across runs;
 * different role or text -> different vector.
 */
export function mockEmbedVector(model: string, dim: number, role: string, text: string): number[] {
  const seed = `${model}|${dim}|${role}|${text}`;
  const vector: number[] = [];
  let counter = 0;
  while (vector.length < dim) {
    const block = createHash("sha256").update(`${seed}|${counter++}`).digest();
    for (let i = 0; i + 1 < block.length && vector.length < dim; i += 2) {
      const unit = block.readUInt16BE(i) / 65535;
      vector.push(unit * 2 - 1);
    }
  }
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm) || 1;
  return vector.map((value) => value / norm);
}
