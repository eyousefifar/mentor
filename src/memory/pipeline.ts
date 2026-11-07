import { asc, eq, sql } from "drizzle-orm";
import { config } from "../config";
import type { DbHandle } from "../db/client";
import { messages } from "../db/schema";
import { listActiveFacts, type MemoryFactRow } from "../db/repositories/memory-facts";
import { listMemoryVectors, upsertMemoryVector } from "../db/repositories/memory-vectors";
import { embed, type ProviderMode } from "../providers";
import { extractCandidates } from "./extract";
import { decideOps } from "./decide";
import { applyMemoryOps, type OpDecisionInput } from "./ops";
import { factSimilarity } from "./similarity";
import type { AppliedOp, CandidateFact, OpDecision, ParsedDecision } from "./types";

/**
 * docs/05 pipeline: Extract -> Decide -> Ops after each exchange.
 * - Extract: free-form bullets from the conversation tail (LLM).
 * - Dedup within the batch (similarity >= threshold + same subject).
 * - Decide: one op per candidate vs similar existing memories (LLM).
 * - Ops: deterministic, transactional application with audit rows.
 * Deterministic enforcement lives in ops.ts; a missing decide line or an
 * explicit-retraction-less DELETE is resolved in code here, never by the
 * model's say-so alone.
 */

