import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  startStubProvider,
  takeClosedPort,
  STUB_EMBED_DIM,
  type StubProvider,
} from "./helpers/stub-provider";

/**
 * Phase 8 chaos suite (docs/09): every test runs against its OWN spawned
 * `bun src/index.ts` instance so crashes and provider outages never touch
 * the shared Playwright server or its corpus. Covered here:
 *
 * 1. kill -9 mid-ingest -> restart on the same db resumes the SAME job to
 *    `ready` with a complete, consistent passage set.
 * 2. reindex with changed content -> version bumps, old-version passages
 *    are retained but retired, unchanged regions keep their lineage_id,
 *    and a second reindex of identical bytes is a no-op.
 * 3. the Persian fixture still locates end to end (ingest -> search ->
 *    citation chip passage row locators == fixture oracle) and the emitted
 *    quote is a normalized substring of the stored passage (ANCHOR 1).
 * 4. the only chat provider is Z.AI. A stub stands in for it (and for
 *    embeddings). A closed llama.cpp chat port must not be dialed. The
 *    answer meta names zai and is not degraded.
 * 5. every model port closed -> the chat stream ends in an honest error
 *    part; no prose and no quotes are fabricated.
 */

// server spawns, kill windows, and full advice flows; the 30s default is
// far too tight for this file.
test.setTimeout(180_000);

const stub: { current: StubProvider | null } = { current: null };
const closedPorts: number[] = [];
const spawned: ChildProcess[] = [];
const chaosDbPaths: string[] = [];
const chaosUploads: string[] = [];

const CLOSED_CLOUD_A = () => closedPorts[0];
const CLOSED_CLOUD_B = () => closedPorts[1];
const CLOSED_ALL_C = () => closedPorts[2];
const CLOSED_ALL_D = () => closedPorts[3];

const BASE = (port: number): string => `http://127.0.0.1:${port}`;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

interface SourceView {
  id: string;
  status: string;
  version: number;
  contentHash: string | null;
  coverage: {
    pages: number;
    passages: { current: number; total: number };
    knus: { current: number; total: number };
  };
  jobs: { id: string; type: string; state: string; attempts: number; error: string | null }[];
}

interface MessageView {
  id: string;
  role: string;
  content: string;
  answer: {
    meta?: { mode?: string; confidence?: number; provider?: string; degraded?: boolean };
  } | null;
  quotes: { passageId: string; quote: string; verified: number }[];
}

interface PassageView {
  id: string;
  kind: string | null;
  pageFrom: number;
  lineFrom: number;
  pageTo: number;
  lineTo: number;
  text: string;
}

interface StreamPart {
  type: string;
  data?: Record<string, unknown>;
  errorText?: string;
}

interface PassageDbRow {
  id: string;
  lineage_id: string | null;
  hash: string | null;
  is_current: number;
}

const stderrTails = new Map<number, string>();

function spawnServer(opts: {
  port: number;
  dbPath: string;
  env?: Record<string, string>;
  /** false when restarting on purpose over an existing db (kill/resume) */
  fresh?: boolean;
}): ChildProcess {
  if (opts.fresh !== false) {
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(`${opts.dbPath}${suffix}`, { force: true });
    }
  }
  chaosDbPaths.push(opts.dbPath);
  const child = spawn("bun", ["src/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(opts.port),
      MENTOR_DB_PATH: opts.dbPath,
      MOCK_PROVIDERS: "1",
      ...opts.env,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  spawned.push(child);
  let tail = "";
  child.stderr?.on("data", (data: Buffer) => {
    tail = (tail + data.toString()).slice(-4000);
    stderrTails.set(opts.port, tail);
  });
  return child;
}

async function waitExited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
}

async function stopProc(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  const exited = waitExited(child);
  await Promise.race([exited, sleep(3_000)]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await exited;
}

async function waitHealthy(port: number, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE(port)}/api/health`);
      if (response.ok) return;
      lastError = `status ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await sleep(200);
  }
  throw new Error(
    `server on :${port} never became healthy (${lastError}); stderr: ${stderrTails.get(port) ?? ""}`,
  );
}

async function getJson<T>(port: number, requestPath: string): Promise<T> {
  const response = await fetch(`${BASE(port)}${requestPath}`);
  expect(response.status, `GET ${requestPath}`).toBe(200);
  return (await response.json()) as T;
}

