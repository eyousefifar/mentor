import { afterEach, describe, expect, test } from "bun:test";
import { drainJobs } from "../jobs/queue";
import { registerSource } from "../ingest/register";
import { getJob } from "../db/repositories/jobs";
import { createMentor, makeTestDb, readFixture, type TestDb } from "../test-support";
import { createApiApp } from "./index";

function multipartRequest(url: string, fields: Record<string, string>, file?: { name: string; bytes: Uint8Array; type: string }) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  if (file) {
    form.append(
      "file",
      new File([file.bytes.slice().buffer as ArrayBuffer], file.name, { type: file.type }),
    );
  }
  return new Request(url, { method: "POST", body: form });
}

describe("sources + mentors + jobs API", () => {
  let db: TestDb | null = null;

  afterEach(() => {
    db?.close();
    db = null;
  });

  function setup(): { app: ReturnType<typeof createApiApp>; handle: TestDb } {
    db = makeTestDb("mentor-api");
    createMentor(db.handle, "m_sun", "Sun Tzu");
    return {
      app: createApiApp({ db: db.handle, uploadDir: db.uploadDir }),
      handle: db,
    };
  }

  test("POST /mentors creates a mentor", async () => {
    const { app } = setup();
    const response = await app.handle(
      new Request("http://localhost/api/mentors", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Marcus Aurelius", bio: "Stoa" }),
      }),
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.id).toMatch(/^men_/);
    expect(body.name).toBe("Marcus Aurelius");
  });

  test("POST /mentors rejects an empty name with 400", async () => {
    const { app } = setup();
    const response = await app.handle(
      new Request("http://localhost/api/mentors", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "" }),
      }),
    );
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toBeDefined();
  });

  test("multipart upload ingests end to end and coverage is reported", async () => {
    const { app } = setup();
    const bytes = await readFixture("notes.md");
    const response = await app.handle(
      multipartRequest(
        "http://localhost/api/sources",
        { mentorId: "m_sun", title: "Strategy notes" },
        { name: "notes.md", bytes, type: "text/markdown" },
      ),
    );
    expect(response.status).toBe(201);
    const registered = await response.json();
    expect(registered.sourceId).toMatch(/^s_/);
    expect(registered.jobId).toMatch(/^j_/);
    expect(registered.deduped).toBe(false);

    // no worker runs in the test; drain explicitly
    const summary = await drainJobs(db!.handle);
    expect(summary.processed[0]?.state).toBe("done");

    const status = await app.handle(new Request(`http://localhost/api/sources/${registered.sourceId}`));
    expect(status.status).toBe(200);
    const body = await status.json();
    expect(body.status).toBe("ready");
    expect(body.kind).toBe("markdown");
    expect(body.title).toBe("Strategy notes");
    expect(body.coverage.pages).toBe(1);
    expect(body.coverage.passages.current).toBeGreaterThan(0);
    expect(body.coverage.passages.tokens).toBeGreaterThan(0);
    expect(body.jobs.some((j: { id: string }) => j.id === registered.jobId)).toBe(true);
  });

  test("re-uploading identical bytes dedupes without a new job", async () => {
    const { app } = setup();
    const bytes = await readFixture("captions.vtt");
    const first = await (
      await app.handle(
        multipartRequest(
          "http://localhost/api/sources",
          { mentorId: "m_sun" },
          { name: "captions.vtt", bytes, type: "text/vtt" },
        ),
      )
    ).json();
    await drainJobs(db!.handle);

    const secondResponse = await app.handle(
      multipartRequest(
        "http://localhost/api/sources",
        { mentorId: "m_sun" },
        { name: "captions.vtt", bytes, type: "text/vtt" },
      ),
    );
    expect(secondResponse.status).toBe(200); // dedupe is not a creation
    const second = await secondResponse.json();
    expect(second.deduped).toBe(true);
    expect(second.sourceId).toBe(first.sourceId);
    expect(second.jobId).toBeNull();
  });

  test("upload for an unknown mentor is a 404", async () => {
    const { app } = setup();
    const response = await app.handle(
      multipartRequest(
        "http://localhost/api/sources",
        { mentorId: "m_ghost" },
        { name: "notes.md", bytes: new TextEncoder().encode("# hi"), type: "text/markdown" },
      ),
    );
    expect(response.status).toBe(404);
  });

  test("upload without a determinable kind is a 400", async () => {
    const { app } = setup();
    const response = await app.handle(
      multipartRequest(
        "http://localhost/api/sources",
        { mentorId: "m_sun" },
        { name: "blob.bin", bytes: new TextEncoder().encode("\x00\x01\x02"), type: "application/octet-stream" },
      ),
    );
    expect(response.status).toBe(400);
  });

  test("json url registration is accepted for web articles", async () => {
    const { app } = setup();
    const response = await app.handle(
      new Request("http://localhost/api/sources", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mentorId: "m_sun",
          url: "http://127.0.0.1:1/nothing",
          title: "Unreachable article",
        }),
      }),
    );
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.jobId).toMatch(/^j_/);
    // The job fetches at run time and fails honestly (offline in tests).
    await drainJobs(db!.handle);
    const job = getJob(db!.handle, body.jobId);
    expect(job?.state).toBe("failed");
  });

  test("reindex of a ready unchanged source is a noop", async () => {
    const { app } = setup();
    const bytes = await readFixture("notes.md");
    const registered = await (
      await app.handle(
        multipartRequest(
          "http://localhost/api/sources",
          { mentorId: "m_sun" },
          { name: "notes.md", bytes, type: "text/markdown" },
        ),
      )
    ).json();
    await drainJobs(db!.handle);

    const response = await app.handle(
      new Request(`http://localhost/api/sources/${registered.sourceId}/reindex`, { method: "POST" }),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.noop).toBe(true);
    expect(body.jobId).toBeNull();
  });

  test("GET /sources/:id returns 404 for unknown ids", async () => {
    const { app } = setup();
    const response = await app.handle(new Request("http://localhost/api/sources/s_nope"));
    expect(response.status).toBe(404);
  });

  test("GET /jobs lists recent jobs with state", async () => {
    const { app } = setup();
    const bytes = await readFixture("captions.vtt");
    const registered = await registerSource({
      db: db!.handle,
      mentorId: "m_sun",
      bytes,
      fileName: "captions.vtt",
      uploadDir: db!.uploadDir,
    });
    await drainJobs(db!.handle);
    const response = await app.handle(new Request("http://localhost/api/jobs"));
    expect(response.status).toBe(200);
    const body = await response.json();
    const row = body.jobs.find((j: { id: string }) => j.id === registered.jobId);
    expect(row?.state).toBe("done");
    expect(row?.attempts).toBe(1);
  });

  test("registerSource direct call stays available for service callers", async () => {
    const { handle } = setup();
    const registered = await registerSource({
      db: handle.handle,
      mentorId: "m_sun",
      bytes: new TextEncoder().encode("# Direct call\n\nSome text here."),
      fileName: "direct.md",
      uploadDir: handle.uploadDir,
    });
    expect(registered.jobId).toMatch(/^j_/);
    expect(handle.uploadDir).toContain("uploads");
  });
});
