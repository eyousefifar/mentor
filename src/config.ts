import { z } from "zod";

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  MENTOR_DB_PATH: z.string().min(1).default("data/mentor.sqlite"),
  EMBED_DIM: z.coerce.number().int().positive().default(1024),
  MOCK_PROVIDERS: z.string().optional(),
});

const parsed = envSchema.parse(process.env);

export const config = {
  port: parsed.PORT,
  dbPath: parsed.MENTOR_DB_PATH,
  embedDim: parsed.EMBED_DIM,
  mockProviders: parsed.MOCK_PROVIDERS === "1",
};
