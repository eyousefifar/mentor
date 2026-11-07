import path from "node:path";
import { and, eq } from "drizzle-orm";
import { drainJobs } from "../jobs/queue";
import { passages } from "../db/schema";
import type { passages as passagesTable } from "../db/schema";
import { normalizeForMatch } from "../chunker/normalize";
import { registerSource } from "../ingest/register";
import { createMentor, makeTestDb, readFixture, type TestDb } from "../test-support";
import type { RetrievalPair } from "./config";

/**
 * The eval corpus (docs/08 fixture style): the committed phase-2 fixtures
 * ingested through the real pipeline (passages + KNUs + projections) under
 * MOCK_PROVIDERS=1, split across two mentors so per-mentor scores exist.
 * Labels resolve to passage rows at runtime via the same normalized-substring
 * rule the quote verifier enforces, so formatting changes never flake.
 */

type PassageRow = typeof passagesTable.$inferSelect;

interface FixtureAssignment {
  fixture: string;
  mentorId: string;
  mentorName: string;
}

export const EVAL_MENTORS: { id: string; name: string }[] = [
  { id: "m_sun", name: "Sun Tzu" },
  { id: "m_seneca", name: "Seneca" },
];

const FIXTURE_ASSIGNMENTS: FixtureAssignment[] = [
  { fixture: "notes.md", mentorId: "m_sun", mentorName: "Sun Tzu" },
  { fixture: "book-sample.pdf", mentorId: "m_sun", mentorName: "Sun Tzu" },
  { fixture: "persian.md", mentorId: "m_sun", mentorName: "Sun Tzu" },
  { fixture: "captions.vtt", mentorId: "m_seneca", mentorName: "Seneca" },
  { fixture: "article.html", mentorId: "m_seneca", mentorName: "Seneca" },
];

export interface EvalSource {
  fixture: string;
  sourceId: string;
  mentorId: string;
  mentorName: string;
}

export interface LabeledTarget {
  pair: RetrievalPair;
  sourceId: string;
  mentorId: string;
  mentorName: string;
  passage: PassageRow;
}

export interface EvalCorpus {
  db: TestDb;
  sources: EvalSource[];
  /** all current passages across the corpus (citation + span checks) */
  allPassages: () => PassageRow[];
  /** resolve a label's (fixture, contains) to its unique target passage */
  resolveTarget: (fixture: string, contains: string) => PassageRow;
  resolveTargets: (pairs: RetrievalPair[]) => LabeledTarget[];
}

/** Ingest the committed fixtures through the real pipeline into a fresh db. */
export async function buildEvalCorpus(label = "mentor-eval"): Promise<EvalCorpus> {
  const db = makeTestDb(label);
  try {
    for (const mentor of EVAL_MENTORS) {
      createMentor(db.handle, mentor.id, mentor.name);
    }

    const sources: EvalSource[] = [];
    for (const assignment of FIXTURE_ASSIGNMENTS) {
      const bytes = await readFixture(assignment.fixture);
      const registered = await registerSource({
        db: db.handle,
        mentorId: assignment.mentorId,
        bytes,
        fileName: assignment.fixture,
        uploadDir: db.uploadDir,
      });
      if (registered.deduped) {
        throw new Error(`eval corpus fixture ${assignment.fixture} unexpectedly deduped`);
      }
      sources.push({
        fixture: assignment.fixture,
        sourceId: registered.sourceId,
        mentorId: assignment.mentorId,
        mentorName: assignment.mentorName,
      });
    }

    const summary = await drainJobs(db.handle);
    const failed = summary.processed.filter((job) => job.state !== "done");
    if (failed.length > 0) {
      throw new Error(`eval corpus ingestion failed: ${JSON.stringify(failed)}`);
    }

    const currentPassages = () =>
      db.handle.db.select().from(passages).where(eq(passages.isCurrent, 1)).all();

    const sourceIdByFixture = new Map(sources.map((source) => [source.fixture, source.sourceId]));

    const resolveTarget = (fixture: string, contains: string): PassageRow => {
      const sourceId = sourceIdByFixture.get(fixture);
      if (!sourceId) throw new Error(`label references unknown fixture "${fixture}"`);
      const needle = normalizeForMatch(contains);
      const matches = db.handle.db
        .select()
        .from(passages)
        .where(and(eq(passages.sourceId, sourceId), eq(passages.isCurrent, 1)))
        .all()
        .filter((row) => normalizeForMatch(row.text).includes(needle));
      if (matches.length !== 1) {
        throw new Error(
          `label (${fixture}, "${contains.slice(0, 40)}") matched ${matches.length} passages; labels must be unique`,
        );
      }
      return matches[0];
    };

    const resolveTargets = (pairs: RetrievalPair[]): LabeledTarget[] =>
      pairs.map((pair) => {
        const source = sources.find((entry) => entry.fixture === pair.fixture);
        if (!source) {
          throw new Error(`label ${pair.id} references unknown fixture "${pair.fixture}"`);
        }
        return {
          pair,
          sourceId: source.sourceId,
          mentorId: source.mentorId,
          mentorName: source.mentorName,
          passage: resolveTarget(pair.fixture, pair.contains),
        };
      });

    return { db, sources, allPassages: currentPassages, resolveTarget, resolveTargets };
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Repo-root fixtures dir, for scripts that need the pairs file bytes. */
export function evalFixturesDir(): string {
  return path.resolve(import.meta.dir, "../../fixtures/eval");
}
