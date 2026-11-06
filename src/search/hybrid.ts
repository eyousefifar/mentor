import { inArray } from "drizzle-orm";
import type { DbHandle } from "../db/client";
import { knowledgeUnits, mentors, passages, sources } from "../db/schema";
import type { KnuRow } from "../db/repositories/knowledge-units";
import { ftsSearchKnus, ftsSearchPassages, ranksOf } from "./fts";
import { rrfFuse } from "./rrf";
import { vectorSearch } from "./vector";

/**
 * Hybrid retrieval (docs/04): per-mentor fusion of four channels (FTS
 * passages, FTS KNUs, vec KNUs, vec passages), RRF k=60, fused top 25.
 * Per-mentor top-5 then re-fuse so one huge corpus cannot crowd out a
 * small one. Pure functions over the db; the caller (agent loop) supplies
 * query texts and pre-computed query vectors.
 */

export const CHANNEL_LIMIT = 50;
export const PER_MENTOR_TOP_K = 5;
export const FUSED_CAP = 25;
/** docs/04: rerank top 20 when a reranker is enabled; v1 ships RRF-only. */
export const JUDGE_CANDIDATE_CAP = 20;

export interface SearchFilters {
  mentor?: string | null;
  kind?: string | null;
}

export type SearchChannel = "fts_passage" | "fts_knu" | "vec_passage" | "vec_knu";

export interface ResearchCandidate {
  /** anchor passage: the only quotable target of this candidate */
  passageId: string;
  sourceId: string;
  mentorId: string;
  mentorName: string;
  sourceTitle: string | null;
  kind: string;
  nodePath: string | null;
  pageFrom: number | null;
  lineFrom: number | null;
  pageTo: number | null;
  lineTo: number | null;
  text: string;
  /** KNU provenance (search input), never the citation itself */
  knuIds: string[];
  facts: string[];
  score: number;
  channels: SearchChannel[];
}

export interface HybridSearchResult {
  candidates: ResearchCandidate[];
  channelCounts: Record<SearchChannel, number>;
  perMentorCounts: Record<string, number>;
}

interface MentorScope {
  mentorId: string;
  mentorName: string;
  bio: string | null;
  sourceIds: string[];
}

/** Resolve mentors and their source ids, applying mentor/kind filters. */
function resolveScopes(handle: DbHandle, filters: SearchFilters): MentorScope[] {
  const mentorRows = handle.db.select().from(mentors).all();
  const sourceRows = handle.db.select().from(sources).all();

  const wantMentor = filters.mentor?.trim().toLowerCase();
  const wantKind = filters.kind?.trim();

  const byMentor = new Map<string, string[]>();
  for (const source of sourceRows) {
    if (wantKind && source.kind !== wantKind) continue;
    const list = byMentor.get(source.mentorId) ?? [];
    list.push(source.id);
    byMentor.set(source.mentorId, list);
  }

  return mentorRows
    .filter((mentor) => (wantMentor ? mentor.name.toLowerCase().includes(wantMentor) : true))
    .filter((mentor) => (byMentor.get(mentor.id) ?? []).length > 0)
    .map((mentor) => ({
      mentorId: mentor.id,
      mentorName: mentor.name,
      bio: mentor.bio,
      sourceIds: byMentor.get(mentor.id) as string[],
    }));
}

/**
 * KNU hits anchor to their first linked current passage (that passage is
 * the only quotable target); the enrichment pass below attaches the KNU
 * ids + facts to that anchor candidate.
 */
