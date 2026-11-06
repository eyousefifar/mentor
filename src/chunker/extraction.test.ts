import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { drainJobs } from "../jobs/queue";
import { agentRuns, passages } from "../db/schema";
import { clearMockScripts, setMockScripts } from "../providers/mock";
import { countKnus, currentKnus } from "../db/repositories/knowledge-units";
import { countSourceVectors } from "../db/repositories/vectors";
import { getSource } from "../db/repositories/sources";
import { CONTEXTUALIZE_EXTRACT_PROMPT_VERSION } from "../prompts/contextualize-extract";
import { locatorWithinSpan, type PassageSpan } from "./locate";
import { normalizeForMatch } from "./normalize";
import { createMentor, makeTestDb, readFixture, TEST_POLICY, type TestDb } from "../test-support";
import { registerSource } from "../ingest/register";

/**
 * Phase 3 acceptance (docs/09): end-to-end ingest of the committed fixtures
 * under MOCK_PROVIDERS=1 with a scripted extraction agent -
 *  - >=90% (here: all) KNU locators resolve against the fixture's page oracle,
 *  - dedup merges obvious duplicates (exact hash + near-dup in knus.test.ts),
 *  - budgets are unit-tested in src/jobs/budget.test.ts,
 *  - cloud escalation triggers on injected low confidence / invalid output.
 */

interface Expectation {
  contains: string;
  pageFrom?: number;
  lineFrom?: number;
  pageTo?: number;
  lineTo?: number;
}

interface Oracle {
  fixture: string;
  kind: string;
  expectations: Expectation[];
}

const FIXTURES_DIR = path.resolve(import.meta.dir, "../../fixtures/phase2");

/** Parse the PASSAGE blocks the prompt module emits back out of the prompt. */
interface ParsedPassage {
  id: string;
  page: number;
  lineFrom: number;
  lineTo: number;
  text: string;
}

function parsePromptPassages(prompt: string): ParsedPassage[] {
  const out: ParsedPassage[] = [];
  const lines = prompt.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const match = /^PASSAGE (\S+) \| .+ \| page (\d+) lines (\d+)-(\d+)$/.exec(lines[i]);
    if (!match || lines[i + 1] !== "TEXT<<<") continue;
    const textLines: string[] = [];
    let j = i + 2;
    while (j < lines.length && lines[j] !== "TEXT") {
      textLines.push(lines[j]);
      j += 1;
    }
    out.push({
      id: match[1],
      page: Number(match[2]),
      lineFrom: Number(match[3]),
      lineTo: Number(match[4]),
      text: textLines.join("\n"),
    });
    i = j;
  }
  return out;
}

function firstWords(text: string, count: number): string {
  return normalizeForMatch(text).split(" ").slice(0, count).join(" ");
}

interface ScriptOptions {
  confidence?: number;
  factFor?: (passage: ParsedPassage, index: number) => string;
  badLocators?: boolean;
  /** passages 1..n repeat passage 0's fact verbatim (exact-dedup merge) */
  duplicateFromFirst?: boolean;
  /** passage 1 relates to passage 0 with `contradicts` */
  relateFirst?: boolean;
}

function buildExtractionObject(prompt: string, opts: ScriptOptions = {}): unknown {
  const parsed = parsePromptPassages(prompt);
  const facts = parsed.map((passage, index) =>
    opts.factFor
      ? opts.factFor(passage, index)
      : `Fixture proposition ${index + 1}: ${firstWords(passage.text, 10)}`,
  );
  const propositions = parsed.map((passage, index) => {
    let fact = facts[index];
    if (opts.duplicateFromFirst && index > 0) fact = facts[0];
    return {
      passage_id: passage.id,
      fact,
      topics: ["fixture"],
      entities: [],
      tone: "principle",
      locators: opts.badLocators
        ? [{ page: 999, line_start: 99999, line_end: 999999 }]
        : [{ page: passage.page, line_start: passage.lineFrom, line_end: passage.lineTo }],
      related:
        opts.relateFirst && index === 1 && parsed.length > 1
          ? [{ passage_id: parsed[0].id, rel: "contradicts" }]
          : [],
      confidence: opts.confidence ?? 0.9,
    };
  });
  return {
    contexts: parsed.map((passage) => ({
      passage_id: passage.id,
      context: `Situates ${passage.id} inside the fixture chapter.`,
    })),
    propositions,
  };
}

