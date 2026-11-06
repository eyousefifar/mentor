import staticPlugin from "@elysiajs/static";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Elysia } from "elysia";
import { createApiApp } from "./api";
import { config } from "./config";
import { runMigrations } from "./db/migrate";
import { openDb } from "./db/client";
import { startWorker } from "./jobs/queue";

const distDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");

// Idempotent; keeps a fresh checkout runnable without a manual migrate step.
runMigrations(config.dbPath);

// One process, one db handle: API routes and the job worker share it.
const db = openDb(config.dbPath);
const worker = startWorker(db, { pollMs: 2000 });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    worker.stop();
    db.sqlite.close();
    process.exit(0);
  });
}

const app = new Elysia({ name: "mentor" }).use(createApiApp({ db }));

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
