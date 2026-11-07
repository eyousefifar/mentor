import type { DbHandle } from "../db/client";
import {
  factHash,
  getMemoryFact,
  insertMemoryEvent,
  insertMemoryFact,
  listActiveFacts,
  updateMemoryFact,
  type MemoryFactRow,
  type MemoryOp,
} from "../db/repositories/memory-facts";
import { nanoid } from "nanoid";
import { config } from "../config";
import { factSimilarity } from "./similarity";
import type { AppliedOp, OpDecision } from "./types";

/**
 * docs/05 Ops stage: deterministic, transactional application of the
 * decide output. The model proposed; this code decides legality:
 * - SUPERSEDE closes the old fact (valid_until=now, status=superseded,
 *   superseded_by=new id) and keeps full history in memory_events.
 * - UPDATE is legal only against the same subject AND type; anything else
 *   coerces to ADD (audited).
 * - ADD runs the >= similarity dedup guard against active facts of the
 *   same subject: merge (keep higher confidence, union sources) instead of
 *   duplicating (docs/05 dedup).
 * - Confidence < flag threshold lands as status='flagged'.
 * - DELETE is a soft archive (closed status set; audit rows must survive).
 */

export interface OpDecisionInput {
  decision: OpDecision;
  /** candidate embedding for the dedup guard (null -> lexical only) */
  vector: number[] | null;
}

export interface ApplyOpsResult {
  applied: AppliedOp[];
  newFactIds: string[];
}

interface ApplyContext {
  handle: DbHandle;
  activeFacts: MemoryFactRow[];
  factVectors: Map<string, number[]>;
  sourceMessageId: string | null;
  now: Date;
}

function statusFor(confidence: number | null): string {
  return confidence !== null && confidence < config.memory.flagConfidence ? "flagged" : "active";
}

function insertCandidateFact(
  ctx: ApplyContext,
  decision: OpDecision,
  extra: { supersedes?: string } = {},
): MemoryFactRow {
  const candidate = decision.candidate;
  const fact = insertMemoryFact(ctx.handle, {
    type: candidate.type,
    subject: candidate.subject,
    predicate: candidate.predicate,
    content: candidate.content,
    validFrom: candidate.validFrom,
    validUntil: candidate.validUntil,
    decayClass: candidate.decayClass,
    status: statusFor(candidate.confidence),
    confidence: candidate.confidence,
    sourceMessageId: ctx.sourceMessageId,
  });
  insertMemoryEvent(ctx.handle, {
    memoryFactId: fact.id,
    op: "ADD",
    reason: decision.reason,
    payload: {
      raw: candidate.raw,
      type: candidate.type,
      subject: candidate.subject,
      predicate: candidate.predicate,
      confidence: candidate.confidence,
      sourceMessageId: ctx.sourceMessageId,
      supersedes: extra.supersedes ?? null,
      mergedFrom: candidate.mergedFrom,
      coerced: decision.coerced,
    },
    ts: ctx.now.toISOString(),
  });
  return fact;
}

/**
 * docs/05 dedup guard: same subject AND similarity >= threshold merges the
 * candidate into the existing fact (keep higher confidence, union sources)
 * instead of inserting a duplicate row.
 */
function findDedupTarget(
  ctx: ApplyContext,
  decision: OpDecision,
  vector: number[] | null,
): {
  fact: MemoryFactRow;
  similarity: number;
} | null {
  let best: { fact: MemoryFactRow; similarity: number } | null = null;
  for (const fact of ctx.activeFacts) {
    if (fact.subject !== decision.candidate.subject) continue;
    const similarity = factSimilarity(
      decision.candidate.content,
      fact.content,
      vector,
      ctx.factVectors.get(fact.id) ?? null,
    );
    if (
      similarity >= config.memory.dedupSimilarity &&
      (best === null || similarity > best.similarity)
    ) {
      best = { fact, similarity };
    }
  }
  return best;
}