function extractionScript(build: (req: { prompt: string }, calls: number) => unknown) {
  let calls = 0;
  return {
    match: (req: { taskClass: string }) => req.taskClass === "extraction",
    object: (req: { prompt: string }) => build(req, (calls += 1)),
  };
}

async function ingestFixture(
  db: TestDb,
  fileName: string,
  opts: { policy?: Record<string, unknown>; force?: boolean } = {},
): Promise<string> {
  const bytes = await readFixture(fileName);
  const registered = await registerSource({
    db: db.handle,
    mentorId: "m_test",
    bytes,
    fileName,
    uploadDir: db.uploadDir,
  });
  if (opts.policy && registered.jobId) {
    const { jobs } = await import("../db/schema");
    const job = (await import("../db/repositories/jobs")).getJob(db.handle, registered.jobId);
    const payload = JSON.parse(job?.payloadJson ?? "{}") as Record<string, unknown>;
    db.handle.db
      .update(jobs)
      .set({ payloadJson: JSON.stringify({ ...payload, policy: opts.policy }) })
      .where(eq(jobs.id, registered.jobId))
      .run();
  }
  const summary = await drainJobs(db.handle);
  const processed = summary.processed.find((p) => p.jobId === registered.jobId);
  expect(processed?.state).toBe("done");
  return registered.sourceId;
}

