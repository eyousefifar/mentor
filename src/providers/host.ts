import { config } from "../config";

/**
 * llama.cpp host probe for the jobs/health screen (docs/10 screen 4). This
 * is a /health GET, not an LLM/embedding call, but it still lives in
 * src/providers so every outbound provider socket stays in one module.
 * Never throws: a down host is a status, not an error. Callers must gate on
 * config.mockProviders - the e2e/offline rule forbids sockets under mock.
 */

const PROBE_TIMEOUT_MS = 2500;

export type HostStatus = "up" | "down";

/** Config urls end in /v1 (OpenAI-compatible); llama-server serves /health at root. */
function hostRoot(url: string): string {
  return url.replace(/\/v1\/?$/, "");
}

async function probe(url: string): Promise<HostStatus> {
  try {
    const response = await fetch(`${url}/health`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return response.ok ? "up" : "down";
  } catch {
    return "down";
  }
}

export interface ModelHostStatus {
  chat: HostStatus;
  embed: HostStatus;
}

export async function probeModelHosts(): Promise<ModelHostStatus> {
  const [chat, embed] = await Promise.all([
    probe(hostRoot(config.llamacpp.chatUrl)),
    probe(hostRoot(config.llamacpp.embedUrl)),
  ]);
  return { chat, embed };
}
