import type { DbHandle } from "../db/client";
import { chatStructured } from "../providers/chat";
import type { ChatCallResult } from "../providers/types";
import { CLOUD_EXTRACTION_CHAIN } from "../providers/settings";
import {
  assessExtraction,
  extractionOutputSchema,
  type ExtractionAssessment,
  type ExtractionOutput,
} from "./extraction";
import {
  CONTEXTUALIZE_EXTRACT_PROMPT_VERSION,
  buildExtractionPrompt,
  buildExtractionSystem,
  type ContextualizeDocContext,
  type PromptPassage,
} from "../prompts/contextualize-extract";

/**
 * Stage 5 agent (docs/03), one extraction call for a batch of passages.
 * Round rubric (hard budget, enforced here): 1 local round + up to 2
 * retry/escalate rounds (maxExtractionRoundsPerBatch). Escalation triggers:
 * assessed low confidence, schema-invalid output (the round throws), and
 * pre-escalation for dialogue-heavy batches (quote density, docs/03).
 * Escalated rounds re-run the same prompt through the cloud chain and
 * account usage against the per-source cloud-spend budget; when that budget
 * is capped the local output is salvaged and flagged (finish local-only).
 */

export interface ExtractBudget {
  canRunRound(batchKey: number): boolean;
  canSpendCloud(): boolean;
  recordRound(batchKey: number): void;
  recordCloudUsage(usageIn: number, usageOut: number): number;
}

export interface ExtractBatchInput {
  /** storage handle; used only for agent_runs logging by the providers */
  db: DbHandle;
  doc: ContextualizeDocContext;
  passages: PromptPassage[];
  /** unique per batch within the job, so round counts track batches */
  batchKey: number;
  /** docs/03 hard budget: output tokens per agent run */
  maxOutputTokens: number;
  budget: ExtractBudget;
  /** dialogue-heavy batches pre-escalate to cloud (docs/03 rubric) */
  preEscalate?: boolean;
}

export interface ExtractBatchOutcome {
  /** last schema-valid output; usable subset lives in `assessment` */
  output: ExtractionOutput | null;
  assessment: ExtractionAssessment;
  rounds: number;
  /** true when any round ran through the cloud chain */
  escalated: boolean;
  /** true when rounds ran out with low-confidence/invalid output remaining */
  partial: boolean;
  /** true when the cloud-spend cap stopped further escalations */
  cloudCapped: boolean;
  usage: { in: number; out: number };
  model: string;
}

export interface ExtractBatchDeps {
  /** injectable structured call; default is chatStructured (mock|live) */
  call?: (opts: {
    system: string;
    prompt: string;
    escalated: boolean;
    maxOutputTokens: number;
  }) => Promise<{ result: ChatCallResult; object: ExtractionOutput }>;
}

export async function extractPassageBatch(
  input: ExtractBatchInput,
  deps: ExtractBatchDeps = {},
): Promise<ExtractBatchOutcome> {
  const prompt = buildExtractionPrompt(input.doc, input.passages);
  const knownIds = new Set(input.passages.map((passage) => passage.id));

  let rounds = 0;
  let everEscalated = false;
  let escalated = Boolean(input.preEscalate);
  // Cloud capped before an escalation round: the local model takes it.
  if (escalated && !input.budget.canSpendCloud()) escalated = false;

  let lastOutput: ExtractionOutput | null = null;
  let lastAssessment: ExtractionAssessment = {
    ok: false,
    usable: [],
    droppedUnknown: 0,
    lowConfidence: 0,
  };
  let usage = { in: 0, out: 0 };
  let model = "none";
  let cloudCapped = false;

  while (input.budget.canRunRound(input.batchKey)) {
    rounds += 1;
    input.budget.recordRound(input.batchKey);

    let result: ChatCallResult;
    let object: ExtractionOutput;
    try {
      if (deps.call) {
        const out = await deps.call({
          system: buildExtractionSystem(escalated),
          prompt,
          escalated,
          maxOutputTokens: input.maxOutputTokens,
        });
        result = out.result;
        object = out.object;
      } else {
        const call = await chatStructured({
          db: input.db,
          taskClass: "extraction",
          promptVersion: CONTEXTUALIZE_EXTRACT_PROMPT_VERSION,
          stage: escalated ? "contextualize_extract_escalation" : "contextualize_extract",
          system: buildExtractionSystem(escalated),
          prompt,
          maxOutputTokens: input.maxOutputTokens,
          chain: escalated ? CLOUD_EXTRACTION_CHAIN : undefined,
          schema: extractionOutputSchema,
        });
        result = call;
        object = call.object;
      }
    } catch {
      // Schema-invalid output or provider failure: burn the round, then
      // escalate if rounds and cloud budget remain (docs/03 rubric).
      lastAssessment = { ok: false, usable: [], droppedUnknown: 0, lowConfidence: 0 };
      if (!input.budget.canRunRound(input.batchKey)) break;
      if (!input.budget.canSpendCloud()) {
        cloudCapped = true;
        break;
      }
      escalated = true;
      continue;
    }

    usage = {
      in: usage.in + result.usage.inputTokens,
      out: usage.out + result.usage.outputTokens,
    };
    model = result.model;
    if (escalated) {
      everEscalated = true;
      input.budget.recordCloudUsage(result.usage.inputTokens, result.usage.outputTokens);
      if (!input.budget.canSpendCloud()) cloudCapped = true;
    }

    lastOutput = object;
    lastAssessment = assessExtraction(object, knownIds);
    if (lastAssessment.ok) break;
    if (!input.budget.canRunRound(input.batchKey)) break;
    if (!input.budget.canSpendCloud()) {
      // Cloud spend cap reached: finish with the local result, flagged.
      cloudCapped = true;
      break;
    }
    escalated = true;
  }

  return {
    output: lastOutput,
    assessment: lastAssessment,
    rounds,
    escalated: everEscalated,
    partial: !lastAssessment.ok,
    cloudCapped,
    usage,
    model,
  };
}
