import { describe, expect, test } from "bun:test";
import { STAY_QUESTION } from "./phase";
import {
  acceptsPassageOffer,
  asksForPattern,
  cleanPlant,
  calmOpening,
  constrainMove,
  gateUtterance,
  intentForSpeaker,
  keepAnchor,
  paraphrasesFact,
  type DiscoverSignals,
} from "./moves";

const FACT = "Line up support before you argue a plan in public.";

function signals(overrides: Partial<DiscoverSignals> = {}): DiscoverSignals {
  return {
    arousal: "regulated",
    rupture: "none",
    hasSituation: true,
    summarized: true,
    userAskedToSee: false,
    paraphrased: false,
    declined: false,
    permission: "none",
    lastMove: null,
    lastMoveResult: "not_applicable",
    proposed: "agenda",
    adjacent: false,
    ...overrides,
  };
}

describe("constrainMove", () => {
  test("a flooded turn can only regulate or repair", () => {
    const result = constrainMove(signals({ arousal: "flooded", proposed: "offer_one_piece" }));
    expect(result.move).toBe("regulate");
    expect(result.allowQuote).toBe(false);
    expect(result.protocolState).toBe("de-escalate");
    expect(result.downgraded).toBe(true);
  });

  test("no situation yet stays on agenda and carries no quote", () => {
    const result = constrainMove(
      signals({ hasSituation: false, summarized: false, proposed: "offer_one_piece" }),
    );
    expect(result.move).toBe("agenda");
    expect(result.allowFact).toBe(false);
    expect(result.allowQuote).toBe(false);
  });

  test("a quote before permission steps down to a summary or a request", () => {
    const early = constrainMove(
      signals({ summarized: false, permission: "none", proposed: "offer_one_piece", adjacent: true }),
    );
    expect(early.move).toBe("summarize_check");
    expect(early.allowQuote).toBe(false);

    const ready = constrainMove(
      signals({ summarized: true, permission: "none", proposed: "offer_one_piece", adjacent: true }),
    );
    expect(ready.move).toBe("ask_permission");
    expect(ready.allowQuote).toBe(false);
  });

  test("a decline sticks and blocks the fact", () => {
    const result = constrainMove(
      signals({
        declined: true,
        arousal: "flooded",
        userAskedToSee: true,
        proposed: "offer_one_piece",
      }),
    );
    expect(result.move).toBe("decline_gracefully");
    expect(result.allowFact).toBe(false);
    expect(result.allowQuote).toBe(false);
  });

  test("a paraphrase stops further quotes", () => {
    const result = constrainMove(
      signals({ paraphrased: true, permission: "granted", proposed: "offer_one_piece" }),
    );
    expect(result.move).toBe("reflect_discovery");
    expect(result.allowQuote).toBe(false);
    expect(result.allowFact).toBe(true);
  });

  test("an aim at the thinking waits until their words already touch it", () => {
    const early = constrainMove(signals({ proposed: "cost_question", adjacent: false }));
    expect(early.move).toBe("reflect_simple");
    expect(early.reason).toBe("not adjacent");
    expect(early.allowFact).toBe(false);

    const later = constrainMove(signals({ proposed: "cost_question", adjacent: true }));
    expect(later.move).toBe("cost_question");
  });

  test("an explicit request to see the passage allows one quote", () => {
    const result = constrainMove(
      signals({
        hasSituation: false,
        summarized: false,
        permission: "none",
        userAskedToSee: true,
        proposed: "agenda",
      }),
    );
    expect(result.move).toBe("offer_one_piece");
    expect(result.allowQuote).toBe(true);
    expect(result.reason).toBe("asked to see");
  });
});