function safeIds(json: string | null): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** Per-mentor RRF fusion over all channels for one mentor scope. */
function perMentorFusion(
  handle: DbHandle,
  scope: MentorScope,
  queries: { text: string; vector: number[] | null }[],
): { id: string; score: number; channels: SearchChannel[] }[] {
  const lists: { channel: SearchChannel | string; ids: string[] }[] = [];
  for (const query of queries) {
    const ftsPassages = ftsSearchPassages(handle, query.text, {
      sourceIds: scope.sourceIds,
      limit: CHANNEL_LIMIT,
    });
    const ftsKnus = ftsSearchKnus(handle, query.text, {
      sourceIds: scope.sourceIds,
      limit: CHANNEL_LIMIT,
    });
    lists.push({ channel: "fts_passage", ids: ranksOf(ftsPassages) });
    lists.push({ channel: "fts_knu", ids: ranksOf(ftsKnus) });
    if (query.vector && query.vector.length > 0) {
      const vecPassages = vectorSearch(handle, "passage", {
        vector: query.vector,
        sourceIds: scope.sourceIds,
        limit: CHANNEL_LIMIT,
      });
      const vecKnus = vectorSearch(handle, "knu", {
        vector: query.vector,
        sourceIds: scope.sourceIds,
        limit: CHANNEL_LIMIT,
      });
      lists.push({ channel: "vec_passage", ids: vecPassages.map((hit) => hit.id) });
      lists.push({ channel: "vec_knu", ids: vecKnus.map((hit) => hit.id) });
    }
  }
  return rrfFuse(lists).slice(0, PER_MENTOR_TOP_K).map((hit) => ({
    id: hit.id,
    score: hit.score,
    channels: hit.channels as SearchChannel[],
  }));
}

/** Enrich fused ids into research candidates (passage-anchored). */
function enrich(
  handle: DbHandle,
  fused: { id: string; score: number; channels: SearchChannel[] }[],
  scopes: MentorScope[],
): ResearchCandidate[] {
  if (fused.length === 0) return [];

  // Split the fused list by row type (p_* passages cite directly; k_* KNU
  // hits anchor to their first linked current passage, the only quotable
  // target). KNU ids and passage ids are disjoint namespaces.
  const fusedPassageIds = [
    ...new Set(fused.filter((hit) => !hit.id.startsWith("k_")).map((hit) => hit.id)),
  ];
  const fusedKnuIds = [
    ...new Set(fused.filter((hit) => hit.id.startsWith("k_")).map((hit) => hit.id)),
  ];

  const knuRows =
    fusedKnuIds.length > 0
      ? handle.db.select().from(knowledgeUnits).where(inArray(knowledgeUnits.id, fusedKnuIds)).all()
      : [];

  // Every passage row the candidates could anchor to: fused passages plus
  // the linked passages of fused KNU hits (anchor resolution needs them).
  const linkedPassageIds = knuRows.flatMap((knu) => safeIds(knu.passageIds));
  const neededIds = [...new Set([...fusedPassageIds, ...linkedPassageIds])];
  if (neededIds.length === 0) return [];
  const passageRows = handle.db.select().from(passages).where(inArray(passages.id, neededIds)).all();
  const byId = new Map(passageRows.map((row) => [row.id, row]));

  // First linked current passage per fused KNU (docs/04 hybrid search).
  const anchorOfKnu = new Map<string, string>();
  for (const knu of knuRows) {
    for (const pid of safeIds(knu.passageIds)) {
      const row = byId.get(pid);
      if (row && row.isCurrent === 1) {
        anchorOfKnu.set(knu.id, pid);
        break;
      }
    }
  }
  const knuById = new Map(knuRows.map((row) => [row.id, row]));

  const usedSourceIds = [...new Set(passageRows.map((row) => row.sourceId))];
  const sourceRows =
    usedSourceIds.length > 0
      ? handle.db.select().from(sources).where(inArray(sources.id, usedSourceIds)).all()
      : [];
  const sourceById = new Map(
    sourceRows.map((row) => [row.id, { id: row.id, title: row.title, kind: row.kind, mentorId: row.mentorId }]),
  );
  const scopeById = new Map(scopes.map((scope) => [scope.mentorId, scope]));

  interface AnchorEntry {
    score: number;
    channels: SearchChannel[];
    knus: KnuRow[];
  }
  const byAnchor = new Map<string, AnchorEntry>();
  for (const hit of fused) {
    const anchorId = hit.id.startsWith("k_") ? anchorOfKnu.get(hit.id) : hit.id;
    if (!anchorId) continue;
    const anchor = byId.get(anchorId);
    if (!anchor || anchor.isCurrent !== 1) continue;
    const source = sourceById.get(anchor.sourceId);
    const scope = source ? scopeById.get(source.mentorId) : undefined;
    if (!source || !scope) continue;

    const existing = byAnchor.get(anchorId);
    if (existing) {
      // Same anchor reached through several fused ids (passage hit + KNU
      // hits): one candidate, best score, union of channels.
      existing.score = Math.max(existing.score, hit.score);
      for (const channel of hit.channels) {
        if (!existing.channels.includes(channel)) existing.channels.push(channel);
      }
    } else {
      byAnchor.set(anchorId, { score: hit.score, channels: [...hit.channels], knus: [] });
    }
    if (hit.id.startsWith("k_")) {
      const knu = knuById.get(hit.id);
      const entry = byAnchor.get(anchorId)!;
      if (knu && !entry.knus.some((row) => row.id === knu.id)) entry.knus.push(knu);
    }
  }

  const candidates: ResearchCandidate[] = [];
  for (const [anchorId, entry] of byAnchor) {
    const anchor = byId.get(anchorId)!;
    const source = sourceById.get(anchor.sourceId)!;
    const scope = scopeById.get(source.mentorId)!;
    candidates.push({
      passageId: anchor.id,
      sourceId: anchor.sourceId,
      mentorId: scope.mentorId,
      mentorName: scope.mentorName,
      sourceTitle: source.title,
      kind: source.kind,
      nodePath: anchor.nodePath,
      pageFrom: anchor.pageFrom,
      lineFrom: anchor.lineFrom,
      pageTo: anchor.pageTo,
      lineTo: anchor.lineTo,
      text: anchor.text,
      knuIds: entry.knus.map((knu) => knu.id),
      facts: entry.knus.map((knu) => knu.fact),
      score: entry.score,
      channels: entry.channels,
    });
  }
  return candidates;
}