async function postJson<T>(
  port: number,
  requestPath: string,
  body: unknown,
): Promise<{ status: number; body: T }> {
  const response = await fetch(`${BASE(port)}${requestPath}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const parsed = (await response.json()) as T;
  return { status: response.status, body: parsed };
}

async function createMentor(port: number, name: string): Promise<string> {
  const { status, body } = await postJson<{ id: string }>(port, "/api/mentors", { name });
  expect(status, "POST /api/mentors").toBe(201);
  return body.id;
}

async function uploadBytes(
  port: number,
  mentorId: string,
  fileName: string,
  bytes: Uint8Array,
  mimeType: string,
): Promise<{ sourceId: string; jobId: string | null; deduped: boolean }> {
  const form = new FormData();
  form.append("mentorId", mentorId);
  form.append(
    "file",
    new Blob([bytes as BlobPart], { type: mimeType }),
    fileName,
  );
  const response = await fetch(`${BASE(port)}/api/sources`, { method: "POST", body: form });
  expect([200, 201]).toContain(response.status);
  return (await response.json()) as { sourceId: string; jobId: string | null; deduped: boolean };
}

async function waitSourceStatus(
  port: number,
  sourceId: string,
  want: string,
  timeoutMs = 60_000,
): Promise<SourceView> {
  const deadline = Date.now() + timeoutMs;
  let last: SourceView | null = null;
  while (Date.now() < deadline) {
    const source = await getJson<SourceView>(port, `/api/sources/${sourceId}`);
    last = source;
    if (source.status === want) return source;
    if (source.status === "failed") {
      throw new Error(
        `source ${sourceId} failed: ${JSON.stringify(source.jobs)}; stderr: ${stderrTails.get(port) ?? ""}`,
      );
    }
    await sleep(300);
  }
  throw new Error(
    `source ${sourceId} never reached ${want} (last: ${last?.status ?? "?"}); stderr: ${stderrTails.get(port) ?? ""}`,
  );
}

/** Wait for one job row to settle (the source status alone can lag it). */
async function waitJobDone(port: number, jobId: string, timeoutMs = 60_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const response = await fetch(`${BASE(port)}/api/jobs/${jobId}`);
    if (response.ok) {
      const job = (await response.json()) as { state: string; error: string | null };
      last = job.state;
      if (job.state === "done") return job.state;
      if (job.state === "failed") {
        throw new Error(`job ${jobId} failed: ${job.error ?? "unknown"}`);
      }
    }
    await sleep(300);
  }
  throw new Error(`job ${jobId} never settled (last: ${last})`);
}

/** Open a session, stream one chat answer, and return the raw SSE text. */
async function chat(port: number, content: string, mode = "advice"): Promise<{ sessionId: string; raw: string }> {
  const session = await postJson<{ id: string }>(port, "/api/sessions", { mode });
  expect(session.status, "POST /api/sessions").toBe(201);
  const response = await fetch(`${BASE(port)}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId: session.body.id, content, mode }),
  });
  expect(response.status, "POST /api/chat").toBe(200);
  return { sessionId: session.body.id, raw: await response.text() };
}

function parseUiStream(raw: string): StreamPart[] {
  const parts: StreamPart[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (payload.length === 0 || payload === "[DONE]") continue;
    try {
      parts.push(JSON.parse(payload) as StreamPart);
    } catch {
      // keep-alive comments and non-JSON frames are not stream parts
    }
  }
  return parts;
}

async function lastAssistant(port: number, sessionId: string): Promise<MessageView> {
  const view = await getJson<{ messages: MessageView[] }>(port, `/api/messages/${sessionId}`);
  const assistant = view.messages.filter((message) => message.role === "assistant").at(-1);
  expect(assistant, "an assistant message exists").toBeTruthy();
  return assistant as MessageView;
}

/** ANCHOR normalization: casefold, straight quotes, collapsed whitespace. */
function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/** Read passage truth rows straight from the spawned server's sqlite. */
function readPassageRows(dbPath: string, sourceId: string): PassageDbRow[] {
  const script = `
    const { openDb } = await import("./src/db/client");
    const handle = openDb(process.env.MENTOR_DB_PATH);
    const rows = handle.sqlite
      .prepare("SELECT id, lineage_id, hash, is_current FROM passages WHERE source_id = ? ORDER BY id")
      .all(process.env.CHAOS_SOURCE_ID);
    console.log(JSON.stringify(rows));
    handle.sqlite.close();
  `;
  const out = execFileSync("bun", ["-e", script], {
    cwd: process.cwd(),
    env: { ...process.env, MENTOR_DB_PATH: dbPath, CHAOS_SOURCE_ID: sourceId },
    encoding: "utf8",
  });
  const lastLine = out.trim().split("\n").at(-1) ?? "[]";
  return JSON.parse(lastLine) as PassageDbRow[];
}