describe("gateUtterance", () => {
  test("a command or a second question is replaced by the code line", () => {
    const commanded = gateUtterance("You must socialize the plan first.", "agenda", FACT, false);
    expect(commanded.replaced).toBe(true);
    expect(commanded.reason).toBe("command");
    expect(commanded.text).toContain("?");
    expect(commanded.text.toLowerCase()).not.toContain("must");

    const stacked = gateUtterance("What happened? And what will you do?", "agenda", FACT, false);
    expect(stacked.reason).toBe("stacked questions");
  });

  test("the fact wording is dropped unless this move may carry it", () => {
    const leaked = gateUtterance(
      "Where does lining up support before a public argument meet your week?",
      "agenda",
      FACT,
      false,
    );
    expect(leaked.replaced).toBe(true);
    expect(leaked.reason).toBe("fact leak");
    expect(paraphrasesFact(leaked.text, FACT)).toBe(false);
  });

  test("naming the claim is replaced even when the paraphrase is loose", () => {
    const fact =
      "Women living in an abundance of attention no longer value relationships through love, team formation, reproduction, or survival; these goals changed roughly within the last ten years since Instagram.";
    const leaked = gateUtterance(
      "You're in so much pressure from work and life. There's a mentor claim here about attention being abundant and what relationships mean to you — do you want to sit with that, or stay with the work and life pressure first?",
      "reflect_simple",
      fact,
      false,
    );
    expect(leaked.replaced).toBe(true);
    expect(leaked.reason).toBe("fact leak");
    expect(leaked.text.toLowerCase()).not.toContain("attention");
    expect(leaked.text.toLowerCase()).not.toContain("mentor claim");
  });
});

describe("calmOpening", () => {
  test("a hot label before they have spoken does not become regulate", () => {
    const calmed = calmOpening(
      signals({ arousal: "flooded", rupture: "confrontation", proposed: "regulate" }),
    );
    const result = constrainMove(calmed);
    expect(result.move).toBe("agenda");
  });
});

describe("gateUtterance opening", () => {
  test("the first line cannot say the turn already landed hot", () => {
    const gated = gateUtterance(
      "That clearly landed hot. What do you want from this conversation right now?",
      "agenda",
      FACT,
      false,
      "How's your day going?",
      true,
    );
    expect(gated.replaced).toBe(true);
    expect(gated.reason).toBe("assumes context");
    expect(gated.text).toBe("How's your day going?");
  });
});

describe("cleanPlant", () => {
  test("a meta question and a fact word are dropped, a life question is kept", () => {
    const fact =
      "Women living in an abundance of attention no longer value relationships through love, team formation, reproduction, or survival.";
    expect(cleanPlant("Where does this meet something you're in the middle of?", fact, false)).toBeNull();
    expect(cleanPlant("When did attention start to feel like enough?", fact, false)).toBeNull();
    const kept = "When did a bond start to feel easier to walk away from?";
    expect(cleanPlant(kept, fact, false)).toBe(kept);
  });

  test("a question that leaves their last turn is dropped", () => {
    const last = "I am in the middle of a launch review and I keep defending the plan.";
    expect(cleanPlant("What pattern do you see in all of this?", FACT, false, last)).toBeNull();
    expect(asksForPattern("What pattern do you see in the review?")).toBe(true);
    const kept = "When did the review start to take the whole week?";
    expect(cleanPlant(kept, FACT, false, last)).toBe(kept);
    expect(keepAnchor("launch review", last)).toBe("launch review");
    expect(keepAnchor("the marriage", last)).toBeNull();
  });
});

describe("acceptsPassageOffer", () => {
  test("yeah sure releases a passage only after a real offer", () => {
    const offer = "There is a passage behind this thinking. Do you want it?";
    const pivot =
      "That sounds like a lot to carry right now. Would it feel okay to set the work stuff aside for a minute and talk about something else?";
    expect(acceptsPassageOffer("Yeah sure bro", pivot, "ask_permission")).toBe(false);
    expect(acceptsPassageOffer("Yeah sure bro", offer, "ask_permission")).toBe(true);
    expect(acceptsPassageOffer("Yes", offer, "agenda")).toBe(false);
  });
});

