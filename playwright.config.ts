import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 30_000,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:3000",
    trace: "off",
  },
  webServer: {
    command: "bun src/index.ts",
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