function applyAdd(ctx: ApplyContext, input: OpDecisionInput, out: AppliedOp[]): void {
  const { decision } = input;
  const dedupTarget = findDedupTarget(ctx, decision, input.vector);
  if (dedupTarget) {
    const candidateWins = decision.candidate.confidence > (dedupTarget.fact.confidence ?? 0);
    updateMemoryFact(ctx.handle, dedupTarget.fact.id, {
      content: candidateWins ? decision.candidate.content : dedupTarget.fact.content,
      predicate: candidateWins
        ? decision.candidate.predicate
        : (dedupTarget.fact.predicate ?? decision.candidate.predicate),
      confidence: Math.max(decision.candidate.confidence, dedupTarget.fact.confidence ?? 0),
      status: statusFor(Math.max(decision.candidate.confidence, dedupTarget.fact.confidence ?? 0)),
    });
    insertMemoryEvent(ctx.handle, {
      memoryFactId: dedupTarget.fact.id,
      op: "UPDATE",
      reason: `dedup merge: similarity ${dedupTarget.similarity.toFixed(3)} >= ${config.memory.dedupSimilarity} with same subject; kept higher confidence, union sources`,
      payload: {
        candidateRaw: decision.candidate.raw,
        candidateSourceMessageId: ctx.sourceMessageId,
        keptExistingContent: !candidateWins,
        mergedFrom: decision.candidate.mergedFrom,
      },
      ts: ctx.now.toISOString(),
    });
    out.push({
      op: "UPDATE",
      factId: dedupTarget.fact.id,
      reason: decision.reason,
      coerced: decision.coerced ?? "dedup merge",
    });
    return;
  }
  const fact = insertCandidateFact(ctx, decision);
  ctx.activeFacts.push(fact);
  out.push({ op: "ADD", factId: fact.id, reason: decision.reason, coerced: decision.coerced });
}

function applyUpdate(ctx: ApplyContext, input: OpDecisionInput, out: AppliedOp[]): void {
  const { decision } = input;
  const target = decision.targetId ? getMemoryFact(ctx.handle, decision.targetId) : null;
  const legal =
    target !== null &&
    target.status === "active" &&
    target.subject === decision.candidate.subject &&
    target.type === decision.candidate.type;
  if (!legal) {
    const coerced =
      target === null
        ? `coerced UPDATE->ADD: target ${decision.targetId ?? "(none)"} not found`
        : `coerced UPDATE->ADD: target subject/type mismatch (${target.subject}/${target.type})`;
    applyAdd(ctx, { ...input, decision: { ...decision, coerced } }, out);
    return;
  }
  const before = {
    content: target.content,
    confidence: target.confidence,
    predicate: target.predicate,
  };
  updateMemoryFact(ctx.handle, target.id, {
    content: decision.candidate.content,
    predicate: decision.candidate.predicate,
    confidence: Math.max(decision.candidate.confidence, target.confidence ?? 0),
  });
  insertMemoryEvent(ctx.handle, {
    memoryFactId: target.id,
    op: "UPDATE",
    reason: decision.reason,
    payload: { before, after: decision.candidate.raw, coerced: decision.coerced },
    ts: ctx.now.toISOString(),
  });
  out.push({ op: "UPDATE", factId: target.id, reason: decision.reason, coerced: decision.coerced });
}

function applySupersede(ctx: ApplyContext, input: OpDecisionInput, out: AppliedOp[]): void {
  const { decision } = input;
  const target = decision.targetId ? getMemoryFact(ctx.handle, decision.targetId) : null;
  if (!target || target.status !== "active") {
    const coerced = `coerced SUPERSEDE->ADD: target ${decision.targetId ?? "(none)"} not active`;
    applyAdd(ctx, { ...input, decision: { ...decision, coerced } }, out);
    return;
  }
  const newFact = insertCandidateFact(ctx, decision, { supersedes: target.id });
  updateMemoryFact(ctx.handle, target.id, {
    status: "superseded",
    validUntil: ctx.now.toISOString(),
    supersededBy: newFact.id,
  });
  insertMemoryEvent(ctx.handle, {
    memoryFactId: target.id,
    op: "SUPERSEDE",
    reason: decision.reason,
    payload: {
      supersededBy: newFact.id,
      newContent: decision.candidate.raw,
      closedAt: ctx.now.toISOString(),
    },
    ts: ctx.now.toISOString(),
  });
  const index = ctx.activeFacts.findIndex((fact) => fact.id === target.id);
  if (index >= 0) ctx.activeFacts.splice(index, 1);
  ctx.activeFacts.push(newFact);
  out.push({
    op: "SUPERSEDE",
    factId: target.id,
    reason: decision.reason,
    coerced: decision.coerced,
  });
}

