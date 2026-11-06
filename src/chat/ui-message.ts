import type { InferUIMessageChunk, UIMessage } from "ai";

/**
 * UI-message stream contract (docs/01, docs/04): AI SDK 7 UI-message stream
 * with custom data parts `stage` and `citation`. Text deltas ride as native
 * text parts. The frontend renders prose from text parts and citation chips
 * from `citation` parts (docs/10 e2e hooks).
 */

export interface StageData {
  stage: "rewriting" | "researching" | "reading_page" | "synthesizing" | "safety" | "done";
  label: string;
  /** final corpus-coverage mode; set on the `done` part (ANCHOR invariant 5) */
  mode?: "grounded" | "partial" | "outside";
}

export interface CitationData {
  passageId: string;
  mentor: string;
  quote: string;
  sourceTitle: string | null;
  kind: string;
  /** copied from the passage row (ANCHOR invariant 1) */
  locators: { page: number; lineFrom: number; lineTo: number }[];
}

export type MentorDataParts = {
  stage: StageData;
  citation: CitationData;
};

export type MentorUIMessage = UIMessage<unknown, MentorDataParts>;

export type MentorUIMessageChunk = InferUIMessageChunk<MentorUIMessage>;
