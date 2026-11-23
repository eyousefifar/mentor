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

async function probeUrl(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Embed server: llama.cpp serves /health at the host root; the MLX server serves both. */
async function probeEmbed(embedUrl: string): Promise<HostStatus> {
  const root = hostRoot(embedUrl);
  const models = `${embedUrl.replace(/\/$/, "")}/models`;
  if (await probeUrl(`${root}/health`)) return "up";
  if (await probeUrl(models)) return "up";
  return "down";
}

export interface ModelHostStatus {
  chat: HostStatus;
  embed: HostStatus;
}

/**
 * Chat is "up" when a Z.AI key is configured (no socket: the jobs screen
 * must not call the coding-plan API just to paint a badge). Embed is a
 * real probe of LLAMACPP_EMBED_URL, which the demo points at local MLX.
 */
export async function probeModelHosts(): Promise<ModelHostStatus> {
  const embed = await probeEmbed(config.llamacpp.embedUrl);
  const chat: HostStatus = config.zai.apiKey ? "up" : "down";
  return { chat, embed };
}
