import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { openDb, type DbHandle } from "../db/client";
import { runMigrations } from "../db/migrate";
import { chatComplete, chatStructured, chatStream, embed } from "./index";

/**
 * Acceptance: a test proves no outbound socket in mock mode. Every HTTP call
 * in this stack (AI SDK providers, llama.cpp embeddings) goes through
 * globalThis.fetch; the guard below makes any attempt blow up the run.
 */
describe("mock mode makes no outbound calls", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mentor-socket-"));
  let handle: DbHandle;
  let blockedAttempts: string[];
  let originalFetch: typeof fetch;

  beforeEach(() => {
    runMigrations(path.join(dir, "test.sqlite"));
    handle = openDb(path.join(dir, "test.sqlite"));
    blockedAttempts = [];
    originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const target =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      blockedAttempts.push(target);
      throw new Error(`outbound socket attempted in mock mode: ${target}`);
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("full mock surface (chat, structured, stream, embed x2) never fetches", async () => {
    const base = {
      db: handle,
      promptVersion: "prompt@no-socket:v1",
      providers: "mock" as const,
    };

    const plain = await chatComplete({
      ...base,
      taskClass: "extraction",
      prompt: "no sockets please",
    });
    expect(plain.provider).toEqual("mock");

    const structured = await chatStructured({
      ...base,
      taskClass: "memory_extract",
      prompt: "extract",
      schema: z.object({ fact: z.string().min(5), score: z.number() }),
    });
    expect(structured.object.fact.length).toBeGreaterThan(0);

    const streamed = await chatStream({ ...base, taskClass: "synthesis", prompt: "synthesize" });
    let text = "";
    for await (const chunk of streamed.textStream) text += chunk;
    expect((await streamed.finished).text).toEqual(text);

    const first = await embed({
      db: handle,
      role: "query",
      task: "retrieve advice",
      texts: ["a fresh query text"],
      providers: "mock",
    });
    const second = await embed({
      db: handle,
      role: "query",
      task: "retrieve advice",
      texts: ["a fresh query text"],
      providers: "mock",
    });
    expect(first.cacheHits).toEqual(0);
    expect(second.cacheHits).toEqual(1);
    expect(second.vectors[0]).toEqual(first.vectors[0]);

    expect(blockedAttempts).toEqual([]);
  });
});
