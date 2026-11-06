import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { mentors, passages, sources } from "../db/schema";
import { knowledgeUnits } from "../db/schema";
import { makeTestDb, type TestDb } from "../test-support";
import { ftsQueryFrom, ftsSearchKnus, ftsSearchPassages, ranksOf } from "./fts";
import { rrfFuse, rrfScore, RRF_K } from "./rrf";
import { VECTOR_FLOOR, vectorSearch, denseOnlyThin } from "./vector";
import { hybridSearch, channelTotals, PER_MENTOR_TOP_K } from "./hybrid";
import { mockEmbedVector, MOCK_EMBED_MODEL } from "../providers/mock";

const DIM = 1024;

interface SeedPassage {
  id: string;
  text: string;
  page?: number;
}

function seedCorpus(
  db: TestDb,
  opts: {
    mentorId: string;
    mentorName: string;
    sourceId: string;
    kind?: string;
    passages: SeedPassage[];
    knus?: { id: string; fact: string; keywords: string[]; passageIds: string[] }[];
  },
): void {
  db.handle.db.insert(mentors).values({ id: opts.mentorId, name: opts.mentorName }).run();
  db.handle.db
    .insert(sources)
    .values({
      id: opts.sourceId,
      mentorId: opts.mentorId,
      kind: opts.kind ?? "markdown",
      title: `Test source ${opts.sourceId}`,
      status: "ready",
    })
    .run();
  let page = 1;
  for (const passage of opts.passages) {
    db.handle.db
      .insert(passages)
      .values({
        id: passage.id,
        sourceId: opts.sourceId,
        nodePath: "h1[1]/p[1]",
        pageFrom: passage.page ?? page,
        lineFrom: 1,
        pageTo: passage.page ?? page,
        lineTo: 4,
        charStart: 0,
        charEnd: passage.text.length,
        text: passage.text,
        tokenCount: Math.ceil(passage.text.length / 4),
        isCurrent: 1,
      })
      .run();
    page += 1;
  }
  for (const knu of opts.knus ?? []) {
    db.handle.db.insert(knowledgeUnits).values({
      id: knu.id,
      sourceId: opts.sourceId,
      passageIds: JSON.stringify(knu.passageIds),
      fact: knu.fact,
      keywords: JSON.stringify(knu.keywords),
      entities: JSON.stringify([]),
      locators: JSON.stringify([]),
      related: JSON.stringify([]),
      isCurrent: 1,
    }).run();
    // knu vector (fallback store) keyed by the fact text
    const vector = mockEmbedVector(MOCK_EMBED_MODEL, DIM, "document", knu.fact);
    db.handle.sqlite
      .query(
        "INSERT OR REPLACE INTO knu_vec_fallback(knu_id, source_id, dim, vector_json) VALUES (?, ?, ?, ?)",
      )
      .run(knu.id, opts.sourceId, DIM, JSON.stringify(vector));
  }
  // passage vectors (fallback store), keyed by the passage text
  const insert = db.handle.sqlite.query(
    "INSERT OR REPLACE INTO passage_vec_fallback(passage_id, source_id, dim, vector_json) VALUES (?, ?, ?, ?)",
  );
  for (const passage of opts.passages) {
    insert.run(
      passage.id,
      opts.sourceId,
      DIM,
      JSON.stringify(mockEmbedVector(MOCK_EMBED_MODEL, DIM, "document", passage.text)),
    );
  }
}

