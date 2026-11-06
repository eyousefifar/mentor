import staticPlugin from "@elysiajs/static";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Elysia } from "elysia";
import { createApiApp } from "./api";
import { config } from "./config";
import { runMigrations } from "./db/migrate";

const distDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "dist",
);

// Idempotent; keeps a fresh checkout runnable without a manual migrate step.
runMigrations(config.dbPath);

const app = new Elysia({ name: "mentor" }).use(createApiApp());

if (existsSync(distDir)) {
  const statics = await staticPlugin({
    assets: distDir,
    prefix: "/",
    indexHTML: true,
    silent: true,
  });
  app.use(statics);
}

app.listen(config.port);

console.log(
  `[mentor] listening on http://localhost:${config.port} (providers: ${config.mockProviders ? "mock" : "live"}, ui: ${existsSync(distDir) ? "built" : "not built"})`,
);

export default app;
