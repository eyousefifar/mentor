import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { clearMockScripts, setMockScripts } from "../providers/mock";
import { defaultMockScripts } from "../agent/mock-scripting";
import { drainJobs } from "../jobs/queue";
import { makeTestDb, type TestDb } from "../test-support";
import { createApiApp } from "./index";
import { insertMessage } from "../chat/store";
import { insertMemoryFact } from "../db/repositories/memory-facts";
import { latestReflection } from "../db/repositories/reflections";
import { listThemes } from "../db/repositories/themes";

/**
 * docs/01 API surface for Phase 5: GET/PATCH/DELETE /memory, POST /reflect
 * (manual reflection through the job queue), GET /debug/memory (the exact
 * injection block, docs/09 phase 5 accept).
 */

describe("memory API", () => {
  let db: TestDb;
  let app: ReturnType<typeof createApiApp>;
  let activeId: string;
  let flaggedId: string;

  const request = async (
    path: string,
    init?: { method?: string; body?: unknown },
  ): Promise<Response> =>
    app.handle(
      new Request(`http://localhost${path}`, {
        method: init?.method ?? "GET",
        headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
        body: init?.body === undefined ? undefined : JSON.stringify(init.body),
      }),
    );

  beforeAll(() => {
    db = makeTestDb("mentor-memory-api");
    app = createApiApp({ db: db.handle });
    activeId = insertMemoryFact(db.handle, {
      type: "relationship",
      subject: "manager",
      predicate: "manager is",
      content: "User's manager is Amir.",
      confidence: 0.8,
    }).id;
    flaggedId = insertMemoryFact(db.handle, {
      type: "preference",
      subject: "user",
      predicate: "prefers",
      content: "User might prefer written feedback.",
      confidence: 0.45,
      status: "flagged",
    }).id;
    setMockScripts(defaultMockScripts());
  });

  afterAll(() => {
    clearMockScripts();
    db.close();
  });

  test("GET /api/memory lists facts with a flagged count", async () => {
    const response = await request("/api/memory");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      facts: { id: string; status: string; validity: string }[];
      flaggedCount: number;
    };
    expect(body.facts).toHaveLength(2);
    expect(body.flaggedCount).toBe(1);
    expect(body.facts.find((fact) => fact.id === flaggedId)?.status).toBe("flagged");
    expect(body.facts[0].validity).toMatch(/->/);
  });

  test("GET /api/memory filters by status", async () => {
    const response = await request("/api/memory?status=flagged");
    const body = (await response.json()) as { facts: { id: string }[] };
    expect(body.facts).toHaveLength(1);
    expect(body.facts[0].id).toBe(flaggedId);
  });

  test("PATCH keeps a flagged fact and writes an audit row", async () => {
    const response = await request(`/api/memory/${flaggedId}`, {
      method: "PATCH",
      body: { status: "active" },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { fact: { status: string }; event: { reason: string } };
    expect(body.fact.status).toBe("active");
    expect(body.event.reason).toBe("manual:keep");

    const detail = await request(`/api/memory/${flaggedId}`);
    const detailBody = (await detail.json()) as { events: { op: string; reason: string }[] };
    expect(detailBody.events.some((event) => event.reason === "manual:keep")).toBe(true);
  });

  test("PATCH rejects an invalid body", async () => {
    const response = await request(`/api/memory/${activeId}`, {
      method: "PATCH",
      body: { status: "bananas" },
    });
    expect(response.status).toBe(400);
  });

  test("DELETE archives a fact and leaves a DELETE audit row", async () => {
    const response = await request(`/api/memory/${activeId}`, { method: "DELETE" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { fact: { status: string }; eventId: string };
    expect(body.fact.status).toBe("expired");
    const detail = await request(`/api/memory/${activeId}`);
    const detailBody = (await detail.json()) as { events: { op: string }[] };
    expect(detailBody.events.some((event) => event.op === "DELETE")).toBe(true);
  });

  test("DELETE of an unknown fact 404s", async () => {
    const response = await request("/api/memory/f_missing", { method: "DELETE" });
    expect(response.status).toBe(404);
  });

  test("POST /api/reflect runs through the queue and promotes a theme", async () => {
    // two active manager-subject facts in the period -> the mock reflection
    // clusters them and promotes a theme
    insertMemoryFact(db.handle, {
      type: "relationship",
      subject: "manager",
      predicate: "manager is",
      content: "User's manager is Parisa.",
      confidence: 0.8,
    });
    insertMemoryFact(db.handle, {
      type: "relationship",
      subject: "manager",
      predicate: "manager is",
      content: "User's manager Parisa sets aggressive deadlines.",
      confidence: 0.8,
    });

    const response = await request("/api/reflect", { method: "POST" });
    expect(response.status).toBe(202);
    const { jobId } = (await response.json()) as { jobId: string };

    let state = "";
    for (let attempt = 0; attempt < 100; attempt++) {
      await drainJobs(db.handle); // no background worker in unit tests
      const jobResponse = await request(`/api/jobs/${jobId}`);
      state = ((await jobResponse.json()) as { state: string }).state;
      if (state === "done" || state === "failed") break;
      await Bun.sleep(50);
    }
    expect(state).toBe("done");

    const themes = listThemes(db.handle);
    expect(themes.length).toBeGreaterThan(0);
    expect(latestReflection(db.handle)).not.toBeNull();

    const debug = await request("/api/debug/memory?query=manager");
    const debugBody = (await debug.json()) as { themeLine: string | null; block: string };
    expect(debugBody.themeLine).toContain("Theme (last reflection)");
    expect(debugBody.block).toContain("Theme (last reflection)");
  });

  test("GET /api/debug/memory returns the injection block", async () => {
    const response = await request("/api/debug/memory?query=conflict with my manager");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      query: string;
      block: string;
      core: string;
      approxTokens: number;
      facts: unknown[];
      relevance: { id: string; score: number; included: boolean }[];
    };
    expect(body.query).toBe("conflict with my manager");
    expect(typeof body.block).toBe("string");
    expect(typeof body.core).toBe("string");
    expect(body.approxTokens).toBeLessThanOrEqual(600);
    expect(Array.isArray(body.facts)).toBe(true);
    expect(Array.isArray(body.relevance)).toBe(true);
  });

  test("POST /api/sessions/:id/close runs the pipeline over the session tail", async () => {
    // docs/05: Extract->Decide->Ops runs again at session close; the close
    // pass uses a larger tail window than the per-exchange trigger.
    const sessionResponse = await request("/api/sessions", {
      method: "POST",
      body: { mode: "advice" },
    });
    const { id: sessionId } = (await sessionResponse.json()) as { id: string };
    const closeName = `Helga_${Date.now()}`;
    insertMessage(db.handle, {
      sessionId,
      role: "user",
      content: `My manager is ${closeName} and I avoid conflict.`,
    });

    const close = await request(`/api/sessions/${sessionId}/close`, { method: "POST" });
    expect(close.status).toBe(200);
    const closeBody = (await close.json()) as {
      sessionId: string;
      ran: boolean;
      applied: number;
      newFactIds: string[];
    };
    expect(closeBody.sessionId).toBe(sessionId);
    expect(closeBody.ran).toBe(true);
    expect(closeBody.applied).toBeGreaterThan(0);
    expect(closeBody.newFactIds.length).toBeGreaterThan(0);

    const detail = (await (await request(`/api/memory/${closeBody.newFactIds[0]}`)).json()) as {
      fact: { status: string; sourceMessageId: string | null };
    };
    expect(detail.fact.status).toBe("active");

    // idempotent: a second close only yields SKIP duplicates
    const again = await request(`/api/sessions/${sessionId}/close`, { method: "POST" });
    expect(again.status).toBe(200);
    const againBody = (await again.json()) as { ran: boolean; newFactIds: string[] };
    expect(againBody.ran).toBe(true);
    expect(againBody.newFactIds).toHaveLength(0);

    const unknown = await request("/api/sessions/s_missing/close", { method: "POST" });
    expect(unknown.status).toBe(404);
  });
});
