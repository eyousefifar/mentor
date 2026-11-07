import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  reporter: "list",
  // one worker: every spec shares one server + one sqlite db, and the
  // retrieval corpus is global. Parallel files seed corpora concurrently,
  // which races advice.spec's mentor-specific assertions (Sun Tzu/Seneca).
  // Serial file order (advice -> health -> journey -> memory) keeps each
  // spec's corpus assumptions deterministic; the suite stays well under a
  // minute at fixture scale.
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:3000",
    trace: "off",
  },
  webServer: {
    // a fresh db per run keeps the suite deterministic: facts, sessions and
    // reflections from earlier local runs must not leak into assertions
    // (data/e2e.sqlite is a generated artifact; advice.spec seeds its own corpus)
    command: "rm -f data/e2e.sqlite data/e2e.sqlite-wal data/e2e.sqlite-shm && bun src/index.ts",
    url: "http://127.0.0.1:3000/api/health",
    timeout: 30_000,
    reuseExistingServer: !process.env.CI,
    env: {
      MOCK_PROVIDERS: "1",
      PORT: "3000",
      MENTOR_DB_PATH: "data/e2e.sqlite",
    },
  },
});
