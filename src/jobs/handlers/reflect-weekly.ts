import type { DbHandle } from "../../db/client";
import { runReflection } from "../../memory/reflect";
import { saveCheckpoint, type JobRow } from "../../db/repositories/jobs";
import type { JobHandlerResult } from "../queue";

/**
 * docs/05 reflection job payload: { trigger: "schedule" | "manual" }.
 * One reflection pass is a single LLM call + deterministic ops, so there
 * is nothing to checkpoint mid-run; the checkpoint records the trigger
 * before the call for observability on resume.
 */
export async function runReflectJob(handle: DbHandle, job: JobRow): Promise<JobHandlerResult> {
  let trigger = "manual";
  try {
    const payload = JSON.parse(job.payloadJson ?? "{}") as { trigger?: string };
    trigger = payload.trigger ?? "manual";
  } catch {
    // default trigger
  }
  saveCheckpoint(handle, job.id, { trigger, startedAt: new Date().toISOString() });
  const result = await runReflection(handle, {
    trigger: trigger === "schedule" ? "schedule" : "manual",
  });
  return { outcome: "done", noop: result.digest.length === 0 && result.themes.length === 0 };
}
