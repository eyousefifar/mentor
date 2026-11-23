import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { clearMockScripts, setMockScripts, type MockChatRequest } from "../providers/mock";
import { defaultMockScripts } from "../agent/mock-scripting";
import { drainJobs } from "../jobs/queue";
import { registerSource } from "../ingest/register";
import { factHash, knuIdFor, upsertKnowledgeUnits } from "../db/repositories/knowledge-units";
import { passages } from "../db/schema";
import { createMentor, makeTestDb, readFixture, type TestDb } from "../test-support";
import { createApiApp } from "./index";

/**
 * Discover over HTTP under MOCK_PROVIDERS: pick a current knowledge unit,
 * the agent opens, later turns stay on the discover runner, a requested
 * passage is a verified citation, and a decline sticks.
 */

interface StreamChunk {
  type: string;
  [key: string]: unknown;
}

const OPENING = "How's your day going?";
const MAPPED = "What part of that is taking the most room?";
const PERSIAN_DAY = "امروز روزت چطور می‌گذرد؟";
const DECLINE = "Leaving this thinking here. Your read can stand.";

function parseUiMessageStream(body: string): StreamChunk[] {
  const chunks: StreamChunk[] = [];
  for (const event of body.split("\n\n")) {
    const line = event.split("\n").find((entry) => entry.startsWith("data: "));
    if (!line) continue;
    try {
      chunks.push(JSON.parse(line.slice("data: ".length)) as StreamChunk);
    } catch {
      // comments are not JSON
    }
  }
  return chunks;
}

function streamText(chunks: StreamChunk[]): string {
  return chunks
    .filter((chunk) => chunk.type === "text-delta")
    .map((chunk) => chunk.delta as string)
    .join("");
}

