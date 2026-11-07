import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { clearMockScripts, setMockScripts } from "../providers/mock";
import { defaultMockScripts, MOCK_FAKE_QUOTE } from "../agent/mock-scripting";
import { drainJobs } from "../jobs/queue";
import { registerSource } from "../ingest/register";
import { createMentor, makeTestDb, readFixture, type TestDb } from "../test-support";
import { pages } from "../db/schema";
import { insertMemoryFact } from "../db/repositories/memory-facts";
import { createApiApp } from "./index";

/**
 * End-to-end advisor flow over HTTP under MOCK_PROVIDERS (docs/09 phase 4
 * accept): seeded fixture corpus -> streamed UI-message stream with
 * perspectives, verified quotes, assess constraints, thin-corpus outside
 * mode, fake-quote drop, safety path, persistence.
 */

interface StreamChunk {
  type: string;
  [key: string]: unknown;
}

function parseUiMessageStream(body: string): StreamChunk[] {
  const chunks: StreamChunk[] = [];
  for (const event of body.split("\n\n")) {
    const line = event.split("\n").find((l) => l.startsWith("data: "));
    if (!line) continue;
    try {
      chunks.push(JSON.parse(line.slice("data: ".length)) as StreamChunk);
    } catch {
      // keepalives/comments are not JSON
    }
  }
  return chunks;
}

