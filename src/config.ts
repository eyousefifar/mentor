import { z } from "zod";
import path from "node:path";

/**
 * All LLM/embedding routing config (docs/01 provider model routing).
 * Keys live only in .env and are never logged or serialized.
 */
const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  MENTOR_DB_PATH: z.string().min(1).default("data/mentor.sqlite"),
  EMBED_DIM: z.coerce.number().int().positive().default(1024),
  MOCK_PROVIDERS: z.string().optional(),

  ZAI_API_KEY: z.string().optional(),
  ZAI_BASE_URL: z.url().default("https://api.z.ai/api/coding/paas/v4"),

  AVALAI_API_KEY: z.string().optional(),
  AVALAI_BASE_URL: z.url().default("https://api.avalai.ir/v1"),

  LLAMACPP_CHAT_URL: z.url().default("http://192.168.254.13:8080/v1"),
  /** Demo embedder is local MLX (`bun run embed`). The name is historical. */
  LLAMACPP_EMBED_URL: z.url().default("http://127.0.0.1:8081/v1"),

  MODEL_EXTRACTION: z.string().min(1).default("qwen3.8-9b"),
  MODEL_SYNTHESIS: z.string().min(1).default("glm-5.3-flash"),
  /** Optional override; when unset the AvalAI /models endpoint resolves it. */
  MODEL_AVALAI: z.string().optional(),
  MODEL_EMBED: z.string().min(1).default("qwen3-embedding-0.6b"),

  /** docs/03 cloud-spend budget per source (USD, planning estimate). */
  MAX_CLOUD_COST_USD: z.coerce.number().min(0).default(1),

  /** docs/05 memory injection budget (tokens, ~4 chars/token estimate). */
  MEMORY_BLOCK_MAX_TOKENS: z.coerce.number().int().positive().default(600),
  MEMORY_CORE_MAX_TOKENS: z.coerce.number().int().positive().default(150),
  MEMORY_CORE_MAX_FACTS: z.coerce.number().int().positive().default(5),
  /** docs/05 relevance gate for memory injection (tunable). */
  MEMORY_RELEVANCE_GATE: z.coerce.number().min(0).max(1).default(0.35),
  /** docs/05 dedup: merge when similarity >= this AND same subject. */
  MEMORY_DEDUP_COSINE: z.coerce.number().min(0).max(1).default(0.9),
  /** Similarity floor for the decide prompt's EXISTING SIMILAR pool. */
  MEMORY_SIMILAR_FLOOR: z.coerce.number().min(0).max(1).default(0.3),
  /** docs/05: confidence below this flags a fact for user review. */
  MEMORY_FLAG_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.6),
  /** docs/05 reflection cadence (days); POST /reflect forces a run. */
  REFLECT_INTERVAL_DAYS: z.coerce.number().int().min(1).default(7),
});

const parsed = envSchema.parse(process.env);

/** Uploads live next to the database so tmp-db tests stay self-contained. */
const uploadDir = path.resolve(path.dirname(path.resolve(parsed.MENTOR_DB_PATH)), "uploads");

export const config = {
  port: parsed.PORT,
  dbPath: path.resolve(parsed.MENTOR_DB_PATH),
  uploadDir,
  embedDim: parsed.EMBED_DIM,
  mockProviders: parsed.MOCK_PROVIDERS === "1",

  zai: {
    apiKey: parsed.ZAI_API_KEY?.trim() || null,
    baseUrl: parsed.ZAI_BASE_URL,
  },
  avalai: {
    apiKey: parsed.AVALAI_API_KEY?.trim() || null,
    baseUrl: parsed.AVALAI_BASE_URL,
    /** When null, the adapter resolves the id from GET /models at first use. */
    model: parsed.MODEL_AVALAI?.trim() || null,
  },
  llamacpp: {
    chatUrl: parsed.LLAMACPP_CHAT_URL,
    embedUrl: parsed.LLAMACPP_EMBED_URL,
  },
  models: {
    extraction: parsed.MODEL_EXTRACTION,
    synthesis: parsed.MODEL_SYNTHESIS,
    embed: parsed.MODEL_EMBED,
  },
  maxCloudCostUsd: parsed.MAX_CLOUD_COST_USD,
  memory: {
    blockMaxTokens: parsed.MEMORY_BLOCK_MAX_TOKENS,
    coreMaxTokens: parsed.MEMORY_CORE_MAX_TOKENS,
    coreMaxFacts: parsed.MEMORY_CORE_MAX_FACTS,
    relevanceGate: parsed.MEMORY_RELEVANCE_GATE,
    dedupSimilarity: parsed.MEMORY_DEDUP_COSINE,
    similarFloor: parsed.MEMORY_SIMILAR_FLOOR,
    flagConfidence: parsed.MEMORY_FLAG_CONFIDENCE,
    tailMessages: 8,
  },
  reflectIntervalDays: parsed.REFLECT_INTERVAL_DAYS,
};

export type Config = typeof config;
