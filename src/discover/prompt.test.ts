import { describe, expect, test } from "bun:test";
import { speakPrompt } from "../prompts/discover-speak";

const FACT = "Line up support before you argue a plan in public.";
const SPAN = "Victorious warriors win first and then go to war.";

describe("speak prompt isolation", () => {
  test("an agenda card does not contain the fact", () => {
    const prompt = speakPrompt({
      move: "agenda",
      intent: "Ask where this meets their week.",
      successSignal: "They name a situation.",
      protocolState: "assess",
      transcript: "user: The meeting went badly.",
      fact: null,
      quote: null,
      plant: "When did the review start to crowd out the rest of the week?",
      anchor: "the meeting",
      phase: "join",
      theirWords: [],
      language: "en",
    });
    expect(prompt).not.toContain(FACT);
    expect(prompt).not.toContain("FACT");
    expect(prompt).toContain("only in English");
    expect(prompt).not.toContain("only in Persian");
    expect(prompt).toContain("MOVE: agenda");
    expect(prompt).toContain("PLANT");
    expect(prompt).toContain("ANCHOR");
    expect(prompt).toContain("the meeting");
    expect(prompt).toContain("When did the review start to crowd out the rest of the week?");
  });

  test("an offer card contains only the released span", () => {
    const prompt = speakPrompt({
      move: "offer_one_piece",
      intent: "Show one passage and ask what fits.",
      successSignal: "They react to the span.",
      protocolState: "assess",
      transcript: "user: Show me the passage.",
      fact: FACT,
      quote: SPAN,
      plant: null,
      anchor: null,
      phase: "map",
      theirWords: [],
      language: "en",
    });
    expect(prompt).toContain(SPAN);
    expect(prompt).toContain(FACT);
    expect(prompt).toContain("mentor's words");
    expect(prompt).not.toContain("another mentor");
  });

  test("persian speech is requested only when the language is persian", () => {
    const base = {
      move: "agenda" as const,
      intent: "Ask about their week.",
      successSignal: "They name a situation.",
      protocolState: "assess",
      transcript: "",
      fact: null,
      quote: null,
      plant: "How is the week going?",
      anchor: null,
      phase: "join",
      theirWords: [],
    };
    const persian = speakPrompt({ ...base, language: "fa" });
    const english = speakPrompt({ ...base, language: "en" });
    expect(persian).toContain("only in Persian");
    expect(english).not.toContain("only in Persian");
  });
});