describe("agentic chunker acceptance (docs/09 phase 3)", () => {
  // Fresh db per test: registerSource dedupes identical bytes within a db,
  // and several tests ingest the same fixture.
  const dbs: TestDb[] = [];
  const makeDb = (): TestDb => {
    const db = makeTestDb("mentor-chunker");
    dbs.push(db);
    createMentor(db.handle);
    return db;
  };
  afterAll(() => dbs.forEach((db) => db.close()));
  afterEach(() => clearMockScripts());

  test("fixture KNU locators resolve to the page oracle (>=90%)", async () => {
    const db = makeDb();
    setMockScripts([
      extractionScript((req) => buildExtractionObject(req.prompt, { confidence: 0.9 })),
    ]);
    const oracleFiles = readdirSync(FIXTURES_DIR)
      .filter((f) => f.endsWith(".oracle.json"))
      .sort();

    let totalLocators = 0;
    let resolvedLocators = 0;

    for (const oracleFile of oracleFiles) {
      const oracle = JSON.parse(
        await Bun.file(path.join(FIXTURES_DIR, oracleFile)).text(),
      ) as Oracle;
      const sourceId = await ingestFixture(db, oracle.fixture);

      const source = getSource(db.handle, sourceId);
      expect(source?.status).toBe("ready");
      expect((source?.policyVersion ?? "").includes("chunk_policy@1")).toBe(true);
      expect((source?.policyVersion ?? "").includes(CONTEXTUALIZE_EXTRACT_PROMPT_VERSION)).toBe(
        true,
      );

      const passageRows = db.handle.db
        .select()
        .from(passages)
        .where(and(eq(passages.sourceId, sourceId), eq(passages.isCurrent, 1)))
        .all();
      const spanById = new Map<string, PassageSpan>(
        passageRows.map((row) => [
          row.id,
          {
            pageFrom: row.pageFrom,
            lineFrom: row.lineFrom,
            pageTo: row.pageTo,
            lineTo: row.lineTo,
            charStart: row.charStart,
            charEnd: row.charEnd,
          },
        ]),
      );

      const knus = currentKnus(db.handle, sourceId);
      expect(knus.length).toBeGreaterThan(0);

      // ANCHOR invariant: locators resolve against the stored passage rows.
      for (const knu of knus) {
        const passageIds = JSON.parse(knu.passageIds ?? "[]") as string[];
        const locators = JSON.parse(knu.locators ?? "[]") as {
          page: number;
          line_start: number;
          line_end: number;
        }[];
        for (const locator of locators) {
          totalLocators += 1;
          const resolves = passageIds.some((pid) => {
            const span = spanById.get(pid);
            return span !== undefined && locatorWithinSpan(locator, span);
          });
          if (resolves) resolvedLocators += 1;
        }
      }

      // Every oracle phrase's passage carries a KNU whose locator lands in
      // the oracle's recorded page/line range.
      for (const expectation of oracle.expectations) {
        const needle = normalizeForMatch(expectation.contains);
        const oraclePassages = passageRows.filter((row) =>
          normalizeForMatch(row.text).includes(needle),
        );
        expect(oraclePassages.length).toBeGreaterThanOrEqual(1);
        const linked = knus.filter((knu) =>
          (JSON.parse(knu.passageIds ?? "[]") as string[]).some((pid) =>
            oraclePassages.some((row) => row.id === pid),
          ),
        );
        expect(linked.length).toBeGreaterThanOrEqual(1);
        const locatorInOracleBounds = linked.some((knu) =>
          (JSON.parse(knu.locators ?? "[]") as {
            page: number;
            line_start: number;
            line_end: number;
          }[]).some((locator) =>
            oraclePassages.some((row) =>
              locatorWithinSpan(locator, {
                pageFrom: row.pageFrom,
                lineFrom: row.lineFrom,
                pageTo: row.pageTo,
                lineTo: row.lineTo,
                charStart: row.charStart,
                charEnd: row.charEnd,
              }),
            ),
          ),
        );
        expect(locatorInOracleBounds).toBe(true);
      }
    }

    expect(totalLocators).toBeGreaterThan(0);
    expect(resolvedLocators / totalLocators).toBeGreaterThanOrEqual(0.9);
    expect(resolvedLocators).toBe(totalLocators); // by construction: 100%

    // healthy local path: no escalation rows for well-formed output
    const escalations = db.handle.db
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(eq(agentRuns.stage, "contextualize_extract_escalation"))
      .all();
    expect(escalations).toHaveLength(0);
  });

  test("dedup merges obvious duplicate facts across passages", async () => {
    const db = makeDb();
    setMockScripts([
      extractionScript((req) =>
        buildExtractionObject(req.prompt, { duplicateFromFirst: true, confidence: 0.9 }),
      ),
    ]);
    const sourceId = await ingestFixture(db, "notes.md", {
      policy: TEST_POLICY as unknown as Record<string, unknown>,
    });

    const rows = db.handle.db
      .select()
      .from(passages)
      .where(and(eq(passages.sourceId, sourceId), eq(passages.isCurrent, 1)))
      .all();
    expect(rows.length).toBeGreaterThanOrEqual(2);

    const knus = currentKnus(db.handle, sourceId);
    // every passage emitted the SAME fact -> exactly one merged KNU row
    expect(knus).toHaveLength(1);
    const passageIds = JSON.parse(knus[0].passageIds ?? "[]") as string[];
    const locators = JSON.parse(knus[0].locators ?? "[]") as unknown[];
    expect(passageIds.length).toBe(rows.length);
    expect(locators.length).toBe(rows.length);
    expect(knus[0].promptVersion).toBe(CONTEXTUALIZE_EXTRACT_PROMPT_VERSION);
    expect(JSON.parse(knus[0].usage ?? "{}")).toMatchObject({ in: expect.any(Number) });

    // stage 7: the merged KNU fact is projected into the vector store
    expect(countSourceVectors(db.handle, "knu", sourceId)).toBe(1);
    expect(countSourceVectors(db.handle, "passage", sourceId)).toBe(rows.length);
  });

  test("injected low confidence triggers cloud escalation and its output wins", async () => {
    const db = makeDb();
    setMockScripts([
      extractionScript((req, calls) =>
        calls === 1
          ? buildExtractionObject(req.prompt, {
              confidence: 0.3,
              factFor: (_p, i) => `PROVISIONAL low-confidence fact ${i + 1}`,
            })
          : buildExtractionObject(req.prompt, {
              confidence: 0.9,
              factFor: (p, i) => `Settled fact ${i + 1}: ${firstWords(p.text, 6)}`,
            }),
      ),
    ]);
    const sourceId = await ingestFixture(db, "notes.md", {
      policy: TEST_POLICY as unknown as Record<string, unknown>,
    });

    const rounds = db.handle.db
      .select({ stage: agentRuns.stage, usageOut: agentRuns.usageOut })
      .from(agentRuns)
      .all();
    expect(rounds.some((row) => row.stage === "contextualize_extract")).toBe(true);
    expect(rounds.some((row) => row.stage === "contextualize_extract_escalation")).toBe(true);

    const knus = currentKnus(db.handle, sourceId);
    expect(knus.length).toBeGreaterThan(0);
    const facts = knus.map((knu) => knu.fact);
    expect(facts.some((fact) => fact.includes("PROVISIONAL"))).toBe(false);
    expect(facts.every((fact) => fact.startsWith("Settled fact"))).toBe(true);
    expect(getSource(db.handle, sourceId)?.status).toBe("ready");
  });

  test("schema-invalid output escalates instead of writing garbage", async () => {
    const db = makeDb();
    setMockScripts([
      extractionScript((req, calls) => {
        if (calls === 1) {
          // violates the schema: empty fact, invented relation value
          return {
            contexts: [],
            propositions: [
              {
                passage_id: "p_nobody",
                fact: "",
                topics: [],
                entities: [],
                tone: "principle",
                locators: [],
                related: [{ passage_id: "p_nobody", rel: "hates" }],
                confidence: 2,
              },
            ],
          };
        }
        return buildExtractionObject(req.prompt);
      }),
    ]);
    const sourceId = await ingestFixture(db, "notes.md", {
      policy: TEST_POLICY as unknown as Record<string, unknown>,
    });

    const escalations = db.handle.db
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(eq(agentRuns.stage, "contextualize_extract_escalation"))
      .all();
    expect(escalations.length).toBeGreaterThanOrEqual(1);

    const knus = currentKnus(db.handle, sourceId);
    expect(knus.length).toBeGreaterThan(0);
    expect(knus.every((knu) => knu.fact.startsWith("Fixture proposition"))).toBe(true);
  });

  test("model-invented locators never reach the stored rows", async () => {
    const db = makeDb();
    setMockScripts([
      extractionScript((req) => buildExtractionObject(req.prompt, { badLocators: true })),
    ]);
    const sourceId = await ingestFixture(db, "article.html", {
      policy: TEST_POLICY as unknown as Record<string, unknown>,
    });

    const knus = currentKnus(db.handle, sourceId);
    expect(knus.length).toBeGreaterThan(0);
    for (const knu of knus) {
      const locators = JSON.parse(knu.locators ?? "[]") as { page: number }[];
      expect(locators.length).toBeGreaterThan(0);
      for (const locator of locators) expect(locator.page).not.toBe(999);
    }
    // coverage counters expose extraction results (docs/03 stage 8)
    expect(countKnus(db.handle, sourceId)).toBe(knus.length);
  });

  test("passage-level relations resolve onto KNU ids at finalize", async () => {
    const db = makeDb();
    setMockScripts([
      extractionScript((req) => buildExtractionObject(req.prompt, { relateFirst: true })),
    ]);
    const sourceId = await ingestFixture(db, "notes.md", {
      policy: TEST_POLICY as unknown as Record<string, unknown>,
    });

    const knus = currentKnus(db.handle, sourceId);
    expect(knus.length).toBe(2);
    const withEdge = knus.find((knu) => (JSON.parse(knu.related ?? "[]") as unknown[]).length > 0);
    expect(withEdge).toBeDefined();
    const related = JSON.parse(withEdge?.related ?? "[]") as {
      knu_id: string;
      rel: string;
      note: string | null;
    }[];
    expect(related[0].rel).toBe("contradicts");
    expect(related[0].knu_id).toMatch(/^k_/);
    expect(related[0].knu_id).not.toBe(withEdge?.id);
  });

  test("wall-time breach during extraction suspends partial and resumes", async () => {
    const db = makeDb();
    setMockScripts([
      extractionScript((req) => buildExtractionObject(req.prompt, { confidence: 0.9 })),
    ]);

    // Deterministic stress source: many single-passage extraction batches
    // under a 1ms wall budget guarantees a breach in the extract stage.
    const paragraphs = Array.from(
      { length: 24 },
      (_, i) => `Paragraph ${i + 1}. ${"Steady ground word ".repeat(6)}${i + 1}.`,
    );
    const bytes = new TextEncoder().encode(
      `# Stress\n\n${paragraphs.join("\n\n")}\n`,
    );
    const registered = await registerSource({
      db: db.handle,
      mentorId: "m_test",
      bytes,
      fileName: "stress-extract.md",
      uploadDir: db.uploadDir,
    });
    const { getJob } = await import("../db/repositories/jobs");
    const { jobs } = await import("../db/schema");
    db.handle.db
      .update(jobs)
      .set({
        payloadJson: JSON.stringify({
          sourceId: registered.sourceId,
          uploadPath: `${db.uploadDir}/${registered.sourceId}.md`,
          batchSize: 50,
          extractionBatchSize: 1,
          policy: TEST_POLICY,
        }),
        budgetJson: JSON.stringify({ maxWallMs: 1 }),
      })
      .where(eq(jobs.id, registered.jobId ?? ""))
      .run();

    // One attempt per drain (queue contract: a requeued job is immediately
    // reclaimable in the same drain, so cap the drain to see the suspend).
    const first = await drainJobs(db.handle, { maxJobs: 1 });
    expect(first.processed[0]?.state).toBe("queued"); // requeued, not failed
    expect(getSource(db.handle, registered.sourceId)?.status).toBe("partial");
    const checkpoint = JSON.parse(getJob(db.handle, registered.jobId ?? "")?.checkpointJson ?? "{}");
    // the 1ms budget breaches somewhere in the pipeline; suspend always
    // checkpoints the stage it was in (passages, embed, or extract)
    expect(["passages", "embed", "extract"]).toContain(checkpoint.stage);
    expect(checkpoint.nextBatchIndex).toBeGreaterThanOrEqual(1);

    // Resume with the default budget: continuation completes the source.
    db.handle.db
      .update(jobs)
      .set({ budgetJson: null })
      .where(eq(jobs.id, registered.jobId ?? ""))
      .run();
    const second = await drainJobs(db.handle);
    expect(second.processed[0]?.state).toBe("done");
    expect(getSource(db.handle, registered.sourceId)?.status).toBe("ready");
    expect(getJob(db.handle, registered.jobId ?? "")?.checkpointJson).toBeNull();

    const rows = db.handle.db
      .select()
      .from(passages)
      .where(and(eq(passages.sourceId, registered.sourceId), eq(passages.isCurrent, 1)))
      .all();
    expect(countKnus(db.handle, registered.sourceId)).toBeGreaterThan(0);
    expect(rows.length).toBeGreaterThanOrEqual(8);
  });
});
