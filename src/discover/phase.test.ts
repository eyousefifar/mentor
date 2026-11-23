import { describe, expect, test } from "bun:test";
import {
  DAY_QUESTION,
  STAY_QUESTION,
  episodeFollowUps,
  filledCount,
  languageFromModel,
  memoryHook,
  questionForTurn,
  sanitizeIngredients,
  settlePhase,
  spokenLine,
} from "./phase";
import { cleanPlant } from "./moves";

const FACT =
  "Women living in an abundance of attention no longer value relationships through love, team formation, reproduction, or survival.";

const ready = { hasSituation: true, followUps: 1 };

describe("settlePhase", () => {
  test("an opening stays on join, and assemble waits for two ingredients", () => {
    expect(
      settlePhase({ proposed: "map", userTurns: 0, filled: 0, paraphrased: false, hasSituation: false, followUps: 0 })
        .phase,
    ).toBe("join");
    expect(
      settlePhase({ proposed: "assemble", userTurns: 2, filled: 1, paraphrased: false, ...ready }).phase,
    ).toBe("map");
    expect(
      settlePhase({ proposed: "assemble", userTurns: 2, filled: 2, paraphrased: false, ...ready }).phase,
    ).toBe("assemble");
    expect(
      settlePhase({ proposed: "map", userTurns: 1, filled: 0, paraphrased: true, hasSituation: true, followUps: 0 })
        .phase,
    ).toBe("landed");
  });

  test("one answer does not leave join, and a follow-up may", () => {
    const episode = "I am in the middle of a launch review and I keep defending the plan.";
    expect(episodeFollowUps([episode])).toBe(0);
    expect(episodeFollowUps([episode, "The review ate the whole afternoon."])).toBe(1);
    expect(episodeFollowUps([episode, "Show me the passage."])).toBe(0);
    expect(
      settlePhase({
        proposed: "map",
        userTurns: 1,
        filled: 0,
        paraphrased: false,
        hasSituation: true,
        followUps: 0,
      }).phase,
    ).toBe("join");
    expect(
      settlePhase({
        proposed: "map",
        userTurns: 1,
        filled: 0,
        paraphrased: false,
        hasSituation: false,
        followUps: 0,
      }).phase,
    ).toBe("join");
    expect(
      settlePhase({ proposed: "join", userTurns: 2, filled: 0, paraphrased: false, ...ready }).phase,
    ).toBe("join");
    expect(
      settlePhase({ proposed: "map", userTurns: 2, filled: 0, paraphrased: false, ...ready }).phase,
    ).toBe("map");
  });
});

describe("questionForTurn", () => {
  test("an opening does not paste a memory sentence", () => {
    const memory =
      "- (2026-01->) work: are you under significant pressure from work right now? (conf 0.90)";
    expect(memoryHook(memory, FACT)?.toLowerCase()).toContain("pressure");
    const question = questionForTurn({ phase: "join", plant: null, language: "en" });
    expect(question).toBe(DAY_QUESTION);
    expect(question.toLowerCase()).not.toContain("pressure");
  });

  test("a clean plant is asked, and a missing plant is the day question", () => {
    const plant = "When did the review start to crowd out the rest of the week?";
    expect(questionForTurn({ phase: "join", plant, language: "en" })).toBe(plant);
    expect(questionForTurn({ phase: "join", plant: null, language: "en" })).toBe(DAY_QUESTION);
    expect(questionForTurn({ phase: "join", plant: null, language: "en", continued: true })).toBe(STAY_QUESTION);
  });

  test("a map question that names the fact is dropped", () => {
    const question = questionForTurn({
      phase: "map",
      plant: cleanPlant("How did Instagram change what relationships are for?", FACT, false),
      language: "en",
    });
    expect(question).toBe(STAY_QUESTION);
    expect(question.toLowerCase()).not.toContain("instagram");
    expect(question.toLowerCase()).not.toContain("relationships");
  });

  test("the persian code lines are the ones a persian session can hear", () => {
    expect(languageFromModel(null)).toBe("en");
    expect(languageFromModel("{")).toBe("en");
    expect(languageFromModel(JSON.stringify({ language: "fa" }))).toBe("fa");
    expect(questionForTurn({ phase: "join", plant: null, language: "fa" })).toBe(spokenLine("fa", "day"));
    expect(spokenLine("fa", "day")).toBe("امروز روزت چطور می‌گذرد؟");
    expect(spokenLine("fa", "stay")).toBe("کدام بخشش بیشتر جا گرفته؟");
  });
});

describe("sanitizeIngredients", () => {
  test("a span counts only when they said it", () => {
    const ingredients = sanitizeIngredients(
      [
        { label: "pressure", state: "filled", span: "launch review" },
        { label: "mock", state: "filled", span: "mock" },
      ],
      ["I am in the middle of a launch review and I keep defending the plan."],
    );
    expect(filledCount(ingredients)).toBe(1);
    expect(ingredients[0]?.state).toBe("filled");
    expect(ingredients[1]?.state).toBe("open");
  });
});
