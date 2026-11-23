import type { DbHandle } from "../db/client";
import { chatStructured } from "../providers/chat";
import type { ChatCallResult } from "../providers/types";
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
 * Stage 5 agent, one extraction call for a batch of passages.
 * A single structured round. Usable propositions are kept even when
 * confidence is low (the caller marks the batch partial). A schema or
 * provider failure contributes nothing and is partial. There is no second
 * hop: the demo chat model is already the only provider, and a retry would
 * send the same prompt to the same model.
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
  const empty: ExtractionAssessment = {
    ok: false,
    usable: [],
    droppedUnknown: 0,
    lowConfidence: 0,
  };

  if (!input.budget.canRunRound(input.batchKey)) {
    return {
      output: null,
      assessment: empty,
      rounds: 0,
      escalated: false,
      partial: true,
      cloudCapped: false,
      usage: { in: 0, out: 0 },
      model: "none",
    };
  }

  input.budget.recordRound(input.batchKey);

  let result: ChatCallResult;
  let object: ExtractionOutput;
  try {
    if (deps.call) {
      const out = await deps.call({
        system: buildExtractionSystem(false),
        prompt,
        escalated: false,
        maxOutputTokens: input.maxOutputTokens,
      });
      result = out.result;
      object = out.object;
    } else {
      const call = await chatStructured({
        db: input.db,
        taskClass: "extraction",
        promptVersion: CONTEXTUALIZE_EXTRACT_PROMPT_VERSION,
        stage: "contextualize_extract",
        system: buildExtractionSystem(false),
        prompt,
        maxOutputTokens: input.maxOutputTokens,
        schema: extractionOutputSchema,
      });
      result = call;
      object = call.object;
    }
  } catch {
    return {
      output: null,
      assessment: empty,
      rounds: 1,
      escalated: false,
      partial: true,
      cloudCapped: false,
      usage: { in: 0, out: 0 },
      model: "none",
    };
  }

  const assessment = assessExtraction(object, knownIds);
  return {
    output: object,
    assessment,
    rounds: 1,
    escalated: false,
    partial: !assessment.ok,
    cloudCapped: false,
    usage: { in: result.usage.inputTokens, out: result.usage.outputTokens },
    model: result.model,
  };
}