/**
 * Full hybrid retrieval: per-mentor channel fusion -> top-5 per mentor ->
 * re-fuse -> enrich -> fused top FUSED_CAP. Vectors align with queries by
 * index (null skips the dense channels for that query).
 */
export function hybridSearch(
  handle: DbHandle,
  opts: {
    queries: { text: string; vector: number[] | null }[];
    filters?: SearchFilters;
    fusedCap?: number;
  },
): HybridSearchResult & { scopes: (MentorScope & { topics: string[] })[] } {
  const scopes = resolveScopes(handle, opts.filters ?? {});

  // One per-mentor fusion pass; reuse it for the mentor-level re-fuse and
  // for channel/score provenance of the survivors.
  const perMentor = new Map<string, { id: string; score: number; channels: SearchChannel[] }[]>();
  const perMentorLists: { channel: string; ids: string[] }[] = [];
  for (const scope of scopes) {
    const hits = perMentorFusion(handle, scope, opts.queries);
    perMentor.set(scope.mentorId, hits);
    perMentorLists.push({ channel: `mentor:${scope.mentorId}`, ids: hits.map((hit) => hit.id) });
  }
  const fused = rrfFuse(perMentorLists).slice(0, opts.fusedCap ?? FUSED_CAP);

  const channelById = new Map<string, SearchChannel[]>();
  const scoreById = new Map<string, number>();
  for (const scope of scopes) {
    for (const hit of perMentor.get(scope.mentorId) ?? []) {
      if (!fused.some((f) => f.id === hit.id)) continue;
      const existing = channelById.get(hit.id) ?? [];
      for (const channel of hit.channels) {
        if (!existing.includes(channel)) existing.push(channel);
      }
      channelById.set(hit.id, existing);
      scoreById.set(hit.id, Math.max(scoreById.get(hit.id) ?? 0, hit.score));
    }
  }

  const candidates = enrich(
    handle,
    fused.map((hit) => ({
      id: hit.id,
      score: scoreById.get(hit.id) ?? hit.score,
      channels: channelById.get(hit.id) ?? [],
    })),
    scopes,
  );

  const channelCounts = { fts_passage: 0, fts_knu: 0, vec_passage: 0, vec_knu: 0 } as Record<
    SearchChannel,
    number
  >;
  const perMentorCounts: Record<string, number> = {};
  for (const candidate of candidates) {
    for (const channel of candidate.channels) channelCounts[channel] += 1;
    perMentorCounts[candidate.mentorName] = (perMentorCounts[candidate.mentorName] ?? 0) + 1;
  }

  const topicsByMentor = knuTopicsByMentor(handle, scopes.map((scope) => scope.mentorId));

  return {
    candidates,
    channelCounts,
    perMentorCounts,
    scopes: scopes.map((scope) => ({ ...scope, topics: topicsByMentor.get(scope.mentorId) ?? [] })),
  };
}

