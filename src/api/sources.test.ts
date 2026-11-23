import { existsSync } from "node:fs";
import { afterEach, describe, expect, test } from "bun:test";
import { drainJobs } from "../jobs/queue";
import { registerSource } from "../ingest/register";
import { getJob } from "../db/repositories/jobs";
import { uploadPathFor } from "../ingest/uploads";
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

  test("DELETE removes the source, its index, the upload, and leaves another source", async () => {
    const { app, handle } = setup();
    const notes = await readFixture("notes.md");
    const captions = await readFixture("captions.vtt");
    const notesRes = await (
      await app.handle(
        multipartRequest(
          "http://localhost/api/sources",
          { mentorId: "m_sun" },
          { name: "notes.md", bytes: notes, type: "text/markdown" },
        ),
      )
    ).json();
    const captionsRes = await (
      await app.handle(
        multipartRequest(
          "http://localhost/api/sources",
          { mentorId: "m_sun" },
          { name: "captions.vtt", bytes: captions, type: "text/vtt" },
        ),
      )
    ).json();
    await drainJobs(handle.handle);

    const passage = handle.handle.sqlite
      .query("SELECT id FROM passages WHERE source_id = ?")
      .get(notesRes.sourceId) as { id: string };
    handle.handle.sqlite
      .query("INSERT INTO quotes (id, passage_id, quote, verified) VALUES (?, ?, ?, 1)")
      .run("q_test", passage.id, "the map");
    const upload = uploadPathFor(handle.uploadDir, notesRes.sourceId, "markdown");
    expect(existsSync(upload)).toBe(true);
    expect(count(handle, "passages_fts")).toBeGreaterThan(0);

    const response = await app.handle(
      new Request(`http://localhost/api/sources/${notesRes.sourceId}`, { method: "DELETE" }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true });
    expect(existsSync(upload)).toBe(false);

    const missing = await app.handle(new Request(`http://localhost/api/sources/${notesRes.sourceId}`));
    expect(missing.status).toBe(404);
    expect(countWhere(handle, "passages", notesRes.sourceId)).toBe(0);
    expect(countWhere(handle, "knowledge_units", notesRes.sourceId)).toBe(0);
    expect(countWhere(handle, "pages", notesRes.sourceId)).toBe(0);
    expect(countWhere(handle, "passage_vec_fallback", notesRes.sourceId)).toBe(0);
    expect(countWhere(handle, "knu_vec_fallback", notesRes.sourceId)).toBe(0);
    expect(count(handle, "quotes")).toBe(0);
    const jobsLeft = handle.handle.sqlite
      .query("SELECT COUNT(*) AS n FROM jobs WHERE json_extract(payload_json, '$.sourceId') = ?")
      .get(notesRes.sourceId) as { n: number };
    expect(jobsLeft.n).toBe(0);
    // FTS is trigger-maintained: the deleted note's rows are gone, captions remain.
    expect(countWhere(handle, "passages", captionsRes.sourceId)).toBeGreaterThan(0);
    const fts = count(handle, "passages_fts");
    expect(fts).toBe(count(handle, "passages"));

    const again = await app.handle(
      new Request(`http://localhost/api/sources/${notesRes.sourceId}`, { method: "DELETE" }),
    );
    expect(again.status).toBe(404);
  });

  test("DELETE of a queued source is not recreated when the worker drains", async () => {
    const { app, handle } = setup();
    const notes = await readFixture("notes.md");
    const registered = await (
      await app.handle(
        multipartRequest(
          "http://localhost/api/sources",
          { mentorId: "m_sun" },
          { name: "notes.md", bytes: notes, type: "text/markdown" },
        ),
      )
    ).json();
    const response = await app.handle(
      new Request(`http://localhost/api/sources/${registered.sourceId}`, { method: "DELETE" }),
    );
    expect(response.status).toBe(200);
    await drainJobs(handle.handle);
    const missing = await app.handle(new Request(`http://localhost/api/sources/${registered.sourceId}`));
    expect(missing.status).toBe(404);
    expect(countWhere(handle, "passages", registered.sourceId)).toBe(0);
    expect(existsSync(uploadPathFor(handle.uploadDir, registered.sourceId, "markdown"))).toBe(false);
  });

  test("bulk delete removes only the chosen sources and their uploads", async () => {
    const { app, handle } = setup();
    const notes = await readFixture("notes.md");
    const captions = await readFixture("captions.vtt");
    const article = await readFixture("article.html");
    const ids: string[] = [];
    for (const file of [
      { name: "notes.md", bytes: notes, type: "text/markdown" },
      { name: "captions.vtt", bytes: captions, type: "text/vtt" },
      { name: "article.html", bytes: article, type: "text/html" },
    ]) {
      const response = await app.handle(
        multipartRequest("http://localhost/api/sources", { mentorId: "m_sun" }, file),
      );
      expect(response.status).toBe(201);
      ids.push(((await response.json()) as { sourceId: string }).sourceId);
    }
    await drainJobs(handle.handle);
    const response = await app.handle(
      new Request("http://localhost/api/sources/bulk-delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: [ids[0], ids[1], "s_missing"] }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: 2 });
    expect(countWhere(handle, "passages", ids[0]!)).toBe(0);
    expect(countWhere(handle, "passages", ids[2]!)).toBeGreaterThan(0);
    expect(existsSync(uploadPathFor(handle.uploadDir, ids[0]!, "markdown"))).toBe(false);
    expect(existsSync(uploadPathFor(handle.uploadDir, ids[2]!, "web_article"))).toBe(true);
  });

  test("DELETE /mentors/:id removes that mentor, its sources, and its upload", async () => {
    const { app, handle } = setup();
    createMentor(handle.handle, "m_other", "Seneca");
    const notes = await readFixture("notes.md");
    const captions = await readFixture("captions.vtt");
    const sun = await (
      await app.handle(
        multipartRequest(
          "http://localhost/api/sources",
          { mentorId: "m_sun" },
          { name: "notes.md", bytes: notes, type: "text/markdown" },
        ),
      )
    ).json();
    const other = await (
      await app.handle(
        multipartRequest(
          "http://localhost/api/sources",
          { mentorId: "m_other" },
          { name: "captions.vtt", bytes: captions, type: "text/vtt" },
        ),
      )
    ).json();
    await drainJobs(handle.handle);
    const response = await app.handle(
      new Request("http://localhost/api/mentors/m_sun", { method: "DELETE" }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: true, sources: 1 });
    expect(countWhere(handle, "passages", sun.sourceId)).toBe(0);
    expect(countWhere(handle, "passages", other.sourceId)).toBeGreaterThan(0);
    expect(existsSync(uploadPathFor(handle.uploadDir, sun.sourceId, "markdown"))).toBe(false);
    const gone = await app.handle(new Request("http://localhost/api/mentors/m_sun", { method: "DELETE" }));
    expect(gone.status).toBe(404);
  });

  test("POST /reset clears mentors, sources, chats, memory, and uploads", async () => {
    const { app, handle } = setup();
    const notes = await readFixture("notes.md");
    const uploaded = await (
      await app.handle(
        multipartRequest(
          "http://localhost/api/sources",
          { mentorId: "m_sun" },
          { name: "notes.md", bytes: notes, type: "text/markdown" },
        ),
      )
    ).json();
    await drainJobs(handle.handle);
    handle.handle.sqlite.exec(`
      INSERT INTO sessions (id, mode, created_at) VALUES ('sess_reset', 'advice', '2020-01-01T00:00:00.000Z');
      INSERT INTO messages (id, session_id, role, content, created_at)
        VALUES ('msg_reset', 'sess_reset', 'user', 'hello', '2020-01-01T00:00:00.000Z');
      INSERT INTO memory_facts (id, content, status, created_at)
        VALUES ('fact_reset', 'likes written feedback', 'active', '2020-01-01T00:00:00.000Z');
    `);
    const response = await app.handle(new Request("http://localhost/api/reset", { method: "POST" }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.sources).toBe(1);
    expect(body.mentors).toBe(1);
    expect(count(handle, "mentors")).toBe(0);
    expect(count(handle, "sources")).toBe(0);
    expect(count(handle, "passages")).toBe(0);
    expect(count(handle, "sessions")).toBe(0);
    expect(count(handle, "messages")).toBe(0);
    expect(count(handle, "memory_facts")).toBe(0);
    expect(existsSync(uploadPathFor(handle.uploadDir, uploaded.sourceId, "markdown"))).toBe(false);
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

function count(db: TestDb, table: string): number {
  const row = db.handle.sqlite.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
  return row.n;
}

function countWhere(db: TestDb, table: string, sourceId: string): number {
  const row = db.handle.sqlite
    .query(`SELECT COUNT(*) AS n FROM ${table} WHERE source_id = ?`)
    .get(sourceId) as { n: number };
  return row.n;
}
