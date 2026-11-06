/**
 * The deterministic chunk policy (docs/03 stage 2): 400-token target,
 * 250-600 working range, 800 hard cap, 15% overlap only on forced splits.
 * Changing a policy creates new derived rows; truth rows keep lineage via
 * lineage_id, so the version string is part of every passage row.
 */
export interface ChunkPolicy {
  name: "chunk_policy";
  version: string;
  targetTokens: number;
  minTokens: number;
  softMaxTokens: number;
  hardMaxTokens: number;
  overlapRatio: number;
}

export const CHUNK_POLICY: ChunkPolicy = {
  name: "chunk_policy",
  version: "chunk_policy@1",
  targetTokens: 400,
  minTokens: 250,
  softMaxTokens: 600,
  hardMaxTokens: 800,
  overlapRatio: 0.15,
};
