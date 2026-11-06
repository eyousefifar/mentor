import { Elysia } from "elysia";
import { config } from "../config";

/** API routes. Zod-validated bodies arrive with the first POST routes. */
export function createApiApp() {
  return new Elysia({ name: "api", prefix: "/api" }).get("/health", () => ({
    ok: true,
    service: "mentor",
    providers: config.mockProviders ? "mock" : "live",
  }));
}
