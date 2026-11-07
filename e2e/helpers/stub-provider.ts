import http from "node:http";
import type { AddressInfo } from "node:net";
import { defaultMockScripts } from "../../src/agent/mock-scripting";
import {
  mockEmbedVector,
  type MockChatRequest,
  type MockScript,
} from "../../src/providers/mock";

/**
 * A minimal OpenAI-compatible provider stub for the chaos suite (docs/09
 * Phase 8). It plays the llama.cpp host on the LAN: chat completions
 * (streaming + plain) and embeddings over real HTTP so the LIVE adapter
 * (ai + @ai-sdk/openai-compatible) is exercised end to end while the cloud
 * ports stay closed. Answers come from the same prompt-signature scripts
 * the mock provider uses (src/agent/mock-scripting), so the advisor flow
 * behaves identically minus the MOCK_PROVIDERS short-circuit.
 */

export const STUB_EMBED_DIM = 64;
export const STUB_CHAT_MODEL = "stub-chat";

const scripts: MockScript[] = defaultMockScripts();

interface ChatMessage {
  role: string;
  content: unknown;
}

interface ChatCompletionBody {
  model?: string;
  messages?: ChatMessage[];
  stream?: boolean;
}

interface EmbeddingsBody {
  model?: string;
  input?: string | string[];
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : ((part as { text?: string }).text ?? "")))
      .join("");
  }
  return "";
}

function chunkify(text: string, count: number): string[] {
  if (text.length === 0) return [""];
  const size = Math.max(1, Math.ceil(text.length / count));
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
  return chunks;
}

/** One scripted answer for a combined (system + prompt) request text. */
function scriptedAnswer(combinedPrompt: string): string {
  const request: MockChatRequest = {
    taskClass: "synthesis",
    model: STUB_CHAT_MODEL,
    prompt: combinedPrompt,
  };
  for (const script of scripts) {
    if (script.match && !script.match(request)) continue;
    if (script.object !== undefined) {
      const object = typeof script.object === "function" ? script.object(request) : script.object;
      return JSON.stringify(object);
    }
    if (script.text !== undefined) {
      return typeof script.text === "function" ? script.text(request) : script.text;
    }
  }
  // prompt@translate:v1 (no mock script; translate is a garnish, but the
  // stub keeps it alive so the whole advise flow runs over the local host)
  if (combinedPrompt.includes("Translate the user's modern situation into")) {
    const mentor =
      combinedPrompt.match(/into (.+?)'s conceptual frame/)?.[1]?.trim() ?? "the mentor";
    return JSON.stringify({
      translation: `Seen as ${mentor} would see it: measure the ground before the next move.`,
    });
  }
  // prompt@contextualize-extract:v1 (chunker stage 5): one confident
  // principle per passage so no batch escalates toward the closed ports
  if (combinedPrompt.includes("BATCH (passages in reading order):")) {
    const ids = [...combinedPrompt.matchAll(/^PASSAGE (\S+) \|/gm)].map((match) => match[1]);
    return JSON.stringify({
      contexts: ids.map((id) => ({
        passage_id: id,
        context: "This passage develops its section of the seeded fixture source.",
      })),
      propositions: ids.map((id) => ({
        passage_id: id,
        fact: `Passage ${id} asserts a self-contained principle from the source.`,
        topics: ["principle"],
        entities: [],
        tone: "principle",
        locators: [],
        related: [],
        confidence: 0.9,
      })),
    });
  }
  // HyDE expansion + any unmatched plain call: corpus-style prose is enough
  return "Measure the ground first; small stakes reveal the true route before the march.";
}

function respondWithChat(body: ChatCompletionBody, res: http.ServerResponse): void {
  const combined = (body.messages ?? [])
    .map((message) => textOf(message.content))
    .filter((text) => text.length > 0)
    .join("\n\n");
  const text = scriptedAnswer(combined);
  const usage = {
    prompt_tokens: Math.max(1, Math.ceil(combined.length / 4)),
    completion_tokens: Math.max(1, Math.ceil(text.length / 4)),
  };

  if (body.stream) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const send = (payload: Record<string, unknown>): void => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };
    const chunk = (delta: Record<string, unknown>, finishReason: string | null) => ({
      id: "stub-chat-1",
      object: "chat.completion.chunk",
      created: 1_700_000_000,
      model: body.model ?? STUB_CHAT_MODEL,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    });
    send(chunk({ role: "assistant", content: "" }, null));
    for (const piece of chunkify(text, 4)) {
      send(chunk({ content: piece }, null));
    }
    // usage rides the terminal chunk (OpenAI-compatible servers do this)
    send({
      id: "stub-chat-1",
      object: "chat.completion.chunk",
      created: 1_700_000_000,
      model: body.model ?? STUB_CHAT_MODEL,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage,
    });
    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }

  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      id: "stub-chat-1",
      object: "chat.completion",
      created: 1_700_000_000,
      model: body.model ?? STUB_CHAT_MODEL,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: text },
          finish_reason: "stop",
        },
      ],
      usage,
    }),
  );
}

function respondWithEmbeddings(body: EmbeddingsBody, res: http.ServerResponse): void {
  const input = Array.isArray(body.input) ? body.input : [body.input ?? ""];
  const data = input.map((text, index) => ({
    object: "embedding",
    index,
    embedding: mockEmbedVector(String(body.model ?? "stub-embed"), STUB_EMBED_DIM, "document", String(text)),
  }));
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      object: "list",
      model: body.model ?? "stub-embed",
      data,
      usage: { prompt_tokens: input.length, total_tokens: input.length },
    }),
  );
}

export interface StubProvider {
  port: number;
  /** every chat completion the stub served (prompt signatures, for asserts) */
  servedPrompts: string[];
  close: () => Promise<void>;
}

export async function startStubProvider(): Promise<StubProvider> {
  const servedPrompts: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        if (req.url?.endsWith("/chat/completions")) {
          const body = JSON.parse(raw || "{}") as ChatCompletionBody;
          servedPrompts.push(
            (body.messages ?? []).map((message) => textOf(message.content)).join("\n").slice(0, 2000),
          );
          respondWithChat(body, res);
          return;
        }
        if (req.url?.endsWith("/embeddings")) {
          respondWithEmbeddings(JSON.parse(raw || "{}") as EmbeddingsBody, res);
          return;
        }
        if (req.url?.endsWith("/models")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ data: [{ id: STUB_CHAT_MODEL }] }));
          return;
        }
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: `stub has no route for ${req.url}` }));
      } catch (error) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: error instanceof Error ? error.message : "stub handler failed",
          }),
        );
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    servedPrompts,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

/** Bind a port, record it, and close it: a deterministic closed port. */
export async function takeClosedPort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