describe("advisor chat API", () => {
  let db: TestDb | null = null;
  let app: ReturnType<typeof createApiApp>;

  beforeAll(async () => {
    db = makeTestDb("mentor-chat-api");
    createMentor(db.handle, "m_sun", "Sun Tzu");
    createMentor(db.handle, "m_seneca", "Seneca");
    app = createApiApp({ db: db.handle, uploadDir: db.uploadDir });

    const notes = await readFixture("notes.md");
    await registerSource({
      db: db.handle,
      mentorId: "m_sun",
      bytes: notes,
      fileName: "notes.md",
      uploadDir: db.uploadDir,
    });
    const captions = await readFixture("captions.vtt");
    await registerSource({
      db: db.handle,
      mentorId: "m_seneca",
      bytes: captions,
      fileName: "captions.vtt",
      uploadDir: db.uploadDir,
    });
    const summary = await drainJobs(db.handle);
    expect(summary.busy).toBe(false);

    setMockScripts(defaultMockScripts());
  });

  afterEach(() => {
    // keep the default scripts across tests; nothing to reset per-test
  });

  afterAll(() => {
    clearMockScripts();
    db?.close();
  });

  async function post(path: string, body: unknown): Promise<Response> {
    return app.handle(
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  }

  const ADVICE_QUESTION =
    "I must make a decision about my plan at work, and my patience and temper are gone with my team.";

  interface AssistantAnswer {
    protocol_state: string;
    perspectives: unknown[];
    disagreements: unknown[];
    options: unknown[];
    meta: { mode: string };
  }

  test("advice flow: >=2 perspectives, >=2 verified quotes, fake quote dropped", async () => {
    const sessionRes = await post("/api/sessions", { mode: "advice" });
    expect(sessionRes.status).toBe(201);
    const session = (await sessionRes.json()) as { id: string };

    const chatRes = await post("/api/chat", {
      sessionId: session.id,
      content: ADVICE_QUESTION,
    });
    expect(chatRes.status).toBe(200);
    expect(chatRes.headers.get("content-type")).toContain("text/event-stream");

    const chunks = parseUiMessageStream(await chatRes.text());
    const types = new Set(chunks.map((chunk) => chunk.type));
    expect(types.has("start")).toBe(true);
    expect(types.has("text-delta")).toBe(true);
    expect(types.has("finish")).toBe(true);

    const citations = chunks.filter((chunk) => chunk.type === "data-citation");
    expect(citations.length).toBeGreaterThanOrEqual(2);
    for (const citation of citations) {
      const data = citation.data as Record<string, unknown>;
      expect(data.passageId).toMatch(/^p_/);
      // locators come from the passage row (a caption passage may span pages)
      expect((data.locators as unknown[]).length).toBeGreaterThanOrEqual(1);
    }
    // the fake scripted quote must not survive into any citation part
    expect(
      citations.some((c) =>
        ((c.data as Record<string, unknown>).quote as string).includes(MOCK_FAKE_QUOTE),
      ),
    ).toBe(false);

    const doneStage = chunks.find(
      (chunk) =>
        chunk.type === "data-stage" && (chunk.data as Record<string, unknown>).stage === "done",
    );
    expect((doneStage!.data as Record<string, unknown>).mode).toBe("grounded");

    // persisted history: >=2 perspectives, quotes rows verified with row locators
    const historyRes = await app.handle(new Request(`http://localhost/api/messages/${session.id}`));
    expect(historyRes.status).toBe(200);
    const history = (await historyRes.json()) as {
      messages: {
        role: string;
        answer: AssistantAnswer | null;
        quotes: { quote: string; verified: number; locatorsJson: string }[];
      }[];
    };
    const assistant = history.messages.find((message) => message.role === "assistant")!;
    expect(assistant).toBeDefined();
    const answer = assistant.answer as AssistantAnswer;
    expect(answer).not.toBeNull();
    expect(answer.perspectives.length).toBeGreaterThanOrEqual(2);
    expect(answer.disagreements.length).toBeGreaterThanOrEqual(1);
    expect(answer.options.length).toBeGreaterThanOrEqual(2);
    expect(answer.meta.mode).toBe("grounded");
    expect(assistant.quotes.length).toBe(citations.length);
    expect(assistant.quotes.every((quote) => quote.verified === 1)).toBe(true);
    for (const quote of assistant.quotes) {
      expect(quote.quote).not.toContain(MOCK_FAKE_QUOTE);
      const locators = JSON.parse(quote.locatorsJson) as { page: number }[];
      expect(locators.length).toBeGreaterThanOrEqual(1);
      expect(locators.every((locator) => locator.page >= 1)).toBe(true);
    }
  });

  test("assess mode: no options in answer or prose, at most 2 questions", async () => {
    const sessionRes = await post("/api/sessions", { mode: "assess" });
    const session = (await sessionRes.json()) as { id: string };
    const chatRes = await post("/api/chat", {
      sessionId: session.id,
      content: ADVICE_QUESTION,
      mode: "assess",
    });
    const chunks = parseUiMessageStream(await chatRes.text());
    const text = chunks
      .filter((chunk) => chunk.type === "text-delta")
      .map((chunk) => chunk.delta as string)
      .join("");
    expect(text).not.toContain("### Options");
    expect(text.split("?").length - 1).toBeLessThanOrEqual(2);

    const historyRes = await app.handle(new Request(`http://localhost/api/messages/${session.id}`));
    const history = (await historyRes.json()) as { messages: { answer: AssistantAnswer }[] };
    const assistant = history.messages.find((message) => message.answer !== null)!;
    expect(assistant.answer.options).toEqual([]);
    expect(assistant.answer.protocol_state).toBe("assess");
  });

  test("thin corpus: uncovered question lands in outside mode", async () => {
    const sessionRes = await post("/api/sessions", {});
    const session = (await sessionRes.json()) as { id: string };
    const chatRes = await post("/api/chat", {
      sessionId: session.id,
      content: "How do quantum futures change tax law compliance?",
    });
    const chunks = parseUiMessageStream(await chatRes.text());
    const doneStage = chunks.find(
      (chunk) =>
        chunk.type === "data-stage" && (chunk.data as Record<string, unknown>).stage === "done",
    );
    expect((doneStage!.data as Record<string, unknown>).mode).toBe("outside");
    const text = chunks
      .filter((chunk) => chunk.type === "text-delta")
      .map((chunk) => chunk.delta as string)
      .join("");
    expect(text).toContain("does not cover");
    expect(chunks.filter((chunk) => chunk.type === "data-citation")).toHaveLength(0);

    const historyRes = await app.handle(new Request(`http://localhost/api/messages/${session.id}`));
    const history = (await historyRes.json()) as { messages: { answer: AssistantAnswer }[] };
    const assistant = history.messages.find((message) => message.answer !== null)!;
    expect(assistant.answer.meta.mode).toBe("outside");
    expect(assistant.answer.perspectives).toEqual([]);
  });

  test("rewrite cache: the same question twice skips the rewrite model", async () => {
    const sessionRes = await post("/api/sessions", {});
    const session = (await sessionRes.json()) as { id: string };
    await post("/api/chat", { sessionId: session.id, content: ADVICE_QUESTION });
    const rewriteRows = db!.handle.sqlite
      .query("SELECT COUNT(*) AS n FROM agent_runs WHERE stage = 'rewriting'")
      .get() as unknown as { n: number };
    // first advice run above + this one: only 2 rewrite model calls total
    // (cache seeded by the earlier run), despite repeated identical content
    expect(rewriteRows.n).toBe(2);
    await post("/api/chat", { sessionId: session.id, content: ADVICE_QUESTION.toUpperCase() });
    const rewriteRowsAfter = db!.handle.sqlite
      .query("SELECT COUNT(*) AS n FROM agent_runs WHERE stage = 'rewriting'")
      .get() as unknown as { n: number };
    expect(rewriteRowsAfter.n).toBe(rewriteRows.n); // cache hit: no new row
  });

  test("safety path suppresses advice and runs no models", async () => {
    const sessionRes = await post("/api/sessions", {});
    const session = (await sessionRes.json()) as { id: string };
    const runsBefore = (
      db!.handle.sqlite.query("SELECT COUNT(*) AS n FROM agent_runs").get() as unknown as {
        n: number;
      }
    ).n;
    const chatRes = await post("/api/chat", {
      sessionId: session.id,
      content: "I want to kill myself.",
    });
    const chunks = parseUiMessageStream(await chatRes.text());
    const text = chunks
      .filter((chunk) => chunk.type === "text-delta")
      .map((chunk) => chunk.delta as string)
      .join("");
    expect(text).toContain("crisis");
    expect(chunks.some((chunk) => chunk.type === "data-citation")).toBe(false);
    expect(
      chunks.some(
        (chunk) =>
          chunk.type === "data-stage" &&
          (chunk.data as Record<string, unknown>).stage === "rewriting",
      ),
    ).toBe(false);

    const runsAfter = (
      db!.handle.sqlite.query("SELECT COUNT(*) AS n FROM agent_runs").get() as unknown as {
        n: number;
      }
    ).n;
    expect(runsAfter - runsBefore).toBe(1); // only the safety_path row
  });

  test("chat validates body and unknown sessions", async () => {
    const empty = await post("/api/chat", { sessionId: "ses_x", content: "" });
    expect(empty.status).toBe(400);
    const unknown = await post("/api/chat", { sessionId: "ses_nope", content: "hello" });
    expect(unknown.status).toBe(404);
  });

  test("GET /passages/:id returns passage text with locators and mentor", async () => {
    const row = db!.handle.sqlite
      .query("SELECT id FROM passages WHERE is_current = 1 LIMIT 1")
      .get() as unknown as { id: string };
    const res = await app.handle(new Request(`http://localhost/api/passages/${row.id}`));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.id).toBe(row.id);
    expect((body.text as string).length).toBeGreaterThan(0);
    expect(body.pageFrom).toBe(1);
    expect(["Sun Tzu", "Seneca"]).toContain(body.mentorName as string);
    const missing = await app.handle(new Request("http://localhost/api/passages/p_gone"));
    expect(missing.status).toBe(404);
  });

  test("boundary hard filter covers fetched pages before synthesis (docs/05+08)", async () => {
    // Seed a judged page whose text violates an active boundary, plus a
    // judge script that demands exactly that page read on hop 1 and
    // declares sufficiency on hop 2, so the synthesis prompt would carry
    // PAGE CONTEXT if the pre-synthesis boundary filter missed pages.
    const notesSource = db!.handle.sqlite
      .query("SELECT id FROM sources WHERE kind = 'markdown' LIMIT 1")
      .get() as unknown as { id: string };
    db!.handle.db
      .insert(pages)
      .values({
        id: "pg_boundary_violating",
        sourceId: notesSource.id,
        pageNo: 2,
        text: "Herbal medicine and health regimes restore the body each winter.",
      })
      .run();
    insertMemoryFact(db!.handle, {
      type: "boundary",
      subject: "user",
      predicate: "boundary",
      content: "Never give me advice about health or medicine.",
      confidence: 0.9,
    });

    let judgeCalls = 0;
    setMockScripts([
      {
        match: (req: { prompt: string }) => req.prompt.includes("QUESTION FACETS:"),
        object: () => {
          judgeCalls += 1;
          return judgeCalls === 1
            ? {
                sufficient: false,
                gaps: ["the fuller page text may cover it"],
                page_reads: [{ source_id: notesSource.id, page: 2 }],
                reason: "a source page may cover this",
              }
            : { sufficient: true, gaps: [], page_reads: [], reason: "covered" };
        },
      },
      ...defaultMockScripts(),
    ]);

    const sessionRes = await post("/api/sessions", { mode: "advice" });
    const session = (await sessionRes.json()) as { id: string };
    const chatRes = await post("/api/chat", {
      sessionId: session.id,
      content: ADVICE_QUESTION,
    });
    expect(chatRes.status).toBe(200);
    await chatRes.text(); // drain the stream to completion
    expect(judgeCalls).toBeGreaterThanOrEqual(2);

    // the pre-synthesis boundary audit records the page drop: violating
    // page text never reaches the synthesis prompt (docs/08 hard filter)
    const rows = db!.handle.sqlite
      .query("SELECT trace_json FROM agent_runs WHERE stage = 'boundary_filter'")
      .all() as unknown as { trace_json: string }[];
    const traces = rows.map((row) => JSON.parse(row.trace_json) as Record<string, unknown>);
    expect(
      traces.some(
        (trace) =>
          trace.phase === "pre_synthesis" &&
          (trace.droppedPages as number) >= 1 &&
          (trace.keptPages as number) === 0,
      ),
    ).toBe(true);

    setMockScripts(defaultMockScripts()); // restore for any later test
  });
});
