import {
  factHash,
  knuIdFor,
  type KnuWriteRow,
  type RelatedEdge,
} from "../db/repositories/knowledge-units";
import { normalizeForMatch } from "./normalize";
import { cosineSimilarity, resolveLocators, type KnuLocator, type PassageSpan } from "./locate";
import type { ExtractionProposition } from "./extraction";

/**
 * Stage 6 write path (docs/03): turn validated propositions into KNU rows
 * whose locators are derived from passage rows, then merge/dedup:
 * 1. exact dedup on the normalized-fact hash (within the batch and against
 *    prior KNUs of the same source),
 * 2. near-dup merge at cosine >= 0.92 against same-source KNUs: the new
 *    evidence (passage link + locators) is appended to the existing row, no
 *    new row is created,
 * 3. relation edges are collected per KNU; `contradicts` edges survive the
 *    merge unions (dedupe is by target+relation, never by relation kind).
 */

/** Default near-duplicate threshold (docs/03 stage 6). */
export const KNU_NEAR_DUP_COSINE = 0.92;

export interface KnuDraftContext {
  sourceId: string;
  model: string;
  promptVersion: string;
  usage: { in: number; out: number };
  /** passage id -> stored span for locator derivation */
  spanById: ReadonlyMap<string, PassageSpan>;
  /** page number -> 1-based line count, for multi-page spans */
  pageLineCounts: ReadonlyMap<number, number>;
  /** passage id -> situating context from the same extraction call */
  contextByPassage: ReadonlyMap<string, string>;
}

export interface KnuDraft {
  id: string;
  hash: string;
  passageIds: string[];
  fact: string;
  topics: string[];
  entities: string[];
  tone: string;
  confidence: number;
  locators: KnuLocator[];
  summary: string | null;
  relatedEdges: { passageId: string; rel: string }[];
}

/** Build drafts from assessed propositions; unknown passage ids are rejected. */
export function buildKnuDrafts(
  propositions: ExtractionProposition[],
  ctx: KnuDraftContext,
): { drafts: KnuDraft[]; droppedUnknown: number } {
  const drafts: KnuDraft[] = [];
  let droppedUnknown = 0;
  for (const proposition of propositions) {
    const span = ctx.spanById.get(proposition.passage_id);
    if (!span) {
      droppedUnknown += 1;
      continue;
    }
    const hash = factHash(proposition.fact);
    drafts.push({
      id: knuIdFor(ctx.sourceId, hash),
      hash,
      passageIds: [proposition.passage_id],
      fact: proposition.fact,
      topics: proposition.topics,
      entities: proposition.entities,
      tone: proposition.tone,
      confidence: proposition.confidence,
      locators: resolveLocators(proposition.locators, span, ctx.pageLineCounts),
      summary: ctx.contextByPassage.get(proposition.passage_id) ?? null,
      relatedEdges: proposition.related.map((edge) => ({
        passageId: edge.passage_id,
        rel: edge.rel,
      })),
    });
  }
  return { drafts, droppedUnknown };
}

export interface ExistingKnuEvidence {
  id: string;
  hash: string;
  passageIds: string[];
  locators: unknown[];
  related: RelatedEdge[];
  keywords: string[];
  entities: string[];
  /** current row fields preserved on merge */
  fact: string;
  summary: string | null;
  model: string;
  promptVersion: string;
  usage: { in: number; out: number };
}

export interface KnuMergePlan {
  /** full-row payloads for new and merged-into rows (upsert union applies) */
  upserts: KnuWriteRow[];
  created: number;
  mergedExact: number;
  mergedNear: number;
  /** passage-level edges to resolve onto KNU ids at finalize */
  pendingRelated: { knuId: string; passageId: string; rel: string }[];
}

export interface MergeOptions {
  /** normalized-fact hash -> embedding of the fact text */
  vectorsByHash: ReadonlyMap<string, number[]>;
  nearThreshold?: number;
}

function toUpsert(draft: KnuDraft, ctx: KnuDraftContext): KnuWriteRow {
  return {
    id: draft.id,
    sourceId: ctx.sourceId,
    passageIds: [...draft.passageIds],
    fact: draft.fact,
    summary: draft.summary,
    keywords: [...draft.topics],
    entities: [...draft.entities],
    locators: draft.locators as unknown[],
    related: [],
    model: ctx.model,
    promptVersion: ctx.promptVersion,
    usage: { ...ctx.usage },
    hash: draft.hash,
  };
}

function mergeInto(base: KnuWriteRow, draft: KnuDraft): KnuWriteRow {
  return {
    ...base,
    passageIds: [...new Set([...base.passageIds, ...draft.passageIds])],
    locators: dedupeByJson([...(base.locators as unknown[]), ...(draft.locators as unknown[])]),
    keywords: [...new Set([...base.keywords, ...draft.topics])],
    entities: [...new Set([...base.entities, ...draft.entities])],
  };
}