describe("gateUtterance stays with them", () => {
  test("a line that drops their words is replaced with the stay question", () => {
    const gated = gateUtterance(
      "What do you make of the bigger picture here?",
      "reflect_simple",
      FACT,
      false,
      "When did the review start to take the whole week?",
      false,
      { phase: "map", stay: STAY_QUESTION, anchor: "launch review" },
    );
    expect(gated.replaced).toBe(true);
    expect(gated.reason).toBe("left their words");
    expect(gated.text).toBe(STAY_QUESTION);
  });

  test("leaving their topic is replaced with the stay question", () => {
    const gated = gateUtterance(
      "That sounds like a lot to carry right now. Would it feel okay to set the work stuff aside for a minute and talk about something else?",
      "ask_permission",
      FACT,
      false,
      "What has the week been like?",
      false,
      { phase: "map", userTexts: ["Yeah I mean a lot of work"], stay: STAY_QUESTION },
    );
    expect(gated.replaced).toBe(true);
    expect(gated.reason).toBe("changes subject");
    expect(gated.text).toBe(STAY_QUESTION);
    expect(gated.text.toLowerCase()).not.toContain("something else");
  });

  test("attributing the source to them is replaced", () => {
    const fact =
      "Women living in an abundance of attention no longer value relationships through love, team formation, reproduction, or survival.";
    const gated = gateUtterance(
      `You said: '${fact}' What fits with that and what does not?`,
      "offer_one_piece",
      fact,
      true,
      null,
      false,
      { phase: "map", userTexts: ["Yeah sure bro"], stay: STAY_QUESTION },
    );
    expect(gated.replaced).toBe(true);
    expect(gated.reason).toBe("false attribution");
    expect(gated.text).toBe(STAY_QUESTION);
    expect(gated.text).not.toContain("You said");
    expect(gated.text.toLowerCase()).not.toContain("attention");
  });

  test("a source quote that itself asks a question is still not theirs", () => {
    const fact = "چرا؟ چون قبلاً خفن‌ترین دختر پنجاه گزینه داشت و الان دو هزار پیشنهاد هست.";
    const gated = gateUtterance(
      `You said: '${fact}' What fits with that and what does not?`,
      "offer_one_piece",
      fact,
      true,
      null,
      false,
      { phase: "map", userTexts: ["Yeah sure bro"], stay: STAY_QUESTION },
    );
    expect(gated.reason).toBe("false attribution");
    expect(gated.text).toBe(STAY_QUESTION);
    expect(gated.text).not.toContain("You said");
  });
});

describe("cleanPlant persian", () => {
  test("a persian question mark counts as one question", () => {
    const kept = "کدام بخش از این هفته سنگین‌تر است؟";
    expect(cleanPlant(kept, FACT, false)).toBe(kept);
  });
});

describe("gateUtterance meta", () => {
  test("pointing at the card is replaced by the planted question", () => {
    const plant = "When did a bond start to feel easier to walk away from?";
    const gated = gateUtterance(
      "Where does this meet something you're in the middle of?",
      "agenda",
      FACT,
      false,
      plant,
    );
    expect(gated.replaced).toBe(true);
    expect(gated.reason).toBe("meta question");
    expect(gated.text).toBe(plant);
  });
});

describe("intentForSpeaker", () => {
  test("a fact-bearing intent is not what the speaker receives", () => {
    const fact =
      "Women living in an abundance of attention no longer value relationships through love.";
    const card = intentForSpeaker(
      "reflect_simple",
      "Connect their pressure to abundant attention and what relationships mean.",
      "They sit with the claim about attention.",
      fact,
      false,
    );
    expect(card.intent.toLowerCase()).not.toContain("attention");
    expect(card.intent.toLowerCase()).not.toContain("relationships");
    expect(card.successSignal.toLowerCase()).not.toContain("attention");
  });
});

describe("paraphrasesFact", () => {
  test("their own sentence of the same claim counts", () => {
    expect(
      paraphrasesFact("I have to line up support before I argue the plan in public.", FACT),
    ).toBe(true);
    expect(paraphrasesFact("The meeting was humiliating and loud.", FACT)).toBe(false);
  });
});
