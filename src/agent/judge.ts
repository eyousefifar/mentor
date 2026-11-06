import type { DbHandle } from "../db/client";
import { chatStructured, type ProviderMode } from "../providers";
import { buildJudgePrompt, buildJudgeSystem, JUDGE_PROMPT_VERSION } from "../prompts/judge";
import {
  formatCandidateBlock,
  snippetOf,
  type ResearchBlockCandidate,
} from "../prompts/synthesize";
import { judgeOutputSchema, type JudgeOutput } from "./schemas";
import type { ResearchCandidate } from "../search";

export { judgeOutputSchema, type JudgeOutput };

export function toBlockCandidates(candidates: ResearchCandidate[]): ResearchBlockCandidate[] {
  return candidates.map((candidate) => ({
    passageId: candidate.passageId,
    sourceId: candidate.sourceId,
    mentorName: candidate.mentorName,
    kind: candidate.kind,
    pageFrom: candidate.pageFrom,
    lineFrom: candidate.lineFrom,
    pageTo: candidate.pageTo,
    lineTo: candidate.lineTo,
    channels: candidate.channels,
    snippet: snippetOf(candidate.text),
    knuIds: candidate.knuIds.slice(0, 2),
    facts: candidate.facts.slice(0, 2),
  }));
}

export interface JudgeCallResult extends JudgeOutput {
  usageIn: number;
  usageOut: number;
  runId: string | null;
}

export async function judgeSufficiency(
  handle: DbHandle,
  opts: {
    facets: { conflict_type: string | null; emotional_state: string | null; stakeholders: string | null; user_goal: string | null };
    candidates: ResearchCandidate[];
    messageId?: string | null;
    providers?: ProviderMode;
  },
): Promise<JudgeCallResult> {
  const block = formatCandidateBlock(toBlockCandidates(opts.candidates));
  const result = await chatStructured<JudgeOutput>({
    db: handle,
    taskClass: "retrieval_decisions",
    promptVersion: JUDGE_PROMPT_VERSION,
    system: buildJudgeSystem(),
    prompt: buildJudgePrompt(opts.facets, block),
    messageId: opts.messageId ?? null,
    stage: "judge",
    temperature: 0.1,
    providers: opts.providers,
    schema: judgeOutputSchema,
  });
  return {
    ...result.object,
    usageIn: result.usage.inputTokens,
    usageOut: result.usage.outputTokens,
    runId: result.runId,
  };
}
