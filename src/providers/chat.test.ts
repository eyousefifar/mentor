import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { openDb, type DbHandle } from "../db/client";
import { runMigrations } from "../db/migrate";
import { agentRuns, messages, sessions } from "../db/schema";
import { clearMockScripts, setMockScripts } from "./mock";
import { chatComplete, chatStructured, chatStream } from "./chat";

describe("providers chat facade (mock)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mentor-prov-"));
  let handle: DbHandle;
  let run = 0;
  const base = {
    taskClass: "extraction" as const,
    promptVersion: "prompt@provider-smoke:v1",
    providers: "mock" as const,
  };

  beforeEach(() => {
    // Fresh db file per test so agent_runs counts are exact.
    run += 1;
    const dbPath = path.join(dir, `run-${run}.sqlite`);
    runMigrations(dbPath);
    handle = openDb(dbPath);
    clearMockScripts();
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function runsFor(handle: DbHandle) {
    return handle.db.select().from(agentRuns).all();
  }

  test("same prompt yields identical deterministic completions", async () => {
    const a = await chatComplete({ ...base, db: handle, prompt: "Steady the horse mind" });
    const b = await chatComplete({ ...base, db: handle, prompt: "Steady the horse mind" });
    expect(b.text).toEqual(a.text);
    expect(b.usage).toEqual(a.usage);

    const c = await chatComplete({ ...base, db: handle, prompt: "Different prompt entirely" });
    expect(c.text).not.toEqual(a.text);
  });

  test("usage rows land in agent_runs with redacted traces", async () => {
    const prompt = "Assess the siege options for the council";
    const result = await chatComplete({
      ...base,
      db: handle,
      prompt,
      messageId: null,
      stage: "rewriting",
    });

    const rows = handle.db.select().from(agentRuns).all();
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.id).toEqual(result.runId);
    expect(row.stage).toEqual("rewriting");
    expect(row.model).toEqual("mock-chat");
    expect(row.promptVersion).toEqual("prompt@provider-smoke:v1");
    expect(row.usageIn).toBeGreaterThan(0);
    expect(row.usageOut).toBeGreaterThan(0);
    expect(row.createdAt).toBeDefined();

    const trace = JSON.parse(row.traceJson ?? "{}") as Record<string, unknown>;
    // Redacted: hashes and lengths only, no prompt text, no key material.
    expect(trace.promptSha).toBeString();
    expect(trace.promptChars).toBe(prompt.length);
    expect(JSON.stringify(trace)).not.toContain(prompt);
    expect(JSON.stringify(trace)).not.toMatch(/api[_-]?key/i);
  });

  test("structured output is schema-valid and deterministic", async () => {
    const schema = z.object({
      fact: z.string().min(5),
      confidence: z.number().min(0).max(1),
      tags: z.array(z.string()).min(1),
      kind: z.enum(["fact", "preference"]),
      note: z.string().optional(),
    });
    const opts = {
      ...base,
      db: handle,
      prompt: "Extract atomic facts from this passage",
      schema,
    };
    const a = await chatStructured(opts);
    const b = await chatStructured(opts);

    expect(schema.safeParse(a.object).success).toBe(true);
    expect(b.object).toEqual(a.object);
    expect(a.text).toEqual(JSON.stringify(a.object));

    const rows = runsFor(handle);
    expect(rows).toHaveLength(2);
    expect(rows[0].usageOut).toBeGreaterThan(0);
  });

  test("mock scripts override the default response deterministically", async () => {
    setMockScripts([
      {
        match: (req) => req.prompt.includes("special"),
        text: "Scripted deterministic response.",
      },
    ]);
    const result = await chatComplete({ ...base, db: handle, prompt: "a special request" });
    expect(result.text).toEqual("Scripted deterministic response.");
  });

  test("stream chunks concatenate to the completion and log usage on finish", async () => {
    const opts = {
      ...base,
      db: handle,
      prompt: "Synthesize an answer",
      taskClass: "synthesis" as const,
    };
    const plain = await chatComplete(opts);
    const streamed = await chatStream(opts);

    let received = "";
    for await (const chunk of streamed.textStream) received += chunk;
    expect(received).toEqual(plain.text);

    const result = await streamed.finished;
    expect(result.text).toEqual(plain.text);
    expect(result.usage.inputTokens).toBeGreaterThan(0);

    const rows = handle.db.select().from(agentRuns).all();
    expect(rows).toHaveLength(2);
  });

  test("each call writes its own agent_runs row", async () => {
    await chatComplete({ ...base, db: handle, prompt: "first" });
    await chatComplete({ ...base, db: handle, prompt: "second" });
    const rows = handle.db.select().from(agentRuns).all();
    expect(rows).toHaveLength(2);
    expect(rows[0].id).not.toEqual(rows[1].id);
  });

  test("messageId reaches agent_runs when provided", async () => {
    // agent_runs.message_id is a real FK: seed session + message first.
    await handle.db.insert(sessions).values({ id: "s_1", title: "fk test" });
    await handle.db
      .insert(messages)
      .values({ id: "m_1", sessionId: "s_1", role: "user", content: "hi" });

    const result = await chatComplete({ ...base, db: handle, prompt: "p", messageId: "m_1" });
    const row = handle.db.select().from(agentRuns).all()[0];
    expect(row.messageId).toEqual("m_1");
    expect(row.id).toEqual(result.runId);
    expect(
      handle.db
        .select()
        .from(agentRuns)
        .all()
        .filter((r) => r.messageId === "m_1"),
    ).toHaveLength(1);
  });
});