const RETRACTION_RE =
  /\b(no longer|not anymore|don't anymore|stopped|retired?|quit|cancelled|retract(?:ed)?|never mind|changed my mind)\b/i;

export interface MemoryPipelineResult {
  ran: boolean;
  /** when ran=false (or nothing to do), why */
  skippedReason: string | null;
  candidates: CandidateFact[];
  decisions: OpDecision[];
  applied: AppliedOp[];
  newFactIds: string[];
  usageIn: number;
  usageOut: number;
}

export function noopResult(skippedReason: string): MemoryPipelineResult {
  return {
    ran: false,
    skippedReason,
    candidates: [],
    decisions: [],
    applied: [],
    newFactIds: [],
    usageIn: 0,
    usageOut: 0,
  };
}

/** Conversation tail in strict insert order (rowid breaks created_at ties). */
export function conversationTail(handle: DbHandle, sessionId: string, limit: number) {
  const rows = handle.db
    .select({ id: messages.id, role: messages.role, content: messages.content })
    .from(messages)
    .where(eq(messages.sessionId, sessionId))
    .orderBy(asc(messages.createdAt), sql`rowid`)
    .all();
  return rows.slice(-limit);
}

/** Merge same-subject near-duplicates inside one extract batch. */
export function dedupeCandidates(candidates: CandidateFact[]): CandidateFact[] {
  const kept: CandidateFact[] = [];
  for (const candidate of candidates) {
    let merged = false;
    for (const target of kept) {
      if (target.subject !== candidate.subject) continue;
      const similarity = factSimilarity(candidate.content, target.content, null, null);
      if (similarity >= config.memory.dedupSimilarity) {
        const candidateWins = candidate.confidence > target.confidence;
        if (candidateWins) {
          target.content = candidate.content;
          target.predicate = candidate.predicate;
          target.confidence = candidate.confidence;
          target.validFrom = candidate.validFrom;
          target.validUntil = candidate.validUntil;
          target.decayClass = candidate.decayClass;
          target.raw = candidate.raw;
        }
        target.mergedFrom.push(candidate.raw);
        merged = true;
        break;
      }
    }
    if (!merged) kept.push({ ...candidate, mergedFrom: [] });
  }
  return kept;
}

async function ensureFactVectors(
  handle: DbHandle,
  facts: MemoryFactRow[],
  opts: { providers?: ProviderMode },
): Promise<Map<string, number[]>> {
  const vectors = listMemoryVectors(
    handle,
    facts.map((fact) => fact.id),
  );
  const missing = facts.filter((fact) => !vectors.has(fact.id));
  if (missing.length > 0) {
    try {
      const result = await embed({
        db: handle,
        role: "document",
        texts: missing.map((fact) => fact.content),
        providers: opts.providers,
      });
      missing.forEach((fact, index) => {
        const vector = result.vectors[index];
        if (vector) {
          upsertMemoryVector(handle, fact.id, vector, result.dim);
          vectors.set(fact.id, vector);
        }
      });
    } catch {
      // lexical similarity remains
    }
  }
  return vectors;
}

export async function runMemoryPipeline(
  handle: DbHandle,
  opts: {
    sessionId: string;
    sourceMessageId?: string | null;
    providers?: ProviderMode;
    now?: Date;
    /** tail window override; session close runs a larger lookback (docs/05) */
    tailLimit?: number;
  },
): Promise<MemoryPipelineResult> {
  const now = opts.now ?? new Date();
  const tail = conversationTail(
    handle,
    opts.sessionId,
    opts.tailLimit ?? config.memory.tailMessages,
  );
  if (tail.length === 0) return noopResult("empty conversation tail");

  // ---- Extract ----
  let extractRes;
  try {
    extractRes = await extractCandidates(handle, {
      tail,
      messageId: opts.sourceMessageId ?? null,
      providers: opts.providers,
      now,
    });
  } catch (error) {
    console.error(
      "[memory] extract failed:",
      error instanceof Error ? error.message : String(error),
    );
    return noopResult("extract failed");
  }
  const candidates = dedupeCandidates(extractRes.candidates);
  if (candidates.length === 0) {
    return {
      ...noopResult("no durable facts"),
      usageIn: extractRes.usageIn,
      usageOut: extractRes.usageOut,
    };
  }

  // ---- Similar existing + vectors ----
  const activeFacts = listActiveFacts(handle);
  const factVectors = await ensureFactVectors(handle, activeFacts, { providers: opts.providers });
  const candidateVectors = new Map<number, number[]>();
  try {
    const result = await embed({
      db: handle,
      role: "document",
      texts: candidates.map((candidate) => candidate.content),
      providers: opts.providers,
    });
    result.vectors.forEach((vector, index) => {
      if (vector) candidateVectors.set(index + 1, vector);
    });
  } catch {
    // lexical similarity remains
  }

  // ---- Decide ----
  let decideRes;
  try {
    decideRes = await decideOps(handle, {
      candidates,
      candidateVectors,
      activeFacts,
      factVectors,
      messageId: opts.sourceMessageId ?? null,
      providers: opts.providers,
    });
  } catch (error) {
    console.error(
      "[memory] decide failed:",
      error instanceof Error ? error.message : String(error),
    );
    return {
      ...noopResult("decide failed"),
      candidates,
      usageIn: extractRes.usageIn,
      usageOut: extractRes.usageOut,
    };
  }

  // ---- Build enforced decisions (code fills the gaps the model left). ----
  const decisionByIndex = new Map<number, ParsedDecision>();
  for (const parsed of decideRes.decisions) decisionByIndex.set(parsed.candidateIndex, parsed);
  const inputs: OpDecisionInput[] = candidates.map((candidate, index) => {
    const parsed = decisionByIndex.get(index + 1);
    let action: OpDecision["action"] = (parsed?.action as OpDecision["action"]) ?? "SKIP";
    const targetId = parsed?.targetId ?? null;
    const reason = parsed?.reason ?? "no decide line; code default SKIP";
    let coerced: string | null = null;
    if (parsed === undefined) {
      coerced = "coerced missing decide line -> SKIP";
    } else if (action === "DELETE" && !RETRACTION_RE.test(candidate.content)) {
      action = "SKIP";
      coerced = "coerced DELETE->SKIP: no explicit retraction in the candidate";
    } else if ((action === "UPDATE" || action === "SUPERSEDE") && !targetId) {
      action = "ADD";
      coerced = `coerced ${parsed.action}->ADD: no target id given`;
    }
    return {
      decision: { candidate, action, targetId, reason, coerced } satisfies OpDecision,
      vector: candidateVectors.get(index + 1) ?? null,
    };
  });

  // ---- Ops (transactional, audited) ----
  const applied = applyMemoryOps(handle, {
    decisions: inputs,
    sourceMessageId: opts.sourceMessageId ?? null,
    factVectors,
    now,
  });

  return {
    ran: true,
    skippedReason: null,
    candidates,
    decisions: inputs.map((input) => input.decision),
    applied: applied.applied,
    newFactIds: applied.newFactIds,
    usageIn: extractRes.usageIn + decideRes.usageIn,
    usageOut: extractRes.usageOut + decideRes.usageOut,
  };
}
