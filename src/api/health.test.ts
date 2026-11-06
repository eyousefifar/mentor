import { describe, expect, test } from "bun:test";
import { createApiApp } from "./index";

describe("GET /api/health", () => {
  test("returns ok with provider mode", async () => {
    const app = createApiApp();
    const response = await app.handle(new Request("http://localhost/api/health"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.service).toBe("mentor");
    expect(["mock", "live"]).toContain(body.providers);
  });

  test("unknown api route returns 404", async () => {
    const app = createApiApp();
    const response = await app.handle(new Request("http://localhost/api/nope"));
    expect(response.status).toBe(404);
  });
});
