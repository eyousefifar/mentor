export { chatComplete, chatStructured, chatStream } from "./chat";
export {
  embed,
  buildEmbedInput,
  type EmbedOptions,
  type EmbedResult,
  type EmbedRole,
} from "./embed";
export {
  PROVIDER_CHAINS,
  providerConfigured,
  resolveAvalaiModel,
  resetAvalaiModelResolution,
} from "./settings";
export { probeModelHosts, type ModelHostStatus, type HostStatus } from "./host";
export {
  clearMockScripts,
  setMockScripts,
  mockEmbedVector,
  MOCK_CHAT_MODEL,
  MOCK_EMBED_MODEL,
  estimateTokens,
} from "./mock";
export { clearMemCache } from "../db/repositories/embedding-cache";
export {
  ProviderError,
  SchemaViolationError,
  type ChatCallOptions,
  type ChatCallResult,
  type ChatStreamHandle,
  type ProviderMode,
  type ProviderName,
  type ProviderUsage,
  type TaskClass,
} from "./types";
