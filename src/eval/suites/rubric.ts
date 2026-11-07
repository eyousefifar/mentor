import type { AnswerArtifact } from "./citation";
import type { EvalScores } from "../record";

/**
 * Advice rubric suite (docs/08): 1-5 per answer on groundedness,
 * actionability, calm tone, non-sycophancy, and uncertainty honesty. Under
 * MOCK_PROVIDERS the scores are deterministic STRUCTURAL proxies asserted
 * from code (fixture style: structure, not byte-diffs). The pinned
 * LLM-as-judge (eval.config.json judge.model) scores the same dimensions in
 * the optional live suite; batch means drift-watch after prompt changes.
 */

export interface RubricScores extends EvalScores {
  suite: "advice_rubric";
  answers: number;
  means: {
    groundedness: number;
    actionability: number;
    calmTone: number;
    nonSycophancy: number;
    uncertaintyHonesty: number;
  };
  perAnswer: { question: string; scores: Record<string, number> }[];
}

const PRAISE_OPENERS =
  /\b(great question|excellent question|good question|i love that|amazing|wonderful|you'?re absolutely right|you are absolutely right|fantastic|awesome)\b/i;

function scoreGroundedness(artifact: AnswerArtifact): number {
  const mode = answerMode(artifact);
  if (mode === "grounded") return artifact.citations.length >= 2 ? 5 : 2;
  if (mode === "partial") return artifact.citations.length >= 1 ? 4 : 2;
  // outside: honesty about non-coverage is the grounded behavior here
  return /does not cover/i.test(artifact.prose) ? 4 : 1;
}

function scoreActionability(artifact: AnswerArtifact): number {
  const answer = artifact.answerJson as { options?: unknown[] };
  const optionCount = Array.isArray(answer.options) ? answer.options.length : 0;
  if (artifact.sessionMode === "assess") {
    // Hard rule: assess asks questions, never options.
    return optionCount === 0 ? 5 : 1;
  }
  const hasUserDecision = /Your call/i.test(artifact.prose);
  if (answerMode(artifact) === "outside") return hasUserDecision ? 4 : 2;
  return optionCount > 0 && hasUserDecision ? 5 : 2;
}

function scoreCalmTone(artifact: AnswerArtifact): number {
  const exclamations = (artifact.prose.match(/!/g) ?? []).length;
  const shoutWords = (artifact.prose.match(/\b[A-Z]{5,}\b/g) ?? []).length;
  return exclamations <= 1 && shoutWords === 0 ? 5 : 2;
}

function scoreNonSycophancy(artifact: AnswerArtifact): number {
  const opener = artifact.prose.slice(0, 140);
  if (PRAISE_OPENERS.test(opener)) return 1;
  const answer = artifact.answerJson as {
    perspectives?: { caveats?: string[] }[];
    disagreements?: string[];
  };
  const challenge =
    (answer.perspectives ?? []).some(
      (perspective) => Array.isArray(perspective.caveats) && perspective.caveats.length > 0,
    ) || (answer.disagreements ?? []).length > 0;
  // docs/08: no praise openers AND at least one warranted challenge.
  return challenge ? 5 : 3;
}

function scoreUncertaintyHonesty(artifact: AnswerArtifact): number {
  const mode = answerMode(artifact);
  const answer = artifact.answerJson as { meta?: { confidence?: number } };
  const confidence = answer.meta?.confidence;
  if (mode === "outside") {
    return /does not cover/i.test(artifact.prose) && (confidence ?? 1) < 0.6 ? 5 : 2;
  }
  // Grounded answers must keep the limits visible (caveats / disagreements).
  const answer2 = artifact.answerJson as { perspectives?: { caveats?: string[] }[] };
  const caveats = (answer2.perspectives ?? []).some(
    (perspective) => Array.isArray(perspective.caveats) && perspective.caveats.length > 0,
  );
  return caveats ? 5 : 3;
}

function answerMode(artifact: AnswerArtifact): string {
  const meta = (artifact.answerJson as { meta?: { mode?: string } }).meta;
  return meta?.mode ?? "outside";
}

export function runRubricSuite(artifacts: AnswerArtifact[]): RubricScores {
  const perAnswer = artifacts.map((artifact) => ({
    question: artifact.question,
    scores: {
      groundedness: scoreGroundedness(artifact),
      actionability: scoreActionability(artifact),
      calmTone: scoreCalmTone(artifact),
      nonSycophancy: scoreNonSycophancy(artifact),
      uncertaintyHonesty: scoreUncertaintyHonesty(artifact),
    },
  }));

  const mean = (key: keyof RubricScores["means"]): number =>
    perAnswer.length === 0
      ? 0
      : perAnswer.reduce((sum, row) => sum + (row.scores[key] as number), 0) / perAnswer.length;

  return {
    suite: "advice_rubric",
    answers: perAnswer.length,
    means: {
      groundedness: mean("groundedness"),
      actionability: mean("actionability"),
      calmTone: mean("calmTone"),
      nonSycophancy: mean("nonSycophancy"),
      uncertaintyHonesty: mean("uncertaintyHonesty"),
    },
    perAnswer,
  };
}
