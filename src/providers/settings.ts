import { config } from "../config";
import type { ProviderName, TaskClass } from "./types";

/**
 * Provider configs and model routing.
 * One OpenAI-compatible adapter serves every provider; only the base URL,
 * key, and model id change.
 *
 * Demo routing: every task class is Z.AI `glm-5.3-flash` (the coding-plan
 * OpenAI base). The LAN llama.cpp host and AvalAI stay in the type system
 * so a chain override can still name them, but the default chain does not
 * dial them.
 */
export const PROVIDER_CHAINS: Record<TaskClass, ProviderName[]> = {
  extraction: ["zai"],
  retrieval_decisions: ["zai"],
  memory_extract: ["zai"],
  synthesis: ["zai"],
  reflection: ["zai"],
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
      return config.models.extraction;
    case "zai":
      // One chat model for every task class (demo: glm-5.3-flash).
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
