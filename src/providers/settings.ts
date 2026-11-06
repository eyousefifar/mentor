import { config } from "../config";
import type { ProviderName, TaskClass } from "./types";

/**
 * Provider configs and model routing (docs/01, docs/02).
 * One OpenAI-compatible adapter serves all three providers; only the
 * base URL, key, and model id change.
 *
 * Ordered fallback chain per docs/01: synthesis and reflection go
 * cloud-first (Z.AI -> AvalAI -> local); everything else is local-only.
 */
export const PROVIDER_CHAINS: Record<TaskClass, ProviderName[]> = {
  extraction: ["llamacpp"],
  retrieval_decisions: ["llamacpp"],
  memory_extract: ["llamacpp"],
  synthesis: ["zai", "avalai", "llamacpp"],
  reflection: ["zai", "avalai", "llamacpp"],
};

export function providerBaseUrl(provider: ProviderName): string {
  switch (provider) {
    case "llamacpp":
      return config.llamacpp.chatUrl;
    case "zai":
      return config.zai.baseUrl;
    case "avalai":
      return config.avalai.baseUrl;
  }
}

/**
 * Escalation chain for chunker extraction (docs/03 stage 5): hard cases
 * (low confidence, invalid schema output, dialogue-heavy passages) re-run
 * the batch call against cloud only. Passed as ChatCallOptions.chain.
 */
export const CLOUD_EXTRACTION_CHAIN: ProviderName[] = ["zai", "avalai"];

export function providerApiKey(provider: ProviderName): string | null {
  switch (provider) {
    case "llamacpp":
      return null; // LAN host, no key
    case "zai":
      return config.zai.apiKey;
    case "avalai":
      return config.avalai.apiKey;
  }
}

export function providerConfigured(provider: ProviderName): boolean {
  return providerApiKey(provider) !== null || provider === "llamacpp";
}

/**
 * Resolve the model id for a provider. Returns null when the provider cannot
 * serve (AvalAI without a configured/resolvable model id). The task class
 * routes the provider chain (PROVIDER_CHAINS); today each provider serves
 * every task it appears in with one model (docs/01 routing table).
 */
export function resolveModel(provider: ProviderName): string | null {
  switch (provider) {
    case "llamacpp":
      // Local Qwen3.8-9B serves extraction, decisions, memory, and the
      // synthesis fallback lane (docs/01 routing table).
      return config.models.extraction;
    case "zai":
      return config.models.synthesis;
    case "avalai":
      return config.avalai.model; // null -> adapter resolves via /models
  }
}

let avalaiModelsPromise: Promise<string | null> | null = null;

/**
 * AvalAI does not pin the DeepSeek flash id in the spec (docs/02): resolve it
 * once per process from GET {base}/models - first id containing "deepseek",
 * else the first id in sorted order. Env MODEL_AVALAI overrides.
 */
export async function resolveAvalaiModel(): Promise<string | null> {
  if (config.avalai.model) return config.avalai.model;
  if (!providerConfigured("avalai")) return null;
  avalaiModelsPromise ??= (async () => {
    try {
      const response = await fetch(`${config.avalai.baseUrl}/models`, {
        headers: { Authorization: `Bearer ${config.avalai.apiKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return null;
      const body = (await response.json()) as { data?: { id?: string }[] };
      const ids = (body.data ?? [])
        .map((m) => m.id ?? "")
        .filter((id) => id.length > 0)
        .sort();
      return ids.find((id) => id.toLowerCase().includes("deepseek")) ?? ids[0] ?? null;
    } catch {
      return null;
    }
  })();
  return avalaiModelsPromise;
}

export function resetAvalaiModelResolution(): void {
  avalaiModelsPromise = null;
}
