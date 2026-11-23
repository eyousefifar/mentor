import type { InferUIMessageChunk, UIMessage } from "ai";

/**
 * UI-message stream contract (docs/01, docs/04): AI SDK 7 UI-message stream
 * with custom data parts `stage`, `citation`, and `discover`. Text deltas ride as native
 * text parts. The frontend renders prose from text parts and citation chips
 * from `citation` parts (docs/10 e2e hooks).
 */

export interface StageData {
  stage:
    | "rewriting"
    | "researching"
    | "reading_page"
    | "synthesizing"
    | "listening"
    | "thinking"
    | "safety"
    | "done";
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

/** Inspect card for one Discover turn. Not read aloud. No raw prompt. */
export interface DiscoverTraceData {
  arousal: string;
  rupture: string;
  summarized: boolean;
  proposed: string;
  /** Planner intent, even when it mentioned the claim. */
  intent: string;
  proposedPhase: string;
  phase: string;
  alliance: string;
  known: string[];
  /** Private ingredient still open. Not the aim of the question. */
  ingredient: string | null;
  /** Verbatim span of their last turn that this line had to keep. */
  anchor: string | null;
  /** Planner question before code checked it. */
  proposedPlant: string;
  /** Question code kept for the speaker. Null when it named the claim or pointed at the card. */
  plant: string | null;
  spokenMove: string;
  downgraded: boolean;
  reason: string | null;
  quoteAllowed: boolean;
  /** Conversationist line before the gate. */
  tried: string;
  replaced: boolean;
  gate: string | null;
  /** When the line was replaced: the planner question, or the code line. */
  usedPlant: boolean;
}

export type MentorDataParts = {
  stage: StageData;
  citation: CitationData;
  discover: DiscoverTraceData;
};

export type MentorUIMessage = UIMessage<unknown, MentorDataParts>;

export type MentorUIMessageChunk = InferUIMessageChunk<MentorUIMessage>;
