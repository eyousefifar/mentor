import { embed } from "../../providers/embed";
import { EMBED_TASK_RETRIEVAL } from "../../agent/loop";
import { hybridSearch, type ResearchCandidate } from "../../search/hybrid";
import type { DbHandle } from "../../db/client";
import type { EvalScores } from "../record";
import type { LabeledTarget } from "../corpus";

/**
 * Retrieval hit-rate suite (docs/08): hand-labeled situation questions ->
 * target passages; the production hybrid search (FTS5 + vector, RRF k=60)
 * runs on the raw question with the query-side instruction prefix. Reports
 * hit@5 + MRR per mentor and overall. This is the offline regression gate
 * for ANY index/embedding change ("the embedder is the biggest silent
 * regressor"); under MOCK_PROVIDERS the vector channels are deterministic
 * hash embeddings, so the baseline is stable run to run.
 */

export const HIT_K = 5;

export interface RetrievalScores extends EvalScores {
  suite: "retrieval";
  queryPath: "raw_question_no_rewrite";
  pairs: number;
  hitAt5: number;
  mrr: number;
  perMentor: { mentor: string; pairs: number; hitAt5: number; mrr: number }[];
  misses: { id: string; bestRank: number | null }[];
}

function rankOfTarget(candidates: ResearchCandidate[], targetPassageId: string): number | null {
  for (let index = 0; index < candidates.length; index += 1) {
    if (candidates[index].passageId === targetPassageId) return index + 1;
  }
  return null;
}

export async function runRetrievalSuite(
  handle: DbHandle,
  targets: LabeledTarget[],
): Promise<RetrievalScores> {
  const perQuestion: { mentor: string; rank: number | null }[] = [];

  for (const target of targets) {
    // Same embed path as the research loop: query role + instruction prefix
    // (ANCHOR invariant 7), cache-backed.
    const embedded = await embed({
      db: handle,
      role: "query",
      task: EMBED_TASK_RETRIEVAL,
      texts: [target.pair.question],
    });
    const result = hybridSearch(handle, {
      queries: [{ text: target.pair.question, vector: embedded.vectors[0] ?? null }],
      filters: { mentor: null, kind: null },
    });
    perQuestion.push({
      mentor: target.mentorName,
      rank: rankOfTarget(result.candidates.slice(0, HIT_K), target.passage.id),
    });
  }

  const scoreOf = (rows: { rank: number | null }[]): { hitAt5: number; mrr: number } => {
    if (rows.length === 0) return { hitAt5: 0, mrr: 0 };
    const hits = rows.filter((row) => row.rank !== null).length;
    const mrr = rows.reduce((sum, row) => sum + (row.rank === null ? 0 : 1 / row.rank), 0);
    return { hitAt5: hits / rows.length, mrr: mrr / rows.length };
  };

  const overall = scoreOf(perQuestion);
  const mentors = [...new Set(perQuestion.map((row) => row.mentor))].sort();
  const perMentor = mentors.map((mentor) => {
    const rows = perQuestion.filter((row) => row.mentor === mentor);
    return { mentor, pairs: rows.length, ...scoreOf(rows) };
  });

  return {
    suite: "retrieval",
    queryPath: "raw_question_no_rewrite",
    pairs: perQuestion.length,
    hitAt5: overall.hitAt5,
    mrr: overall.mrr,
    perMentor,
    misses: targets
      .map((target, index) => ({ id: target.pair.id, bestRank: perQuestion[index].rank }))
      .filter((row) => row.bestRank === null),
  };
}
