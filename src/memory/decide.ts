import type { DbHandle } from "../db/client";
import type { MemoryFactRow } from "../db/repositories/memory-facts";
import { chatComplete, type ProviderMode } from "../providers";
import {
  MEMORY_DECIDE_PROMPT_VERSION,
  buildMemoryDecidePrompt,
  buildMemoryDecideSystem,
  type DecideCandidateLine,
  type DecideExistingLine,
} from "../prompts/memory-decide";
import { config } from "../config";
import { factSimilarity, lexicalSimilarity } from "./similarity";
import type { CandidateFact, ParsedDecision } from "./types";

/**
 * docs/05 Decide stage: per candidate, one op vs the similar existing
 * memories. Output lines are parsed strictly; code enforces the rules
 * afterwards (applyMemoryOps coerces illegal UPDATE/SUPERSEDE targets).
 */

export interface DecideResult {
  decisions: ParsedDecision[];
  usageIn: number;
  usageOut: number;
  runId: string;
  raw: string;
}

const DECISION_LINE_RE =
  /^Fact\s+(\d+)\s*:\s*(ADD|UPDATE|SUPERSEDE|DELETE|SKIP)(?:\s+([A-Za-z0-9_-]+))?\s*[-–—:]\s*(.*)$/i;

/** Parse "Fact N: ACTION <id>? - reason" lines; ignore all prose. */
export function parseDecisionLines(modelText: string): ParsedDecision[] {
  const decisions: ParsedDecision[] = [];
  for (const line of modelText.split("\n")) {
    const match = line.trim().match(DECISION_LINE_RE);
    if (!match) continue;
    const action = match[2].toUpperCase();
    decisions.push({
      candidateIndex: Number(match[1]),
      action,
      targetId: match[3] ?? null,
      reason: match[4].trim().slice(0, 300),
    });
  }
  return decisions;
}

/**
 * The EXISTING SIMILAR pool shown to the decide call: active facts above
 * the similarity floor for that candidate, plus same-subject facts (the
 * only legal UPDATE/SUPERSEDE targets - vector noise must never crowd
 * them out of the pool). Each subset is capped; docs/07 has no numeric
 * pool rule, so the bound stays a code-side prompt budget.
 */
export function similarExisting(
  candidate: CandidateFact,
  candidateVector: number[] | null,
  activeFacts: MemoryFactRow[],
  factVectors: Map<string, number[]>,
  opts: { floor?: number; cap?: number } = {},
): { fact: MemoryFactRow; similarity: number }[] {
  const floor = opts.floor ?? config.memory.similarFloor;
  const cap = opts.cap ?? 5;
  const scored = activeFacts.map((fact) => ({
    fact,
    similarity: factSimilarity(
      candidate.content,
      fact.content,
      candidateVector,
      factVectors.get(fact.id) ?? null,
    ),
  }));
  const byRank = (
    a: { fact: MemoryFactRow; similarity: number },
    b: { fact: MemoryFactRow; similarity: number },
  ) => b.similarity - a.similarity || a.fact.id.localeCompare(b.fact.id);
  const aboveFloor = scored
    .filter((entry) => entry.similarity >= floor)
    .sort(byRank)
    .slice(0, cap);
  // Same-subject entries are the only legal UPDATE/SUPERSEDE targets, so
  // they rank by the deterministic lexical term: with synthetic or missing
  // embeddings the cosine term is content-blind noise and must not evict
  // the true target from the pool.
  const sameSubject = scored
    .filter((entry) => entry.fact.subject === candidate.subject)
    .map((entry) => ({
      fact: entry.fact,
      similarity: entry.similarity,
      lexical: lexicalSimilarity(candidate.content, entry.fact.content),
    }))
    .sort((a, b) => b.lexical - a.lexical || a.fact.id.localeCompare(b.fact.id))
    .slice(0, cap);
  const pool = new Map<string, { fact: MemoryFactRow; similarity: number }>();
  for (const entry of [...aboveFloor, ...sameSubject]) pool.set(entry.fact.id, entry);
  return [...pool.values()].sort(byRank);
}

function toExistingLine(fact: MemoryFactRow): DecideExistingLine {
  return {
    id: fact.id,
    content: fact.content,
    validFrom: fact.validFrom,
    validUntil: fact.validUntil,
    status: fact.status,
  };
}

function toCandidateLine(candidate: CandidateFact, index: number): DecideCandidateLine {
  return {
    index,
    subject: candidate.subject,
    type: candidate.type,
    content: candidate.content,
    confidence: candidate.confidence,
    validFrom: candidate.validFrom,
    validUntil: candidate.validUntil,
  };
}

export async function decideOps(
  handle: DbHandle,
  opts: {
    candidates: CandidateFact[];
    candidateVectors: Map<number, number[]>;
    activeFacts: MemoryFactRow[];
    factVectors: Map<string, number[]>;
    messageId?: string | null;
    providers?: ProviderMode;
  },
): Promise<DecideResult> {
  if (opts.candidates.length === 0) {
    return { decisions: [], usageIn: 0, usageOut: 0, runId: "", raw: "" };
  }
  const perCandidate = opts.candidates.map((candidate, index) => ({
    candidate,
    similar: similarExisting(
      candidate,
      opts.candidateVectors.get(index + 1) ?? null,
      opts.activeFacts,
      opts.factVectors,
    ),
  }));

  const poolById = new Map<string, MemoryFactRow>();
  for (const entry of perCandidate) {
    for (const { fact } of entry.similar) poolById.set(fact.id, fact);
  }

  const result = await chatComplete({
    db: handle,
    taskClass: "memory_extract",
    promptVersion: MEMORY_DECIDE_PROMPT_VERSION,
    system: buildMemoryDecideSystem(),
    prompt: buildMemoryDecidePrompt({
      candidates: opts.candidates.map((candidate, index) => toCandidateLine(candidate, index + 1)),
      existing: [...poolById.values()].map(toExistingLine),
    }),
    messageId: opts.messageId ?? null,
    stage: "memory_decide",
    temperature: 0.2,
    providers: opts.providers,
  });

  // Drop decisions for candidate indexes that do not exist (closed world).
  const validIndexes = new Set(opts.candidates.map((_, index) => index + 1));
  const decisions = parseDecisionLines(result.text).filter((decision) =>
    validIndexes.has(decision.candidateIndex),
  );
  return {
    decisions,
    usageIn: result.usage.inputTokens,
    usageOut: result.usage.outputTokens,
    runId: result.runId,
    raw: result.text,
  };
}
