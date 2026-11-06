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

  test("hybridSearch: a fts_knu-only hit anchors to its passage with provenance", () => {
    // The passage text shares no terms with the query and no vector is
    // supplied, so the KNU hit wins fusion alone: the anchor branch must
    // produce the candidate, not drop the k_* id.
    seedCorpus(db, {
      mentorId: "m_a",
      mentorName: "Sun Tzu",
      sourceId: "s_a",
      passages: [
        { id: "p_x1", text: "The skillful fighter avoids conflict until victory is cheap." },
      ],
      knus: [
        {
          id: "k_only",
          fact: "Gather intelligence about terrain weather and supply before moving.",
          keywords: ["logistics"],
          passageIds: ["p_x1"],
        },
      ],
    });
    const result = hybridSearch(db.handle, {
      queries: [{ text: "intelligence supply weather", vector: null }],
    });
    // direct evidence the fusion winner was the KNU, not the passage
    expect(ftsSearchKnus(db.handle, "intelligence supply weather").map((row) => row.id)).toContain(
      "k_only",
    );
    expect(ftsSearchPassages(db.handle, "intelligence supply weather")).toHaveLength(0);

    expect(result.candidates).toHaveLength(1);
    const anchored = result.candidates[0];
    expect(anchored.passageId).toBe("p_x1"); // anchored, not dropped
    expect(anchored.knuIds).toEqual(["k_only"]);
    expect(anchored.facts).toEqual([
      "Gather intelligence about terrain weather and supply before moving.",
    ]);
    expect(anchored.channels).toEqual(["fts_knu"]);
    expect(anchored.text).toBe("The skillful fighter avoids conflict until victory is cheap.");
    expect(anchored.mentorName).toBe("Sun Tzu");
    expect(result.channelCounts.fts_knu).toBe(1);
    expect(result.channelCounts.fts_passage).toBe(0);
  });

  test("hybridSearch: a vec_knu-only hit anchors to its passage with provenance", () => {
    // Dense-only case: the query FTS terms match nothing in the corpus and
    // the passage vector is unrelated; the KNU fact vector wins vec_knu.
    seedCorpus(db, {
      mentorId: "m_a",
      mentorName: "Sun Tzu",
      sourceId: "s_a",
      passages: [
        { id: "p_d1", text: "Squares of infantry hold a line only while every man holds his post." },
      ],
      knus: [
        {
          id: "k_dense",
          fact: "Measure every route with your own feet before the march.",
          keywords: ["recon"],
          passageIds: ["p_d1"],
        },
      ],
    });
    const factVector = mockEmbedVector(MOCK_EMBED_MODEL, DIM, "document", "Measure every route with your own feet before the march.");
    const result = hybridSearch(db.handle, {
      queries: [{ text: "qznorp glavnox", vector: factVector }],
    });
    expect(result.candidates).toHaveLength(1);
    const anchored = result.candidates[0];
    expect(anchored.passageId).toBe("p_d1");
    expect(anchored.knuIds).toEqual(["k_dense"]);
    expect(anchored.channels).toEqual(["vec_knu"]);
    expect(result.channelCounts.vec_knu).toBe(1);
  });

  test("hybridSearch: passage and KNU hits on the same anchor merge into one candidate", () => {
    // p_m1 arrives via fts_passage AND k_merge anchors to p_m1: one
    // candidate with union channels and the KNU provenance attached.
    seedCorpus(db, {
      mentorId: "m_a",
      mentorName: "Sun Tzu",
      sourceId: "s_a",
      passages: [{ id: "p_m1", text: "Mark the true distances before you plan the march." }],
      knus: [
        {
          id: "k_merge",
          fact: "Mark the true distances before you plan the march.",
          keywords: ["terrain"],
          passageIds: ["p_m1"],
        },
      ],
    });
    const factVector = mockEmbedVector(MOCK_EMBED_MODEL, DIM, "document", "Mark the true distances before you plan the march.");
    const result = hybridSearch(db.handle, {
      queries: [{ text: "distances march", vector: factVector }],
    });
    const merged = result.candidates.filter((candidate) => candidate.passageId === "p_m1");
    expect(merged).toHaveLength(1);
    expect(merged[0].knuIds).toEqual(["k_merge"]);
    expect(merged[0].channels).toContain("fts_passage");
    expect(merged[0].channels).toContain("vec_knu");
  });

  test("hybridSearch: a KNU hit with no current linked passage yields no candidate", () => {
    seedCorpus(db, {
      mentorId: "m_a",
      mentorName: "Sun Tzu",
      sourceId: "s_a",
      passages: [],
      knus: [
        {
          id: "k_ghost",
          fact: "Gather intelligence about terrain weather and supply before moving.",
          keywords: ["logistics"],
          passageIds: ["p_missing"], // passage row does not exist
        },
      ],
    });
    const result = hybridSearch(db.handle, {
      queries: [{ text: "intelligence supply weather", vector: null }],
    });
    expect(result.candidates).toHaveLength(0); // passages are the only citable evidence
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