/** Long single-section markdown: ~50-token paragraphs -> many checkpointed batches. */
function killFixture(paragraphCount: number): Uint8Array {
  const paragraphs = Array.from(
    { length: paragraphCount },
    (_, i) => `Ground paragraph ${i + 1}. ${"Steady ground word ".repeat(14)}Marker ${i + 1}.`,
  );
  return new TextEncoder().encode(`# Kill Fixture\n\n${paragraphs.join("\n\n")}\n`);
}

test.beforeAll(async () => {
  stub.current = await startStubProvider();
  // bind-and-release: deterministic ports nothing listens on
  for (let i = 0; i < 4; i += 1) closedPorts.push(await takeClosedPort());
});

test.afterAll(async () => {
  for (const child of spawned) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  await Promise.all(spawned.map((child) => waitExited(child)));
  await stub.current?.close();
  for (const dbPath of chaosDbPaths) {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${dbPath}${suffix}`, { force: true });
  }
  for (const upload of new Set(chaosUploads)) {
    if (upload.startsWith("src_")) rmSync(path.join("data", "uploads", upload), { force: true });
  }
});

test("kill -9 mid-ingest: a restart resumes the same job to ready", async () => {
  const port = 3210;
  const dbPath = "data/chaos-kill.sqlite";
  const first = spawnServer({ port, dbPath, env: { MENTOR_TEST_INGEST_DELAY_MS: "300" } });
  await waitHealthy(port);

  const mentorId = await createMentor(port, "Kill Mentor");
  const bytes = killFixture(400);
  const upload = await uploadBytes(port, mentorId, "kill-fixture.md", bytes, "text/markdown");
  expect(upload.jobId, "an ingest job was enqueued").toBeTruthy();
  const jobId = upload.jobId as string;
  chaosUploads.push(`${upload.sourceId}.md`);

  // Poll until the first batch is checkpointed, then SIGKILL mid-run (the
  // delay hook stretches the passages stage to ~300ms per batch).
  const deadline = Date.now() + 60_000;
  let killed = false;
  let observedTotal = 0;
  while (Date.now() < deadline) {
    const source = await getJson<SourceView>(port, `/api/sources/${upload.sourceId}`);
    observedTotal = source.coverage.passages.total;
    const job = source.jobs.find((entry) => entry.id === jobId);
    if (observedTotal >= 10 && job?.state === "running") {
      first.kill("SIGKILL");
      killed = true;
      break;
    }
    if (job?.state === "done") break;
    await sleep(50);
  }
  expect(
    killed,
    `ingest finished before the SIGKILL (passages: ${observedTotal}); stderr: ${stderrTails.get(port) ?? ""}`,
  ).toBe(true);
  await waitExited(first);

  // Restart on the same db WITHOUT the delay hook: the orphaned job must be
  // reclaimed and resumed from its checkpoint, not restarted as a new job.
  const second = spawnServer({ port, dbPath, fresh: false });
  await waitHealthy(port);
  const source = await waitSourceStatus(port, upload.sourceId, "ready", 90_000);

  expect(source.jobs.find((entry) => entry.id === jobId)?.state).toBe("done");
  expect(source.version).toBe(1);
  expect(source.contentHash).toBe(sha256(bytes));
  expect(source.coverage.passages.total).toBeGreaterThanOrEqual(10);
  expect(source.coverage.passages.current).toBe(source.coverage.passages.total);
  await stopProc(second);
});

test.describe("reindex lineage + Persian locating (shared mock server)", () => {
  const port = 3310;
  const dbPath = "data/chaos-mock.sqlite";
  let child: ChildProcess;

  test.beforeAll(async () => {
    child = spawnServer({ port, dbPath });
    await waitHealthy(port);
  });

  test.afterAll(async () => {
    await stopProc(child);
  });

  test("reindex with changed content bumps the version and preserves lineage", async () => {
    const mentorId = await createMentor(port, "Reindex Mentor");
    const original = new Uint8Array(readFileSync(path.join(process.cwd(), "fixtures", "phase2", "notes.md")));
    const upload = await uploadBytes(port, mentorId, "notes.md", original, "text/markdown");
    chaosUploads.push(`${upload.sourceId}.md`);
    const v1 = await waitSourceStatus(port, upload.sourceId, "ready");
    expect(v1.version).toBe(1);

    const v1Rows = readPassageRows(dbPath, upload.sourceId);
    expect(v1Rows.length).toBeGreaterThan(0);
    expect(v1Rows.every((row) => row.is_current === 1)).toBe(true);

    // change the saved upload behind the API: original text untouched, new
    // section appended, so every v1 text region must survive into v2
    const appended = new TextEncoder().encode(
      "\n\n## Revised Ground\n\nThe revised ground rewards patience before the march. ".repeat(6) +
        "A changed chapter closes the reindex fixture.\n",
    );
    const changed = new Uint8Array(original.length + appended.length);
    changed.set(original, 0);
    changed.set(appended, original.length);
    writeFileSync(path.join(process.cwd(), "data", "uploads", `${upload.sourceId}.md`), changed);

    const reindex = await postJson<{ noop: boolean; jobId: string | null }>(
      port,
      `/api/sources/${upload.sourceId}/reindex`,
      {},
    );
    expect(reindex.body.noop).toBe(false);
    expect(reindex.body.jobId).toBeTruthy();
    // the source row still says "ready" from v1 until the worker claims the
    // job; settle on the JOB first, then read the source
    await waitJobDone(port, reindex.body.jobId as string);

    const v2 = await waitSourceStatus(port, upload.sourceId, "ready");
    expect(v2.version).toBe(2);
    expect(v2.contentHash).toBe(sha256(changed));
    expect(v2.coverage.passages.total).toBeGreaterThan(v1.coverage.passages.total);
    // after a reindex the retired v1 rows remain in the truth table, so
    // total == current + retired, and retired == the previous version size
    expect(v2.coverage.passages.total - v2.coverage.passages.current).toBe(
      v1.coverage.passages.total,
    );

    const v2Rows = readPassageRows(dbPath, upload.sourceId);
    const v2Current = v2Rows.filter((row) => row.is_current === 1);
    const v2Retired = v2Rows.filter((row) => row.is_current === 0);
    // old-version rows are retired, never deleted: past citations keep resolving
    expect(v2Retired.length).toBe(v1Rows.length);
    expect(v2Current.length).toBe(v2.coverage.passages.current);

    // unchanged regions keep the previous version's lineage identity
    const v2ByHash = new Map(v2Current.map((row) => [row.hash, row]));
    let lineageKept = 0;
    for (const row of v1Rows) {
      const carried = v2ByHash.get(row.hash);
      expect(carried, `unchanged region ${row.id} missing from the new version`).toBeTruthy();
      expect(carried?.lineage_id).toBe(row.lineage_id ?? row.id);
      lineageKept += 1;
    }
    expect(lineageKept).toBe(v1Rows.length);
    expect(v2Current.length).toBeGreaterThan(lineageKept);

    // a retired v1 passage row is still fetchable through the passage API
    const retired = await getJson<PassageView>(port, `/api/passages/${v1Rows[0].id}`);
    expect(retired.id).toBe(v1Rows[0].id);

    // identical bytes + identical policy composite -> the idempotent no-op
    const again = await postJson<{ noop: boolean; jobId: string | null }>(
      port,
      `/api/sources/${upload.sourceId}/reindex`,
      {},
    );
    expect(again.body.noop).toBe(true);
    expect(again.body.jobId).toBeNull();
  });

  test("Persian fixture still locates: oracle locators and a verbatim quote", async () => {
    const fixture = readFileSync(path.join(process.cwd(), "fixtures", "phase2", "persian.md"));
    const oracle = JSON.parse(
      readFileSync(path.join(process.cwd(), "fixtures", "phase2", "persian.oracle.json"), "utf8"),
    ) as {
      expectations: { contains: string; pageFrom: number; lineFrom: number; pageTo: number; lineTo: number }[];
    };
    const expected = oracle.expectations[0];

    const mentorId = await createMentor(port, "Hafez");
    const upload = await uploadBytes(port, mentorId, "persian.md", new Uint8Array(fixture), "text/markdown");
    chaosUploads.push(`${upload.sourceId}.md`);
    const source = await waitSourceStatus(port, upload.sourceId, "ready");
    expect(source.coverage.passages.total).toBeGreaterThan(0);

    const { raw } = await chat(port, "چگونه پیش از تصمیم آرامش پیدا کنم؟");
    const citations = parseUiStream(raw).filter((part) => part.type === "data-citation");
    expect(citations.length, "the Persian answer cites at least one passage").toBeGreaterThanOrEqual(1);

    const citation = citations[0].data as { passageId: string; quote: string };
    expect(citation.passageId).toMatch(/^p_/);

    const passage = await getJson<PassageView>(port, `/api/passages/${citation.passageId}`);
    expect(passage.kind).toBe("markdown");
    expect(passage.pageFrom).toBe(expected.pageFrom);
    expect(passage.lineFrom).toBe(expected.lineFrom);
    expect(passage.pageTo).toBe(expected.pageTo);
    expect(passage.lineTo).toBe(expected.lineTo);
    expect(normalize(passage.text)).toContain(normalize(expected.contains));

    // ANCHOR invariant 1 on the Persian path: the emitted quote is a
    // normalized substring of the stored passage, or it would not stream
    expect(normalize(passage.text)).toContain(normalize(citation.quote));
  });
});

test("chat goes to the single Z.AI endpoint, not a closed local chat port", async () => {
  const port = 3410;
  const dbPath = "data/chaos-degraded.sqlite";
  const localStub = stub.current as StubProvider;
  const child = spawnServer({
    port,
    dbPath,
    env: {
      MOCK_PROVIDERS: "",
      ZAI_API_KEY: "chaos-stub-key",
      ZAI_BASE_URL: `http://127.0.0.1:${localStub.port}/v1`,
      AVALAI_API_KEY: "chaos-closed-port",
      AVALAI_BASE_URL: `http://127.0.0.1:${CLOSED_CLOUD_B()}/v1`,
      // Closed on purpose: the default chain must not dial llama.cpp chat.
      LLAMACPP_CHAT_URL: `http://127.0.0.1:${CLOSED_CLOUD_A()}/v1`,
      LLAMACPP_EMBED_URL: `http://127.0.0.1:${localStub.port}/v1`,
      EMBED_DIM: String(STUB_EMBED_DIM),
      MODEL_SYNTHESIS: "glm-5.3-flash",
    },
  });
  await waitHealthy(port);

  const health = await getJson<{ providers: string; mock: boolean }>(port, "/api/health");
  expect(health.providers).toBe("live");
  expect(health.mock).toBe(false);

  // ingestion runs fully against the local host while the cloud ports are closed
  const mentorId = await createMentor(port, "Degraded Mentor");
  const notes = new Uint8Array(readFileSync(path.join(process.cwd(), "fixtures", "phase2", "notes.md")));
  const upload = await uploadBytes(port, mentorId, "notes.md", notes, "text/markdown");
  chaosUploads.push(`${upload.sourceId}.md`);
  const source = await waitSourceStatus(port, upload.sourceId, "ready");
  expect(source.coverage.passages.total).toBeGreaterThan(0);

  const { sessionId, raw } = await chat(
    port,
    "I must make a decision about my plan at work, and my patience and temper are gone with my team.",
  ).catch((error: unknown) => {
    throw new Error(
      `chat over the degraded chain failed: ${error instanceof Error ? error.message : String(error)}; server stderr: ${stderrTails.get(port) ?? ""}`,
    );
  });
  expect(raw, "no error part may stream when the local host answers").not.toContain('"type":"error"');

  const assistant = await lastAssistant(port, sessionId);
  expect(assistant.content.length).toBeGreaterThan(40);
  // honest degraded meta: the answer names the provider that served it and
  // admits the synthesis chain fell back off its cloud head
  expect(assistant.answer?.meta?.provider).toBe("zai");
  expect(assistant.answer?.meta?.degraded).toBe(false);
  expect(assistant.answer?.meta?.mode).toBe("grounded");
  expect(assistant.quotes.filter((quote) => quote.verified === 1).length).toBeGreaterThanOrEqual(1);
  await stopProc(child);
});

