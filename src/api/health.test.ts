import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApiApp } from "./index";
import { openDb } from "../db/client";
import { runMigrations } from "../db/migrate";

describe("GET /api/health", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "mentor-api-"));
  const handle = (() => {
    const dbPath = path.join(dir, "test.sqlite");
    runMigrations(dbPath);
    return openDb(dbPath);
  })();

  afterAll(() => {
    handle.sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("returns ok with provider mode", async () => {
    const app = createApiApp({ db: handle });
    const response = await app.handle(new Request("http://localhost/api/health"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.service).toBe("mentor");
    expect(["mock", "live"]).toContain(body.providers);
  });

  test("unknown api route returns 404", async () => {
    const app = createApiApp({ db: handle });
    const response = await app.handle(new Request("http://localhost/api/nope"));
    expect(response.status).toBe(404);
  });

  test("host status in mock mode answers without any outbound socket", async () => {
    const attempts: string[] = [];
    const originalFetch = globalThis.fetch;
    // any probe attempt under mock blows up the run (docs/10 screen 4 gate)
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const target =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      attempts.push(target);
      throw new Error(`outbound socket attempted in mock mode: ${target}`);
    }) as unknown as typeof fetch;
    try {
      const app = createApiApp({ db: handle });
      const response = await app.handle(new Request("http://localhost/api/health/host"));
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        mock: boolean;
        chat: string;
        embed: string;
      };
      expect(body.mock).toBe(true);
      expect(body.chat).toBe("unprobed");
      expect(body.embed).toBe("unprobed");
      expect(attempts).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
