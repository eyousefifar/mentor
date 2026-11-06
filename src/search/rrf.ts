/**
 * Reciprocal Rank Fusion (docs/04): score(d) = SUM over channels of
 * 1/(k + rank_i(d)), rank is 1-based. k=60 is the spec constant.
 * Pure function, unit-tested without a db (docs/08 unit layer).
 */

export const RRF_K = 60;

export interface FusedHit {
  id: string;
  score: number;
  /** channels that contributed, in fixed first-appearance order */
  channels: string[];
  /** best (smallest) rank across channels */
  bestRank: number;
}

export function rrfScore(rank: number, k: number = RRF_K): number {
  return 1 / (k + Math.max(1, Math.floor(rank)));
}

/**
 * Fuse ordered id lists (each list is a channel's ranking, best first).
 * Deterministic: equal scores break by id lexicographic order.
 */
export function rrfFuse(lists: { channel: string; ids: string[] }[], k: number = RRF_K): FusedHit[] {
  const scores = new Map<string, { score: number; channels: string[]; bestRank: number }>();
  for (const list of lists) {
    const seen = new Set<string>();
    list.ids.forEach((id, index) => {
      if (seen.has(id)) return; // a channel never votes twice for one id
      seen.add(id);
      const rank = index + 1;
      const entry = scores.get(id);
      if (entry) {
        entry.score += rrfScore(rank, k);
        if (!entry.channels.includes(list.channel)) entry.channels.push(list.channel);
        entry.bestRank = Math.min(entry.bestRank, rank);
      } else {
        scores.set(id, { score: rrfScore(rank, k), channels: [list.channel], bestRank: rank });
      }
    });
  }
  return [...scores.entries()]
    .map(([id, entry]) => ({
      id,
      score: entry.score,
      channels: [...entry.channels],
      bestRank: entry.bestRank,
    }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
