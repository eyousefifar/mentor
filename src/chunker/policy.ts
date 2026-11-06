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

/**
 * sources.policy_version composes every policy that produced the derived
 * rows (docs/01 policy versioning, docs/03 stage 3): chunk policy + embed
 * model/dim + extraction prompt. Any component change forces a re-index
 * because the noop check compares the full composite.
 */
export function composePolicyVersion(
  chunkVersion: string,
  embedModel: string,
  embedDim: number,
  promptVersion: string,
): string {
  return `${chunkVersion}|embed_model@${embedModel}:${embedDim}|${promptVersion}`;
}