describe("search: fts + vec + rrf + hybrid", () => {
  const db = makeTestDb("mentor-search");

  afterAll(() => db.close());

  beforeEach(() => {
    // fresh truth rows per test; FTS rows follow via the delete triggers
    const statements: string[] = [
      "DELETE FROM passage_vec_fallback",
      "DELETE FROM knu_vec_fallback",
    ];
    for (const table of ["quotes", "messages", "sessions", "knowledge_units", "passages", "pages", "sources", "mentors"]) {
      statements.push(`DELETE FROM ${table}`);
    }
    for (const statement of statements) {
      db.handle.sqlite.query(statement).run();
    }
  });

  test("ftsQueryFrom: stopwords, dedupe, quoting, unicode, empty -> null", () => {
    expect(ftsQueryFrom("The the and BUT plan")).toBe('"plan"');
    expect(ftsQueryFrom("I am losing patience with my team")).toBe(
      '"losing" OR "patience" OR "team"',
    );
    expect(ftsQueryFrom("آرامش در تصمیم")).toBe('"آرامش" OR "در" OR "تصمیم"');
    expect(ftsQueryFrom("a of the")).toBeNull();
    expect(ftsQueryFrom("")).toBeNull();
  });

  test("ftsSearchPassages ranks matching passages and respects source filter", () => {
    seedCorpus(db, {
      mentorId: "m_a",
      mentorName: "Sun Tzu",
      sourceId: "s_a",
      passages: [
        { id: "p_1", text: "Mark the true distances before you plan the march." },
        { id: "p_2", text: "Speed without patience collapses into disorder." },
        { id: "p_3", text: "Completely unrelated kitchen recipe text." },
      ],
    });
    seedCorpus(db, {
      mentorId: "m_b",
      mentorName: "Seneca",
      sourceId: "s_b",
      passages: [{ id: "p_4", text: "The first rule of counsel is to control your own temper." }],
    });

    const hits = ftsSearchPassages(db.handle, "patience march plan");
    expect(hits.map((hit) => hit.id)).toEqual(["p_1", "p_2"]); // bm25: 2-of-3 then 1-of-3

    const onlyB = ftsSearchPassages(db.handle, "temper counsel", { sourceIds: ["s_b"] });
    expect(onlyB.map((hit) => hit.id)).toEqual(["p_4"]);
    const filtered = ftsSearchPassages(db.handle, "temper counsel", { sourceIds: ["s_a"] });
    expect(filtered).toHaveLength(0);
    expect(ranksOf(hits)).toEqual(["p_1", "p_2"]);
  });

  test("ftsSearchKnus matches fact text through the knus_fts projection", () => {
    seedCorpus(db, {
      mentorId: "m_a",
      mentorName: "Sun Tzu",
      sourceId: "s_a",
      passages: [{ id: "p_1", text: "Mark the true distances before you plan the march." }],
      knus: [
        {
          id: "k_1",
          fact: "Measure every route with your own feet before the march.",
          keywords: ["terrain", "planning"],
          passageIds: ["p_1"],
        },
      ],
    });
    const hits = ftsSearchKnus(db.handle, "march route terrain");
    expect(hits.map((hit) => hit.id)).toEqual(["k_1"]);
  });

  test("vectorSearch: cosine ordering, floor filtering, source filter", () => {
    seedCorpus(db, {
      mentorId: "m_a",
      mentorName: "Sun Tzu",
      sourceId: "s_a",
      passages: [
        { id: "p_1", text: "Mark the true distances before you plan the march." },
        { id: "p_2", text: "Speed without patience collapses into disorder." },
      ],
    });
    seedCorpus(db, {
      mentorId: "m_b",
      mentorName: "Seneca",
      sourceId: "s_b",
      passages: [{ id: "p_3", text: "Control your own temper first." }],
    });

    const queryVector = mockEmbedVector(MOCK_EMBED_MODEL, DIM, "document", "Mark the true distances before you plan the march.");
    const hits = vectorSearch(db.handle, "passage", { vector: queryVector, floor: 0.99 });
    expect(hits[0]?.id).toBe("p_1");
    expect(hits[0]!.score).toBeGreaterThan(0.999);

    // unrelated vector scores far below the floor and is dropped
    const noise = mockEmbedVector(MOCK_EMBED_MODEL, DIM, "document", "totally different content xyz");
    const none = vectorSearch(db.handle, "passage", { vector: noise });
    expect(none.every((hit) => hit.score >= VECTOR_FLOOR)).toBe(true);

    const onlyA = vectorSearch(db.handle, "passage", {
      vector: queryVector,
      sourceIds: ["s_b"],
      floor: 0,
    });
    expect(onlyA.every((hit) => hit.sourceId === "s_b")).toBe(true);

    expect(denseOnlyThin({ ftsHitCount: 0, vectorHitCount: 2 })).toBe(true);
    expect(denseOnlyThin({ ftsHitCount: 3, vectorHitCount: 2 })).toBe(false);
  });

  test("rrfFuse: k=60 math, multi-channel votes, deterministic tie-break", () => {
    expect(rrfScore(1)).toBeCloseTo(1 / (RRF_K + 1));
    expect(rrfScore(2)).toBeCloseTo(1 / (RRF_K + 2));

    const fused = rrfFuse([
      { channel: "a", ids: ["p1", "p2", "p3"] },
      { channel: "b", ids: ["p2", "p1"] },
    ]);
    const scoreOf = (id: string) => fused.find((hit) => hit.id === id)!.score;
    // p1: rank1(a) + rank2(b); p2: rank2(a) + rank1(b) -> equal scores
    expect(scoreOf("p1")).toBeCloseTo(1 / 61 + 1 / 62);
    expect(scoreOf("p2")).toBeCloseTo(1 / 62 + 1 / 61);
    expect(scoreOf("p3")).toBeCloseTo(1 / 63);
    // tie broken by id order
    expect(fused[0].id).toBe("p1");
    expect(fused[0].channels).toEqual(["a", "b"]);
    // a channel never votes twice for the same id
    const deduped = rrfFuse([{ channel: "a", ids: ["x", "x", "y"] }]);
    expect(deduped.map((hit) => hit.id)).toEqual(["x", "y"]);
  });

  test("hybridSearch: per-mentor top-k keeps a small corpus visible", () => {
    // Mentor A: big corpus where one passage dominates; Mentor B: one passage.
    seedCorpus(db, {
      mentorId: "m_a",
      mentorName: "Sun Tzu",
      sourceId: "s_a",
      passages: [
        { id: "p_a1", text: "Mark the true distances before you plan the march." },
        { id: "p_a2", text: "Wait until the enemy extends himself, then move faster than he can reform." },
        { id: "p_a3", text: "Strike where the two halves of his line meet; the seam is thinner." },
        { id: "p_a4", text: "Measure every route with your own feet and your own horse." },
        { id: "p_a5", text: "Speed without patience collapses into disorder." },
        { id: "p_a6", text: "What the scouts report is a rumor until the ground confirms it." },
      ],
    });
    seedCorpus(db, {
      mentorId: "m_b",
      mentorName: "Seneca",
      sourceId: "s_b",
      passages: [
        { id: "p_b1", text: "The decision belongs to the one who must live with it." },
      ],
    });

    const result = hybridSearch(db.handle, {
      queries: [{ text: "plan patience decision ground", vector: null }],
    });

    const mentorNames = new Set(result.candidates.map((candidate) => candidate.mentorName));
    expect(mentorNames.has("Sun Tzu")).toBe(true);
    expect(mentorNames.has("Seneca")).toBe(true); // per-mentor top-5, not crowded out
    const seneca = result.candidates.find((candidate) => candidate.mentorName === "Seneca");
    expect(seneca?.passageId).toBe("p_b1");
    expect(result.candidates.length).toBeLessThanOrEqual(10); // PER_MENTOR_TOP_K * 2
    expect(result.perMentorCounts["Seneca"]).toBeGreaterThanOrEqual(1);
    expect(result.channelCounts.fts_passage).toBeGreaterThan(0);
    void PER_MENTOR_TOP_K;
  });

  test("hybridSearch: dense channel contributes via knu vectors and filters apply", () => {
    seedCorpus(db, {
      mentorId: "m_a",
      mentorName: "Sun Tzu",
      sourceId: "s_a",
      passages: [{ id: "p_a1", text: "Mark the true distances before you plan the march." }],
      knus: [
        {
          id: "k_1",
          fact: "Measure every route with your own feet before the march.",
          keywords: ["terrain"],
          passageIds: ["p_a1"],
        },
      ],
    });
    seedCorpus(db, {
      mentorId: "m_b",
      mentorName: "Wrong Mentor",
      sourceId: "s_b",
      kind: "pdf",
      passages: [{ id: "p_b1", text: "plan march patience ground terrain" }],
    });

    // dense query over the KNU fact: cosine 1.0 against k_1's vector
    const factVector = mockEmbedVector(MOCK_EMBED_MODEL, DIM, "document", "Measure every route with your own feet before the march.");
    const result = hybridSearch(db.handle, {
      queries: [
        { text: "route feet march", vector: null },
        { text: "route feet march", vector: factVector },
      ],
      filters: { mentor: "sun", kind: "markdown" },
    });
    expect(result.candidates.length).toBeGreaterThan(0);
    expect(result.candidates.every((candidate) => candidate.mentorName === "Sun Tzu")).toBe(true);
    // the KNU hit anchors to its passage and carries KNU provenance
    const anchored = result.candidates.find((candidate) => candidate.passageId === "p_a1");
    expect(anchored).toBeDefined();
    expect(anchored!.knuIds).toContain("k_1");
    expect(anchored!.facts.length).toBeGreaterThan(0);

    // kind filter excludes the pdf-only mentor
    const byKind = hybridSearch(db.handle, {
      queries: [{ text: "plan march patience ground terrain", vector: null }],
      filters: { mentor: null, kind: "pdf" },
    });
    expect(byKind.candidates.every((candidate) => candidate.mentorName === "Wrong Mentor")).toBe(true);

    const totals = channelTotals(db.handle, {
      queries: [{ text: "plan march patience ground terrain", vector: null }],
    });
    expect(totals.fts).toBeGreaterThan(0);
    expect(totals.vec).toBe(0); // no vector supplied
  });

  test("projection triggers keep knus_fts in sync with drizzle updates", () => {
    seedCorpus(db, {
      mentorId: "m_a",
      mentorName: "Sun Tzu",
      sourceId: "s_a",
      passages: [{ id: "p_a1", text: "Mark the true distances before you plan the march." }],
      knus: [{ id: "k_1", fact: "initial fact words", keywords: [], passageIds: ["p_a1"] }],
    });
    expect(ftsSearchKnus(db.handle, "initial words").length).toBe(1);
    db.handle.db
      .update(knowledgeUnits)
      .set({ fact: "replaced fact about timing" })
      .where(eq(knowledgeUnits.id, "k_1"))
      .run();
    expect(ftsSearchKnus(db.handle, "initial words").length).toBe(0);
    expect(ftsSearchKnus(db.handle, "replaced timing").length).toBe(1);
  });
});
