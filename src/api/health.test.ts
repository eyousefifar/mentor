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
});