function dedupeByJson(values: unknown[]): unknown[] {
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const value of values) {
    const key = JSON.stringify(value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function toEvidence(row: KnuWriteRow): ExistingKnuEvidence {
  return {
    id: row.id,
    hash: row.hash,
    passageIds: [...row.passageIds],
    locators: [...row.locators],
    related: row.related.map((edge) => ({ ...edge })),
    keywords: [...row.keywords],
    entities: [...row.entities],
    fact: row.fact,
    summary: row.summary,
    model: row.model,
    promptVersion: row.promptVersion,
    usage: { ...row.usage },
  };
}

function evidenceToUpsert(evidence: ExistingKnuEvidence, sourceId: string): KnuWriteRow {
  return {
    id: evidence.id,
    sourceId,
    passageIds: [...evidence.passageIds],
    fact: evidence.fact,
    summary: evidence.summary,
    keywords: [...evidence.keywords],
    entities: [...evidence.entities],
    locators: [...evidence.locators],
    related: evidence.related.map((edge) => ({ ...edge })),
    model: evidence.model,
    promptVersion: evidence.promptVersion,
    usage: { ...evidence.usage },
    hash: evidence.hash,
  };
}

/**
 * Merge/dedup (docs/03 stage 6). `prior` holds the current same-source KNUs
 * (as upsert-shaped rows so merged output can be written back verbatim).
 * Deterministic: input order + id-sorted prior scan.
 */
export function mergeKnuDrafts(
  drafts: KnuDraft[],
  prior: KnuWriteRow[],
  ctx: KnuDraftContext,
  opts: MergeOptions,
): KnuMergePlan {
  const threshold = opts.nearThreshold ?? KNU_NEAR_DUP_COSINE;
  const plan: KnuMergePlan = {
    upserts: [],
    created: 0,
    mergedExact: 0,
    mergedNear: 0,
    pendingRelated: [],
  };

  // 1. within-batch exact dedup: group by normalized-fact hash.
  const byHash = new Map<string, KnuDraft>();
  for (const draft of drafts) {
    const kept = byHash.get(draft.hash);
    if (!kept) {
      byHash.set(draft.hash, draft);
      continue;
    }
    byHash.set(draft.hash, {
      ...kept,
      passageIds: [...new Set([...kept.passageIds, ...draft.passageIds])],
      locators: dedupeByJson([...kept.locators, ...draft.locators]) as KnuLocator[],
      confidence: Math.max(kept.confidence, draft.confidence),
      relatedEdges: dedupeEdges([...kept.relatedEdges, ...draft.relatedEdges]),
    });
  }

  // Prior evidence indexed by exact hash; near-dup scan covers the rest.
  const priorByHash = new Map<string, ExistingKnuEvidence>();
  const priorList: ExistingKnuEvidence[] = prior.map(toEvidence);
  const priorById = new Map<string, ExistingKnuEvidence>(
    priorList.map((evidence) => [evidence.id, evidence]),
  );
  for (const row of priorList) priorByHash.set(row.hash, row);

  const upsertById = new Map<string, KnuWriteRow>();
  const commit = (row: KnuWriteRow) => upsertById.set(row.id, row);

  for (const draft of byHash.values()) {
    const draftVector = opts.vectorsByHash.get(draft.hash) ?? null;

    const exact = priorByHash.get(draft.hash);
    if (exact) {
      const row = upsertById.get(exact.id) ?? evidenceToUpsert(exact, ctx.sourceId);
      commit(mergeInto(row, draft));
      plan.mergedExact += 1;
      plan.pendingRelated.push(...edgesOf(draft));
      continue;
    }

    // 2. near-dup against same-source KNUs (prior rows and earlier drafts
    // accepted in this call): append evidence, never create a row.
    let nearTargetId: string | null = null;
    if (draftVector) {
      for (const evidence of priorList) {
        const vector = opts.vectorsByHash.get(evidence.hash);
        if (vector && cosineSimilarity(draftVector, vector) >= threshold) {
          nearTargetId = evidence.id;
          break;
        }
      }
      if (!nearTargetId) {
        for (const accepted of byHash.values()) {
          if (accepted.hash === draft.hash) continue;
          if (!upsertById.has(accepted.id)) continue; // not accepted yet
          const vector = opts.vectorsByHash.get(accepted.hash);
          if (vector && cosineSimilarity(draftVector, vector) >= threshold) {
            nearTargetId = upsertById.get(accepted.id)?.id ?? accepted.id;
            break;
          }
        }
      }
    }
    if (nearTargetId) {
      // Seed the write set from the prior row when this call has not
      // touched it yet (first merge always goes through here).
      let nearRow = upsertById.get(nearTargetId);
      if (!nearRow) {
        const evidence = priorById.get(nearTargetId);
        if (evidence) {
          nearRow = evidenceToUpsert(evidence, ctx.sourceId);
          upsertById.set(nearRow.id, nearRow);
        }
      }
      if (nearRow) {
        commit(mergeInto(nearRow, draft));
        plan.mergedNear += 1;
        plan.pendingRelated.push(...edgesOf(draft));
        continue;
      }
    }

    // 3. new KNU row.
    commit(toUpsert(draft, ctx));
    plan.created += 1;
    plan.pendingRelated.push(...edgesOf(draft));
  }

  plan.upserts = [...upsertById.values()];
  return plan;
}

function edgesOf(draft: KnuDraft): { knuId: string; passageId: string; rel: string }[] {
  return draft.relatedEdges.map((edge) => ({
    knuId: draft.id,
    passageId: edge.passageId,
    rel: edge.rel,
  }));
}

function dedupeEdges(
  edges: { passageId: string; rel: string }[],
): { passageId: string; rel: string }[] {
  const seen = new Set<string>();
  const out: { passageId: string; rel: string }[] = [];
  for (const edge of edges) {
    const key = `${edge.passageId}|${edge.rel}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(edge);
  }
  return out;
}

export { knuIdFor, factHash, normalizeForMatch };