function applyDelete(ctx: ApplyContext, decision: OpDecision, out: AppliedOp[]): void {
  const target = decision.targetId ? getMemoryFact(ctx.handle, decision.targetId) : null;
  if (!target) {
    // nothing to delete; audit nothing (closed world)
    return;
  }
  updateMemoryFact(ctx.handle, target.id, {
    status: "expired",
    validUntil: ctx.now.toISOString(),
  });
  insertMemoryEvent(ctx.handle, {
    memoryFactId: target.id,
    op: "DELETE",
    reason: decision.reason || "explicit retraction",
    payload: { snapshot: target, retraction: true },
    ts: ctx.now.toISOString(),
  });
  const index = ctx.activeFacts.findIndex((fact) => fact.id === target.id);
  if (index >= 0) ctx.activeFacts.splice(index, 1);
  out.push({
    op: "DELETE",
    factId: target.id,
    reason: decision.reason,
    coerced: decision.coerced,
  });
}

function applySkip(ctx: ApplyContext, decision: OpDecision, out: AppliedOp[]): void {
  if (decision.targetId && getMemoryFact(ctx.handle, decision.targetId)) {
    insertMemoryEvent(ctx.handle, {
      memoryFactId: decision.targetId,
      op: "SKIP",
      reason: decision.reason,
      payload: { candidateRaw: decision.candidate.raw },
      ts: ctx.now.toISOString(),
    });
  }
  out.push({
    op: "SKIP",
    factId: decision.targetId ?? "",
    reason: decision.reason,
    coerced: decision.coerced,
  });
}

/**
 * Apply enforced decisions transactionally. Unknown actions coerce to ADD
 * with an audit note (fail-open to memory, never to data loss).
 */
export function applyMemoryOps(
  handle: DbHandle,
  opts: {
    decisions: OpDecisionInput[];
    sourceMessageId: string | null;
    factVectors: Map<string, number[]>;
    now?: Date;
  },
): ApplyOpsResult {
  const now = opts.now ?? new Date();
  const applied: AppliedOp[] = [];
  const newFactIds: string[] = [];
  if (opts.decisions.length === 0) return { applied, newFactIds };

  handle.db.transaction((tx) => {
    const txHandle: DbHandle = { sqlite: handle.sqlite, db: tx };
    const ctx: ApplyContext = {
      handle: txHandle,
      activeFacts: listActiveFacts(txHandle),
      factVectors: opts.factVectors,
      sourceMessageId: opts.sourceMessageId,
      now,
    };
    for (const input of opts.decisions) {
      const action = (input.decision.action as MemoryOp) ?? "ADD";
      switch (action) {
        case "ADD":
          applyAdd(ctx, input, applied);
          break;
        case "UPDATE":
          applyUpdate(ctx, input, applied);
          break;
        case "SUPERSEDE":
          applySupersede(ctx, input, applied);
          break;
        case "DELETE":
          applyDelete(ctx, input.decision, applied);
          break;
        case "SKIP":
          applySkip(ctx, input.decision, applied);
          break;
        default: {
          const coerced = `coerced ${String(action)}->ADD: unknown action`;
          applyAdd(
            ctx,
            { ...input, decision: { ...input.decision, action: "ADD", coerced } },
            applied,
          );
        }
      }
    }
  });

  for (const op of applied) {
    if (op.op === "ADD" && op.factId.startsWith("f_")) newFactIds.push(op.factId);
  }
  return { applied, newFactIds };
}

/**
 * Deterministic TTL sweep (docs/05 decay): temporary facts past their
 * valid_until archive to status='expired'. The reflection job calls this
 * in addition to whatever the model proposed; it never auto-deletes
 * durable (non-temporary) facts.
 */
export function archiveTemporaryPastTtl(
  handle: DbHandle,
  now: Date = new Date(),
): { archivedIds: string[]; eventIds: string[] } {
  const nowIso = now.toISOString();
  const facts = listActiveFacts(handle).filter(
    (fact) =>
      fact.decayClass === "temporary" && fact.validUntil !== null && fact.validUntil <= nowIso,
  );
  const archivedIds: string[] = [];
  const eventIds: string[] = [];
  handle.db.transaction((tx) => {
    const txHandle: DbHandle = { sqlite: handle.sqlite, db: tx };
    for (const fact of facts) {
      updateMemoryFact(txHandle, fact.id, { status: "expired" });
      const event = insertMemoryEvent(txHandle, {
        memoryFactId: fact.id,
        op: "UPDATE",
        reason: "decay: temporary fact past its TTL archived",
        payload: { validUntil: fact.validUntil, archivedAt: nowIso },
        ts: nowIso,
      });
      archivedIds.push(fact.id);
      eventIds.push(event.id);
    }
  });
  return { archivedIds, eventIds };
}

/** Shared fact-id generator for callers outside ops (keeps f_ prefix local). */
export function newFactId(): string {
  return `f_${nanoid(12)}`;
}

export { factHash };
