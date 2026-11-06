import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { drainJobs } from "../jobs/queue";
import { passages } from "../db/schema";
import { getSource } from "../db/repositories/sources";
import {
  createMentor,
  makeTestDb,
  readFixture,
} from "../test-support";
import { registerSource } from "./register";

/**
 * Oracle gate (docs/09 Phase 2): every committed fixture ingests through the
 * full pipeline and the passages that contain the oracle phrases carry the
 * exact page/line locators recorded next to the fixture. The `contains`
 * check uses the quote-verification normalization (casefold, collapsed
 * whitespace, straight quotes) so the oracle locks the same rule the quote
 * verifier will enforce (ANCHOR invariant 1).
 */
export function normalizeForQuote(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

interface Expectation {
  contains: string;
  unique?: boolean;
  pageFrom?: number;
  lineFrom?: number;
  pageTo?: number;
  lineTo?: number;
  nodePathContains?: string;
}

interface Oracle {
  fixture: string;
  kind: string;
  expectations: Expectation[];
}

const FIXTURES_DIR = path.resolve(import.meta.dir, "../../fixtures/phase2");

describe("fixture oracle ingest (docs/09 phase 2)", () => {
  const db = makeTestDb("mentor-oracle");
  createMentor(db.handle);

  afterAll(() => db.close());

  const oracleFiles = readdirSync(FIXTURES_DIR)
    .filter((f) => f.endsWith(".oracle.json"))
    .sort();

  test("found the committed oracles", () => {
    expect(oracleFiles).toEqual([
      "article.oracle.json",
      "book-sample.oracle.json",
      "captions.oracle.json",
      "notes.oracle.json",
      "persian.oracle.json",
    ]);
  });

  for (const oracleFile of oracleFiles) {
    test(`oracle: ${oracleFile}`, async () => {
      const oracle = JSON.parse(
        await Bun.file(path.join(FIXTURES_DIR, oracleFile)).text(),
      ) as Oracle;
      const bytes = await readFixture(oracle.fixture);

      const registered = await registerSource({
        db: db.handle,
        mentorId: "m_test",
        bytes,
        fileName: oracle.fixture,
        uploadDir: db.uploadDir,
      });
      expect(registered.deduped).toBe(false);

      const summary = await drainJobs(db.handle);
      expect(summary.busy).toBe(false);
      const processed = summary.processed.find((p) => p.jobId === registered.jobId);
      expect(processed?.state).toBe("done");

      const source = getSource(db.handle, registered.sourceId);
      expect(source?.status).toBe("ready");

      const rows = db.handle.db
        .select()
        .from(passages)
        .where(and(eq(passages.sourceId, registered.sourceId), eq(passages.isCurrent, 1)))
        .all();
      expect(rows.length).toBeGreaterThan(0);

      for (const expectation of oracle.expectations) {
        const needle = normalizeForQuote(expectation.contains);
        const matches = rows.filter((row) => normalizeForQuote(row.text).includes(needle));
        if (expectation.unique !== false) {
          expect(matches).toHaveLength(1);
        } else {
          expect(matches.length).toBeGreaterThan(0);
        }
        const match = matches[0];
        expect(match).toBeDefined();
        if (expectation.pageFrom !== undefined) expect(match.pageFrom).toBe(expectation.pageFrom);
        if (expectation.lineFrom !== undefined) expect(match.lineFrom).toBe(expectation.lineFrom);
        if (expectation.pageTo !== undefined) expect(match.pageTo).toBe(expectation.pageTo);
        if (expectation.lineTo !== undefined) expect(match.lineTo).toBe(expectation.lineTo);
        if (expectation.nodePathContains) {
          expect(match.nodePath).toContain(expectation.nodePathContains);
        }
        // Locators come from the passage row and the text is a slice of the
        // source doc text: the stored row is self-consistent.
        expect(Number(match.charStart)).toBeLessThan(Number(match.charEnd));
        expect(match.text.length).toBe(Number(match.charEnd) - Number(match.charStart));
      }
    });
  }

  test("persian fixture ingests with usable passages", async () => {
    const bytes = await readFixture("persian.md");
    const registered = await registerSource({
      db: db.handle,
      mentorId: "m_test",
      bytes,
      fileName: "persian.md",
      uploadDir: db.uploadDir,
    });
    await drainJobs(db.handle);
    const source = getSource(db.handle, registered.sourceId);
    expect(source?.status).toBe("ready");
    const rows = db.handle.db
      .select()
      .from(passages)
      .where(and(eq(passages.sourceId, registered.sourceId), eq(passages.isCurrent, 1)))
      .all();
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0].text).toContain("آرامش");
    expect(rows[0].tokenCount).toBeGreaterThan(0);
  });
});
