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
  LLAMACPP_EMBED_URL: z.url().default("http://192.168.254.13:8081/v1"),

  MODEL_EXTRACTION: z.string().min(1).default("qwen3.8-9b"),
  MODEL_SYNTHESIS: z.string().min(1).default("glm-5.3-flash"),
  /** Optional override; when unset the AvalAI /models endpoint resolves it. */
  MODEL_AVALAI: z.string().optional(),
  MODEL_EMBED: z.string().min(1).default("qwen3-embedding-0.6b"),

  /** docs/03 cloud-spend budget per source (USD, planning estimate). */
  MAX_CLOUD_COST_USD: z.coerce.number().min(0).default(1),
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
};

export type Config = typeof config;
