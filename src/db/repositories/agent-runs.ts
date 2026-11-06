import { nanoid } from "nanoid";
import type { DbHandle } from "../client";
import { agentRuns } from "../schema";

export interface AgentRunInput {
  /** e.g. "m_..." when the run belongs to a persisted chat message */
  messageId?: string | null;
  /** stage label: task class, "embedding", "rewriting", ... */
  stage: string;
  model: string;
  /** prompt@name:vN - every prompt call is versioned (ANCHOR invariant 10) */
  promptVersion: string;
  usageIn?: number | null;
  usageOut?: number | null;
  /**
   * Redacted trace object. Callers must never place API keys, authorization
   * headers, or raw prompt text here; hashes and lengths only.
   */
  trace?: Record<string, unknown>;
}

/**
 * One row per agent/provider call (docs/11 trace discipline).
 * Returns the generated run id.
 */
export function recordAgentRun(handle: DbHandle, input: AgentRunInput): string {
  const id = `ar_${nanoid(12)}`;
  handle.db
    .insert(agentRuns)
    .values({
      id,
      messageId: input.messageId ?? null,
      stage: input.stage,
      model: input.model,
      promptVersion: input.promptVersion,
      usageIn: input.usageIn ?? null,
      usageOut: input.usageOut ?? null,
      traceJson: input.trace ? JSON.stringify(input.trace) : null,
    })
    .run();
  return id;
}