/** Channel hit totals per mentor, for thin-corpus detection. */
export function channelTotals(
  handle: DbHandle,
  opts: {
    queries: { text: string; vector: number[] | null }[];
    filters?: SearchFilters;
  },
): { fts: number; vec: number } {
  const scopes = resolveScopes(handle, opts.filters ?? {});
  let fts = 0;
  let vec = 0;
  for (const scope of scopes) {
    for (const query of opts.queries) {
      fts +=
        ftsSearchPassages(handle, query.text, { sourceIds: scope.sourceIds, limit: CHANNEL_LIMIT })
          .length +
        ftsSearchKnus(handle, query.text, { sourceIds: scope.sourceIds, limit: CHANNEL_LIMIT })
          .length;
      if (query.vector && query.vector.length > 0) {
        vec +=
          vectorSearch(handle, "passage", {
            vector: query.vector,
            sourceIds: scope.sourceIds,
            limit: CHANNEL_LIMIT,
          }).length +
          vectorSearch(handle, "knu", {
            vector: query.vector,
            sourceIds: scope.sourceIds,
            limit: CHANNEL_LIMIT,
          }).length;
      }
    }
  }
  return { fts, vec };
}

/** Top KNU keywords/entities per mentor: the per-mentor frame map (docs/04). */
function knuTopicsByMentor(handle: DbHandle, mentorIds: string[]): Map<string, string[]> {
  const topics = new Map<string, string[]>();
  if (mentorIds.length === 0) return topics;
  const rows = handle.db
    .select({ sourceId: knowledgeUnits.sourceId, keywords: knowledgeUnits.keywords, entities: knowledgeUnits.entities })
    .from(knowledgeUnits)
    .where(inArray(knowledgeUnits.sourceId, handle.db.select({ id: sources.id }).from(sources).where(inArray(sources.mentorId, mentorIds)).all().map((r) => r.id)))
    .all();
  const sourceMentor = new Map(
    handle.db
      .select({ id: sources.id, mentorId: sources.mentorId })
      .from(sources)
      .where(inArray(sources.mentorId, mentorIds))
      .all()
      .map((row) => [row.id, row.mentorId]),
  );
  const counts = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const mentorId = sourceMentor.get(row.sourceId);
    if (!mentorId) continue;
    const mentorCounts = counts.get(mentorId) ?? new Map<string, number>();
    for (const term of parseTerms(row.keywords).concat(parseTerms(row.entities))) {
      mentorCounts.set(term, (mentorCounts.get(term) ?? 0) + 1);
    }
    counts.set(mentorId, mentorCounts);
  }
  for (const [mentorId, mentorCounts] of counts) {
    topics.set(
      mentorId,
      [...mentorCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 8)
        .map(([term]) => term),
    );
  }
  return topics;
}

function parseTerms(json: string | null): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
  } catch {
    return [];
  }
}