describe("discover API", () => {
  let db: TestDb | null = null;
  let app: ReturnType<typeof createApiApp>;
  let knuId = "";

  beforeAll(async () => {
    setMockScripts(defaultMockScripts());
    db = makeTestDb("mentor-discover-api");
    createMentor(db.handle, "m_ada", "Ada Discover");
    app = createApiApp({ db: db.handle, uploadDir: db.uploadDir });
    const notes = await readFixture("notes.md");
    await registerSource({
      db: db.handle,
      mentorId: "m_ada",
      bytes: notes,
      fileName: "notes.md",
      uploadDir: db.uploadDir,
    });
    const summary = await drainJobs(db.handle);
    expect(summary.busy).toBe(false);
    // Mock extraction drops unknown passage ids, so the fixture has passages
    // and no knowledge units until a test writes one real thinking.
    const passage = db.handle.db
      .select()
      .from(passages)
      .all()
      .find((row) => row.text.includes("true distances"));
    expect(passage).toBeDefined();
    const fact = "Mark the true distances before you plan the march.";
    const hash = factHash(fact);
    upsertKnowledgeUnits(db.handle, [
      {
        id: knuIdFor(passage!.sourceId, hash),
        sourceId: passage!.sourceId,
        passageIds: [passage!.id],
        fact,
        summary: null,
        keywords: [],
        entities: [],
        locators: [],
        related: [],
        model: "test",
        promptVersion: "test",
        usage: { in: 0, out: 0 },
        hash,
      },
    ]);

    const listed = await get("/api/discover/thinkings?q=Ada");
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as { thinkings: { id: string; fact: string; mentorName: string }[] };
    expect(body.thinkings.length).toBeGreaterThan(0);
    expect(body.thinkings.every((row) => row.mentorName === "Ada Discover")).toBe(true);
    expect(body.thinkings[0]?.fact.length).toBeGreaterThan(10);
    knuId = body.thinkings[0]?.id ?? "";
  });

  afterAll(() => {
    clearMockScripts();
    db?.close();
  });

  async function post(path: string, body?: unknown): Promise<Response> {
    return app.handle(
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: body === undefined ? undefined : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  }

  async function get(path: string): Promise<Response> {
    return app.handle(new Request(`http://localhost${path}`));
  }

  async function messageCount(sessionId: string): Promise<number> {
    const response = await get(`/api/messages/${sessionId}`);
    const body = (await response.json()) as { messages: unknown[] };
    return body.messages.length;
  }

  test("an ordinary session cannot be created as discover", async () => {
    const response = await post("/api/sessions", { mode: "discover" });
    expect(response.status).toBe(400);
  });

  test("advice chat cannot switch into discover", async () => {
    const created = await post("/api/sessions", { mode: "advice" });
    expect(created.status).toBe(201);
    const session = (await created.json()) as { id: string };
    const chat = await post("/api/chat", {
      sessionId: session.id,
      content: "Tell me the passage now.",
      mode: "discover",
    });
    expect(chat.status).toBe(400);
    expect(await messageCount(session.id)).toBe(0);
  });

  test("pick, open, reply, show the passage, and leave", async () => {
    const missing = await post("/api/discover/sessions", { knuId: "knu_missing" });
    expect(missing.status).toBe(404);

    const created = await post("/api/discover/sessions", { knuId });
    expect(created.status).toBe(201);
    const session = (await created.json()) as { id: string; mode: string; thinking: { fact: string } };
    expect(session.mode).toBe("discover");
    expect(session.thinking.fact.length).toBeGreaterThan(10);

    const opened = await post(`/api/discover/sessions/${session.id}/open`);
    expect(opened.status).toBe(200);
    expect(opened.headers.get("content-type")).toContain("text/event-stream");
    const openChunks = parseUiMessageStream(await opened.text());
    expect(streamText(openChunks)).toBe(OPENING);
    expect(openChunks.some((chunk) => chunk.type === "data-citation")).toBe(false);
    const trace = openChunks.find((chunk) => chunk.type === "data-discover");
    expect(trace).toBeDefined();
    const traceData = trace?.data as { proposed: string; spokenMove: string; phase: string };
    expect(traceData.proposed).toBe("agenda");
    expect(traceData.spokenMove).toBe("agenda");
    expect(traceData.phase).toBe("join");

    const afterOpen = await get(`/api/messages/${session.id}`);
    const openHistory = (await afterOpen.json()) as {
      messages: { role: string; content: string }[];
    };
    expect(openHistory.messages.map((message) => message.role)).toEqual(["assistant"]);
    expect(openHistory.messages[0]?.content).toBe(OPENING);

    const reply = await post("/api/chat", {
      sessionId: session.id,
      content: "I am in the middle of a launch review and I keep defending the plan.",
      mode: "discover",
    });
    expect(reply.status).toBe(200);
    const replyChunks = parseUiMessageStream(await reply.text());
    expect(streamText(replyChunks)).toBe(MAPPED);
    expect(replyChunks.some((chunk) => chunk.type === "data-citation")).toBe(false);

    const afterReply = await get(`/api/messages/${session.id}`);
    const replyHistory = (await afterReply.json()) as {
      messages: { role: string; answer: { discover?: boolean; perspectives?: unknown } | null }[];
    };
    const spoken = replyHistory.messages.filter((message) => message.role === "assistant");
    expect(spoken.length).toBe(2);
    expect(spoken[1]?.answer?.discover).toBe(true);
    expect(spoken[1]?.answer?.perspectives).toBeUndefined();

    const beforeGuard = await messageCount(session.id);
    const switched = await post("/api/chat", {
      sessionId: session.id,
      content: "Switch this to ordinary advice.",
      mode: "advice",
    });
    expect(switched.status).toBe(400);
    expect(await messageCount(session.id)).toBe(beforeGuard);

    const shown = await post("/api/chat", {
      sessionId: session.id,
      content: "Show me the passage.",
      mode: "discover",
      showPassage: true,
    });
    expect(shown.status).toBe(200);
    const shownChunks = parseUiMessageStream(await shown.text());
    const citations = shownChunks.filter((chunk) => chunk.type === "data-citation");
    expect(citations.length).toBe(1);
    const citation = citations[0]?.data as { passageId: string; quote: string };
    expect(citation.passageId).toMatch(/^p_/);
    expect(citation.quote.length).toBeGreaterThan(10);

    const left = await post(`/api/discover/sessions/${session.id}/leave`);
    expect(left.status).toBe(200);
    expect(await left.json()).toEqual({ status: "declined", utterance: DECLINE });

    const again = await post(`/api/discover/sessions/${session.id}/leave`);
    expect(again.status).toBe(200);

    const afterLeave = await messageCount(session.id);
    const found = await post(`/api/discover/sessions/${session.id}/found`);
    expect(found.status).toBe(409);
    expect(await messageCount(session.id)).toBe(afterLeave);

    const stuck = await post("/api/chat", {
      sessionId: session.id,
      content: "I changed my mind, keep going.",
      mode: "discover",
    });
    expect(streamText(parseUiMessageStream(await stuck.text()))).toBe(DECLINE);
  }, 60_000);

  test("persian opening asks the day in persian", async () => {
    const created = await post("/api/discover/sessions", { knuId });
    expect(created.status).toBe(201);
    const session = (await created.json()) as { id: string };
    const opened = await post(`/api/discover/sessions/${session.id}/open`, { language: "fa" });
    expect(opened.status).toBe(200);
    expect(streamText(parseUiMessageStream(await opened.text()))).toBe(PERSIAN_DAY);
  });

  test("a yes to another question does not release the source", async () => {
    const created = await post("/api/discover/sessions", { knuId });
    const session = (await created.json()) as { id: string };
    const opened = await post(`/api/discover/sessions/${session.id}/open`);
    expect(streamText(parseUiMessageStream(await opened.text()))).toBe(OPENING);

    const reply = await post("/api/chat", {
      sessionId: session.id,
      content: "I am in the middle of a launch review and I keep defending the plan.",
      mode: "discover",
    });
    expect(streamText(parseUiMessageStream(await reply.text()))).toBe(MAPPED);

    const fact = "Mark the true distances before you plan the march.";
    const pivot =
      "That sounds like a lot to carry right now. Would it feel okay to set the work stuff aside for a minute and talk about something else?";
    const dumped = `You said: '${fact}' What fits with that and what does not?`;
    setMockScripts([
      {
        match: (req: MockChatRequest) => (req.system ?? "").includes("DISCOVER FORMULATE"),
        object: (req: MockChatRequest) => ({
          arousal: "regulated",
          rupture: "none",
          summarized: true,
          lastMoveResult: "partly",
          phase: "map",
          alliance: "working",
          known: [],
          ingredients: [
            { label: "what their week is full of", state: "open", span: "" },
            { label: "who is in the picture", state: "open", span: "" },
            { label: "what they want from this stretch", state: "open", span: "" },
          ],
          falsifier: "They describe a week this thinking cannot touch.",
          move: req.prompt.includes("Yeah sure") ? "offer_one_piece" : "ask_permission",
          intent: "Stay with the week they described.",
          anchor: "",
          plant: "What part of the week is heaviest?",
          successSignal: "They add one detail.",
          quoteText: null,
        }),
      },
      {
        match: (req: MockChatRequest) => (req.system ?? "").includes("DISCOVER SPEAK"),
        object: (req: MockChatRequest) => ({
          utterance: req.prompt.includes("Yeah sure") ? dumped : pivot,
          dropped: "",
        }),
      },
    ]);
    try {
      const aside = await post("/api/chat", {
        sessionId: session.id,
        content: "Yeah I mean a lot of work I can't even think clearly",
        mode: "discover",
      });
      const asideChunks = parseUiMessageStream(await aside.text());
      expect(streamText(asideChunks)).toBe(MAPPED);
      expect(asideChunks.some((chunk) => chunk.type === "data-citation")).toBe(false);

      const sure = await post("/api/chat", {
        sessionId: session.id,
        content: "Yeah sure bro",
        mode: "discover",
      });
      const sureChunks = parseUiMessageStream(await sure.text());
      const spoken = streamText(sureChunks);
      expect(sureChunks.some((chunk) => chunk.type === "data-citation")).toBe(false);
      expect(spoken).not.toContain("You said");
      expect(spoken).not.toContain(fact);
    } finally {
      setMockScripts(defaultMockScripts());
    }
  });
});