test("every model port closed: an honest error part, never a fabricated answer", async () => {
  const port = 3510;
  const dbPath = "data/chaos-alldown.sqlite";
  const child = spawnServer({
    port,
    dbPath,
    env: {
      MOCK_PROVIDERS: "",
      ZAI_API_KEY: "chaos-closed-port",
      ZAI_BASE_URL: `http://127.0.0.1:${CLOSED_CLOUD_A()}/v1`,
      AVALAI_API_KEY: "chaos-closed-port",
      AVALAI_BASE_URL: `http://127.0.0.1:${CLOSED_CLOUD_B()}/v1`,
      LLAMACPP_CHAT_URL: `http://127.0.0.1:${CLOSED_ALL_C()}/v1`,
      LLAMACPP_EMBED_URL: `http://127.0.0.1:${CLOSED_ALL_D()}/v1`,
      EMBED_DIM: String(STUB_EMBED_DIM),
    },
  });
  await waitHealthy(port);

  const { sessionId, raw } = await chat(port, "What should I do about my team?");
  expect(raw, "the UI stream carries an error part").toContain('"type":"error"');
  expect(raw, "no citation may stream without evidence").not.toContain('"data-citation"');

  const assistant = await lastAssistant(port, sessionId);
  expect(assistant.content).toBe("");
  expect(assistant.quotes).toHaveLength(0);
  await stopProc(child);
});
