import { inArray } from "drizzle-orm";
import type { DbHandle } from "../client";
import { knowledgeUnits, mentors, sources } from "../schema";
import type { SearchFilters } from "../../search/hybrid";
import type { MentorFrame } from "../../prompts/translate";

/**
 * Per-mentor frame map (docs/04): mentors.bio plus the topics this mentor
 * talks in (top KNU keywords/entities, deterministic counts). Feeds the
 * translate + synthesis prompts.
 */

function parseTerms(json: string | null): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string" && value.length > 0)
      : [];
  } catch {
    return [];
  }
}

export function listMentorFrames(
  handle: DbHandle,
  filters: SearchFilters = {},
): MentorFrame[] {
  const wantMentor = filters.mentor?.trim().toLowerCase();
  const wantKind = filters.kind?.trim();

  const mentorRows = handle.db.select().from(mentors).all();
  const sourceRows = handle.db.select().from(sources).all();
  const sourcesByMentor = new Map<string, string[]>();
  for (const source of sourceRows) {
    if (wantKind && source.kind !== wantKind) continue;
    const list = sourcesByMentor.get(source.mentorId) ?? [];
    list.push(source.id);
    sourcesByMentor.set(source.mentorId, list);
  }

  const scopes = mentorRows
    .filter((mentor) => (wantMentor ? mentor.name.toLowerCase().includes(wantMentor) : true))
    .filter((mentor) => (sourcesByMentor.get(mentor.id) ?? []).length > 0);
  if (scopes.length === 0) return [];

  const sourceIds = scopes.flatMap((scope) => sourcesByMentor.get(scope.id) as string[]);
  const knuRows = handle.db
    .select({ sourceId: knowledgeUnits.sourceId, keywords: knowledgeUnits.keywords, entities: knowledgeUnits.entities })
    .from(knowledgeUnits)
    .where(inArray(knowledgeUnits.sourceId, sourceIds))
    .all();
  const mentorBySource = new Map(
    handle.db
      .select({ id: sources.id, mentorId: sources.mentorId })
      .from(sources)
      .where(inArray(sources.id, sourceIds))
      .all()
      .map((row) => [row.id, row.mentorId]),
  );

  const topicCounts = new Map<string, Map<string, number>>();
  for (const row of knuRows) {
    const mentorId = mentorBySource.get(row.sourceId);
    if (!mentorId) continue;
    const counts = topicCounts.get(mentorId) ?? new Map<string, number>();
    for (const term of parseTerms(row.keywords).concat(parseTerms(row.entities))) {
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }
    topicCounts.set(mentorId, counts);
  }

  return scopes.map((scope) => {
    const counts = topicCounts.get(scope.id) ?? new Map<string, number>();
    return {
      name: scope.name,
      bio: scope.bio,
      topics: [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 8)
        .map(([term]) => term),
    };
  });
}
