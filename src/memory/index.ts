export {
  classifyBullet,
  classifyBullets,
  classifyType,
  extractBulletLines,
  predicateOf,
  subjectOf,
} from "./classify";
export { extractCandidates } from "./extract";
export { decideOps, parseDecisionLines, similarExisting } from "./decide";
export { applyMemoryOps, archiveTemporaryPastTtl, newFactId, type OpDecisionInput } from "./ops";
export {
  buildMemoryBlock,
  factLine,
  MEMORY_RELEVANCE_TASK,
  validityLabel,
  type BuildBlockDeps,
} from "./inject";
export { runMemoryPipeline, conversationTail, dedupeCandidates } from "./pipeline";
export { runReflection } from "./reflect";
export { applyBoundaryFilters, loadBoundaryFacts } from "./boundaries";
export {
  boundaryViolates,
  cosineOf,
  factSimilarity,
  lexicalSimilarity,
  significantWords,
} from "./similarity";
export type {
  AppliedOp,
  CandidateFact,
  MemoryBlockResult,
  OpDecision,
  ParsedDecision,
  ReflectionOutput,
} from "./types";
