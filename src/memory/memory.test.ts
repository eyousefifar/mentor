import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { clearMockScripts, setMockScripts } from "../providers/mock";
import { defaultMockScripts } from "../agent/mock-scripting";
import { makeTestDb } from "../test-support";
import { createSession, insertMessage } from "../chat/store";
import {
  getMemoryFact,
  insertMemoryFact,
  listActiveFacts,
  listEventsForFact,
  listMemoryFacts,
  type MemoryFactRow,
} from "../db/repositories/memory-facts";
import { latestReflection } from "../db/repositories/reflections";
import { listThemes } from "../db/repositories/themes";
import { chatStructured } from "../providers";
import { REFLECT_PROMPT_VERSION, buildReflectPrompt, buildReflectSystem } from "../prompts/reflect";
import { classifyBullet, classifyBullets, extractBulletLines } from "./classify";
import { parseDecisionLines } from "./decide";
import { archiveTemporaryPastTtl, applyMemoryOps } from "./ops";
import { runMemoryPipeline } from "./pipeline";
import { buildMemoryBlock } from "./inject";
import { runReflection } from "./reflect";
import { reflectionOutputSchema } from "./types";

/**
 * docs/08 memory correctness fixtures (docs/05 semantics, Phase 5 accept):
 * expected facts extracted; UPDATE/SUPERSEDE correct (valid_until +
 * superseded_by + audit rows); contradictions resolved not duplicated;
 * >=0.90 variants merged; reflection promotes an expected theme; TTL
 * decay fires. All under MOCK_PROVIDERS=1 with scripted providers.
 */

function factByContent(facts: MemoryFactRow[], needle: RegExp): MemoryFactRow {
  const found = facts.find((fact) => needle.test(fact.content));
  expect(found).toBeDefined();
  return found as MemoryFactRow;
}

describe("memory bullet parsing (docs/07 output contract)", () => {
  const now = new Date("2026-11-07T00:00:00.000Z");

  test("classifies typed candidate facts from bullets", () => {
    const candidates = classifyBullets(
      [
        "- User's manager is Amir.",
        "- User might prefer written feedback (conf 0.45).",
        "- (2024-11->) conflict style: avoids confronting manager (conf 0.8)",
        "- Never give me advice about health or medicine.",
        "- User wants a promotion this year.",
        "- No durable facts to retain.",
        "prose line that is not a bullet",
      ],
      now,
    );
    expect(candidates).toHaveLength(5);
    expect(candidates[0]).toMatchObject({ type: "relationship", subject: "manager" });
    expect(candidates[1]).toMatchObject({ type: "preference", confidence: 0.45 });
    expect(candidates[2]).toMatchObject({ type: "coping_pattern", predicate: "conflict style" });
    expect(candidates[2]?.validFrom).toBe("2024-11-01T00:00:00.000Z");
    expect(candidates[3]).toMatchObject({ type: "boundary", subject: "user" });
    expect(candidates[4]).toMatchObject({ type: "goal" });
  });

  test("temporary markers produce TTL candidates", () => {
    const candidate = classifyBullet(
      "- User is traveling until 2026-12-01 (until 2026-12-01).",
      now,
    );
    expect(candidate?.decayClass).toBe("temporary");
    expect(candidate?.validUntil).toBe("2026-12-01T00:00:00.000Z");
  });

  test("bullet extraction ignores prose and the no-facts marker", () => {
    const lines = extractBulletLines(
      "- User prefers direct feedback.\nprose\n- No durable facts to retain.",
    );
    expect(lines).toEqual(["- User prefers direct feedback."]);
  });

  test("decide lines parse strictly", () => {
    const decisions = parseDecisionLines(
      "Fact 1: ADD - new durable fact\nFact 2: SUPERSEDE f_abc - replaced by newer info\nFact 3: SKIP - duplicate\nprose",
    );
    expect(decisions).toEqual([
      { candidateIndex: 1, action: "ADD", targetId: null, reason: "new durable fact" },
      {
        candidateIndex: 2,
        action: "SUPERSEDE",
        targetId: "f_abc",
        reason: "replaced by newer info",
      },
      { candidateIndex: 3, action: "SKIP", targetId: null, reason: "duplicate" },
    ]);
  });

  test("decide lines keep hyphenated nanoid targets intact", () => {
    // nanoid's alphabet includes "-": ids like f_PUZAvXrd-WDw are legal and
    // a truncated target would coerce the SUPERSEDE into a silent ADD
    const decisions = parseDecisionLines(
      "Fact 1: SUPERSEDE f_PUZAvXrd-WDw - updated information\nFact 2: SKIP - duplicate",
    );
    expect(decisions).toEqual([
      {
        candidateIndex: 1,
        action: "SUPERSEDE",
        targetId: "f_PUZAvXrd-WDw",
        reason: "updated information",
      },
      { candidateIndex: 2, action: "SKIP", targetId: null, reason: "duplicate" },
    ]);
  });
});

describe("memory pipeline (extract -> decide -> ops)", () => {
  const db = makeTestDb("mentor-memory");

  beforeAll(() => {
    setMockScripts(defaultMockScripts());
  });

  afterAll(() => {
    clearMockScripts();
    db.close();
  });

  test("round 1+2: extraction, then SUPERSEDE with valid_until + audit rows", async () => {
    const sessionId = createSession(db.handle, { mode: "advice" }).id;

    const userMessageId = insertMessage(db.handle, {
      sessionId,
      role: "user",
      content: "My manager is Amir and I avoid confronting him.",
    });
    insertMessage(db.handle, {
      sessionId,
      role: "assistant",
      content: "Grounded guidance would go here.",
    });
    const round1 = await runMemoryPipeline(db.handle, {
      sessionId,
      sourceMessageId: userMessageId,
    });

    expect(round1.ran).toBe(true);
    expect(round1.candidates.length).toBeGreaterThanOrEqual(2);
    const facts = listActiveFacts(db.handle);
    const oldFact = factByContent(facts, /manager is Amir/i);
    expect(oldFact.type).toBe("relationship");
    expect(oldFact.subject).toBe("manager");
    expect(oldFact.status).toBe("active");
    expect(factByContent(facts, /avoids confronting/i).type).toBe("coping_pattern");

    const addEvents = listEventsForFact(db.handle, oldFact.id).filter(
      (event) => event.op === "ADD",
    );
    expect(addEvents).toHaveLength(1);
    const addPayload = JSON.parse(addEvents[0].payloadJson ?? "{}") as { sourceMessageId?: string };
    expect(addPayload.sourceMessageId).toBe(userMessageId);
    expect(round1.usageIn).toBeGreaterThan(0);

    // round 2: the manager fact is permanently replaced
    insertMessage(db.handle, {
      sessionId,
      role: "user",
      content: "My manager is now Parisa.",
    });
    insertMessage(db.handle, {
      sessionId,
      role: "assistant",
      content: "Noted.",
    });
    const round2 = await runMemoryPipeline(db.handle, { sessionId });
    expect(round2.ran).toBe(true);

    const superseded = getMemoryFact(db.handle, oldFact.id) as MemoryFactRow;
    expect(superseded.status).toBe("superseded");
    expect(superseded.validUntil).not.toBeNull();
    expect(superseded.supersededBy).toMatch(/^f_/);

    const newFact = getMemoryFact(db.handle, superseded.supersededBy as string) as MemoryFactRow;
    expect(newFact.status).toBe("active");
    expect(newFact.content).toMatch(/Parisa/i);

    const supersedeEvent = listEventsForFact(db.handle, oldFact.id).find(
      (event) => event.op === "SUPERSEDE",
    );
    expect(supersedeEvent).toBeDefined();
    const supersedePayload = JSON.parse(supersedeEvent?.payloadJson ?? "{}") as {
      supersededBy?: string;
    };
    expect(supersedePayload.supersededBy).toBe(newFact.id);

    const newAddEvent = listEventsForFact(db.handle, newFact.id).find(
      (event) => event.op === "ADD",
    );
    const newAddPayload = JSON.parse(newAddEvent?.payloadJson ?? "{}") as { supersedes?: string };
    expect(newAddPayload.supersedes).toBe(oldFact.id);
  });

  test("UPDATE on the same subject+type updates content without duplicating", async () => {
    // hermetic session: one pre-existing manager fact, one extract bullet
    const existing = insertMemoryFact(db.handle, {
      type: "relationship",
      subject: "manager",
      predicate: "manager is",
      content: "User's manager is Parisa, based in the Berlin office.",
      confidence: 0.8,
    });
    const sessionId = createSession(db.handle).id;
    insertMessage(db.handle, {
      sessionId,
      role: "user",
      content: "My manager is now Parisa, and she is based in Berlin.",
    });
    insertMessage(db.handle, { sessionId, role: "assistant", content: "Noted." });

    const extractBerlin = {
      match: (req: { prompt: string }) => req.prompt.includes("CONVERSATION TAIL:"),
      text: (req: { prompt: string }) => {
        const lastUser = [...req.prompt.matchAll(/^USER: (.+)$/gm)].at(-1)?.[1] ?? "";
        const managerPart = lastUser.replace(/^my manager is (?:now\s+)?/i, "");
        return `- User's manager is ${managerPart}`;
      },
    };
    const updateSameSubjectDecide = {
      match: (req: { prompt: string }) => req.prompt.includes("EXISTING SIMILAR"),
      text: (req: { prompt: string }) => {
        const candidates = [...req.prompt.matchAll(/^(\d+)\. subject=([^|]+) /gm)].map((match) => ({
          index: Number(match[1]),
          subject: match[2].trim(),
        }));
        const existingLines = [...req.prompt.matchAll(/^(f_[A-Za-z0-9_-]+) \| .*$/gm)].map(
          (match) => match[1],
        );
        const targetId = existingLines[0] ?? "";
        return candidates
          .map(
            (candidate) =>
              `Fact ${candidate.index}: UPDATE ${targetId} - same subject, scope, entity, and property (${candidate.subject} fact)`,
          )
          .join("\n");
      },
    };
    setMockScripts([extractBerlin, updateSameSubjectDecide]);
    try {
      const result = await runMemoryPipeline(db.handle, { sessionId });
      expect(result.applied.some((op) => op.op === "UPDATE" && op.factId === existing.id)).toBe(
        true,
      );

      // no duplicate row was created; the hermetic fact carries the update
      const berlinFacts = listActiveFacts(db.handle).filter(
        (fact) =>
          fact.subject === "manager" &&
          fact.type === "relationship" &&
          fact.content.includes("Berlin"),
      );
      expect(berlinFacts).toHaveLength(1);
      expect(berlinFacts[0].id).toBe(existing.id);
      expect(berlinFacts[0].content).toContain("she is based in Berlin");

      const updateEvent = listEventsForFact(db.handle, existing.id).find(
        (event) => event.op === "UPDATE" && (event.reason ?? "").includes("same subject"),
      );
      expect(updateEvent).toBeDefined();
    } finally {
      setMockScripts(defaultMockScripts());
    }
  });

  test("low-confidence candidates land flagged for user review", async () => {
    const sessionId = createSession(db.handle).id;
    insertMessage(db.handle, {
      sessionId,
      role: "user",
      content: "Maybe I might prefer written feedback.",
    });
    insertMessage(db.handle, { sessionId, role: "assistant", content: "Noted." });
    await runMemoryPipeline(db.handle, { sessionId });

    const flagged = listMemoryFacts(db.handle, { statuses: ["flagged"] });
    const preference = factByContent(flagged, /written feedback/i);
    expect(preference.confidence).toBeLessThan(0.6);
    expect(preference.type).toBe("preference");
  });

  test("same-batch >=0.90 variants merge into one fact", async () => {
    const sessionId = createSession(db.handle).id;
    insertMessage(db.handle, { sessionId, role: "user", content: "I prefer direct feedback." });
    insertMessage(db.handle, { sessionId, role: "assistant", content: "Noted." });
    insertMessage(db.handle, { sessionId, role: "user", content: "I prefer direct feedback!" });
    insertMessage(db.handle, { sessionId, role: "assistant", content: "Noted." });
    const result = await runMemoryPipeline(db.handle, { sessionId });

    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].mergedFrom).toHaveLength(1);
    const preferenceFacts = listActiveFacts(db.handle).filter(
      (fact) => fact.type === "preference" && /direct feedback/i.test(fact.content),
    );
    expect(preferenceFacts).toHaveLength(1);
    const addEvent = listEventsForFact(db.handle, preferenceFacts[0].id).find(
      (event) => event.op === "ADD",
    );
    const payload = JSON.parse(addEvent?.payloadJson ?? "{}") as { mergedFrom?: string[] };
    expect(payload.mergedFrom).toHaveLength(1);
  });

  test("empty tail is a no-op", async () => {
    const fresh = createSession(db.handle).id;
    const result = await runMemoryPipeline(db.handle, { sessionId: fresh });
    expect(result.ran).toBe(false);
    expect(result.skippedReason).toBe("empty conversation tail");
  });
});

describe("memory ops enforcement (code decides, docs/05)", () => {
  const db = makeTestDb("mentor-memory-ops");

  afterAll(() => db.close());

  test("illegal UPDATE target coerces to ADD with an audit note", () => {
    const manager = insertMemoryFact(db.handle, {
      type: "relationship",
      subject: "manager",
      predicate: "manager is",
      content: "User's manager is Amir.",
      confidence: 0.8,
    });
    const other = insertMemoryFact(db.handle, {
      type: "identity",
      subject: "user",
      predicate: "lives in",
      content: "User lives in Tehran.",
      confidence: 0.8,
    });

    const result = applyMemoryOps(db.handle, {
      decisions: [
        {
          decision: {
            candidate: {
              raw: "User's manager is Parisa.",
              type: "relationship",
              subject: "manager",
              predicate: "manager is",
              content: "User's manager is Parisa.",
              confidence: 0.8,
              validFrom: null,
              validUntil: null,
              decayClass: "none",
              mergedFrom: [],
            },
            action: "UPDATE",
            targetId: other.id, // wrong subject: must coerce
            reason: "model claimed same subject",
            coerced: null,
          },
          vector: null,
        },
      ],
      sourceMessageId: null,
      factVectors: new Map(),
    });

    expect(result.applied[0].op).toBe("ADD");
    expect(result.applied[0].coerced).toContain("coerced UPDATE->ADD");
    expect(getMemoryFact(db.handle, other.id)?.content).toContain("Tehran");
    expect(getMemoryFact(db.handle, manager.id)?.content).toContain("Amir");
    const facts = listMemoryFacts(db.handle, { statuses: ["active"] });
    expect(facts.filter((fact) => fact.content.includes("Parisa"))).toHaveLength(1);
  });

  test("ADD with >=0.90 same-subject similarity merges instead of duplicating", () => {
    const existing = insertMemoryFact(db.handle, {
      type: "preference",
      subject: "user",
      predicate: "prefers",
      content: "User prefers direct feedback.",
      confidence: 0.7,
    });
    const result = applyMemoryOps(db.handle, {
      decisions: [
        {
          decision: {
            candidate: {
              raw: "User prefers direct feedback.",
              type: "preference",
              subject: "user",
              predicate: "prefers",
              content: "User prefers direct feedback!",
              confidence: 0.9,
              validFrom: null,
              validUntil: null,
              decayClass: "none",
              mergedFrom: [],
            },
            action: "ADD",
            targetId: null,
            reason: "model said add",
            coerced: null,
          },
          vector: null,
        },
      ],
      sourceMessageId: null,
      factVectors: new Map(),
    });

    expect(result.applied[0].op).toBe("UPDATE");
    expect(result.applied[0].coerced).toContain("dedup merge");
    const facts = listMemoryFacts(db.handle, { statuses: ["active"] });
    expect(
      facts.filter((fact) => fact.id !== existing.id && /direct feedback/i.test(fact.content)),
    ).toHaveLength(0);
    const updated = getMemoryFact(db.handle, existing.id) as MemoryFactRow;
    expect(updated.confidence).toBe(0.9); // keep higher confidence
    const events = listEventsForFact(db.handle, existing.id);
    expect(events.some((event) => (event.reason ?? "").includes("dedup merge"))).toBe(true);
  });

  test("TTL sweep archives only temporary facts past their valid_until", () => {
    const now = new Date("2026-11-07T00:00:00.000Z");
    insertMemoryFact(db.handle, {
      type: "event",
      subject: "user",
      predicate: "traveling",
      content: "User is traveling until December.",
      decayClass: "temporary",
      validUntil: "2026-11-01T00:00:00.000Z", // past
      confidence: 0.8,
    });
    insertMemoryFact(db.handle, {
      type: "event",
      subject: "user",
      predicate: "project",
      content: "User runs a short project through January.",
      decayClass: "temporary",
      validUntil: "2027-01-15T00:00:00.000Z", // future
      confidence: 0.8,
    });
    insertMemoryFact(db.handle, {
      type: "identity",
      subject: "user",
      predicate: "role",
      content: "User works as a product engineer.",
      confidence: 0.8,
    });

    const result = archiveTemporaryPastTtl(db.handle, now);
    expect(result.archivedIds).toHaveLength(1);
    const facts = listActiveFacts(db.handle);
    expect(facts.some((fact) => fact.content.includes("traveling"))).toBe(false);
    expect(facts.some((fact) => fact.content.includes("short project"))).toBe(true);
    expect(facts.some((fact) => fact.content.includes("product engineer"))).toBe(true);
    const events = listEventsForFact(db.handle, result.archivedIds[0]);
    expect(events.some((event) => (event.reason ?? "").includes("TTL"))).toBe(true);
  });
});

describe("reflection (docs/05 digest/patterns/consolidation/decay)", () => {
  const db = makeTestDb("mentor-memory-reflect");

  afterAll(() => {
    clearMockScripts();
    db.close();
  });

  test("promotes an expected theme and stores digest + insights", async () => {
    const factA = insertMemoryFact(db.handle, {
      type: "relationship",
      subject: "manager",
      predicate: "manager is",
      content: "User's manager is Amir.",
      confidence: 0.8,
    });
    const factB = insertMemoryFact(db.handle, {
      type: "relationship",
      subject: "manager",
      predicate: "manager is",
      content: "User's manager is Parisa.",
      confidence: 0.8,
    });

    setMockScripts([
      {
        match: (req: { prompt: string }) => req.prompt.includes("NEW FACTS"),
        object: {
          digest: ["Manager changed from Amir to Parisa."],
          patterns: [
            {
              name: "Manager churn",
              description: "Manager changes repeat; user is sensitive to reporting-line shifts.",
              memberFactIds: [factA.id, factB.id],
            },
          ],
          consolidation: {
            merges: [],
            contradictions: [],
            promote: [
              {
                name: "Manager churn",
                bullet:
                  "You tend to revisit reporting-line changes - name the current ground first.",
                memberFactIds: [factA.id, factB.id],
              },
            ],
          },
          decay: { archiveFactIds: [] },
        },
      },
    ]);

    const result = await runReflection(db.handle);
    expect(result.themes).toHaveLength(1);
    expect(result.themes[0].name).toBe("Manager churn");
    expect(result.promoted[0]).toContain("reporting-line");
    expect(result.digest[0]).toContain("Parisa");

    const themes = listThemes(db.handle);
    expect(themes.find((theme) => theme.name === "Manager churn")?.status).toBe("active");
    const reflection = latestReflection(db.handle);
    expect(reflection).not.toBeNull();
    const insights = JSON.parse(reflection?.insights ?? "{}") as { promoted: { bullet: string }[] };
    expect(insights.promoted[0].bullet).toContain("reporting-line");

    // the next injection block carries the theme line (docs/05 step 5)
    const block = await buildMemoryBlock(db.handle, { query: "my manager changed again" });
    expect(block.themeLine).toContain("Theme (last reflection)");
    expect(block.block).toContain("Theme (last reflection)");
  });

  test("model decay ids outside the deterministic TTL rule are ignored", async () => {
    const durable = insertMemoryFact(db.handle, {
      type: "identity",
      subject: "user",
      predicate: "role",
      content: "User works as a product engineer.",
      confidence: 0.9,
    });
    setMockScripts([
      {
        match: (req: { prompt: string }) => req.prompt.includes("NEW FACTS"),
        object: reflectionOutputSchema.parse({
          digest: ["Quiet week."],
          patterns: [],
          consolidation: { merges: [], contradictions: [], promote: [] },
          decay: { archiveFactIds: [durable.id] }, // model must not archive durable facts
        }),
      },
    ]);
    const result = await runReflection(db.handle);
    expect(result.archivedIds).toHaveLength(0);
    expect(result.ignoredDecayIds).toContain(durable.id);
    expect(getMemoryFact(db.handle, durable.id)?.status).toBe("active");
  });

  test("digest step is fed recent session activity (docs/05 step 1)", async () => {
    const session = createSession(db.handle);
    insertMessage(db.handle, {
      sessionId: session.id,
      role: "user",
      content: "My manager Parisa rejected my plan again today.",
    });
    insertMessage(db.handle, {
      sessionId: session.id,
      role: "assistant",
      content: "Let us slow this down together.",
    });
    insertMessage(db.handle, {
      sessionId: session.id,
      role: "user",
      content: "I keep overthinking the deadline pressure.",
    });
    // The digest window starts at the previous reflection's created_at;
    // backdate it so the seeded messages are strictly inside the window
    // regardless of millisecond collisions between test runs.
    db.handle.sqlite.query("UPDATE reflections SET created_at = '2026-01-01T00:00:00.000Z'").run();

    let reflectPrompt = "";
    setMockScripts([
      {
        match: (req: { prompt: string }) => req.prompt.includes("NEW FACTS"),
        object: (req: { prompt: string }) => {
          reflectPrompt = req.prompt;
          return reflectionOutputSchema.parse({
            digest: ["Deadline pressure with Parisa repeated all week."],
            patterns: [],
            consolidation: { merges: [], contradictions: [], promote: [] },
            decay: { archiveFactIds: [] },
          });
        },
      },
    ]);

    const result = await runReflection(db.handle);
    expect(result.digest[0]).toContain("Deadline pressure");

    // the prompt carried the actual recent session, not "(none yet)"
    expect(reflectPrompt).toContain("RECENT DIGESTS:");
    expect(reflectPrompt).not.toContain("(none yet)");
    expect(reflectPrompt).toContain(`session ${session.id}`);
    expect(reflectPrompt).toContain("overthinking the deadline pressure");
    const reflection = latestReflection(db.handle);
    expect(reflection?.digest ?? "").toContain("Deadline pressure");
  });

  test("contradictions resolve not duplicate; code keeps the higher confidence (docs/08 fixture)", async () => {
    const higher = insertMemoryFact(db.handle, {
      type: "preference",
      subject: "user",
      predicate: "prefers",
      content: "User prefers direct feedback.",
      confidence: 0.8,
    });
    const lower = insertMemoryFact(db.handle, {
      type: "preference",
      subject: "user",
      predicate: "prefers",
      content: "User prefers soft indirect feedback.",
      confidence: 0.55,
    });

    setMockScripts([
      {
        match: (req: { prompt: string }) => req.prompt.includes("NEW FACTS"),
        // The model names the LOWER-confidence fact as keepId; deterministic
        // code must still keep the higher-confidence side (docs/05).
        object: reflectionOutputSchema.parse({
          digest: ["Feedback-style conflict detected."],
          patterns: [],
          consolidation: {
            merges: [],
            contradictions: [
              {
                keepId: lower.id,
                dropId: higher.id,
                resolution: "User later confirmed direct feedback works best; older note is stale",
              },
            ],
            promote: [],
          },
          decay: { archiveFactIds: [] },
        }),
      },
    ]);

    const result = await runReflection(db.handle);
    expect(result.digest[0]).toContain("Feedback-style conflict");

    // resolved, not duplicated: exactly one active preference fact remains,
    // and it is the higher-confidence one despite the model's keepId
    const activePrefs = listActiveFacts(db.handle).filter((fact) => fact.type === "preference");
    expect(activePrefs).toHaveLength(1);
    expect(activePrefs[0].id).toBe(higher.id);
    expect(activePrefs[0].confidence).toBe(0.8);

    const dropped = getMemoryFact(db.handle, lower.id);
    expect(dropped?.status).toBe("expired");

    // audit rows: DELETE on the dropped fact with the resolution reason and
    // mergedInto provenance; UPDATE on the kept fact recording the absorb
    const dropEvents = listEventsForFact(db.handle, lower.id);
    const deleteEvent = dropEvents.find((event) => event.op === "DELETE");
    expect(deleteEvent?.reason).toContain("confirmed direct feedback");
    const deletePayload = JSON.parse(deleteEvent?.payloadJson ?? "{}") as {
      mergedInto?: string;
    };
    expect(deletePayload.mergedInto).toBe(higher.id);
    const keepEvents = listEventsForFact(db.handle, higher.id);
    const updateEvent = keepEvents.find((event) => event.op === "UPDATE");
    const updatePayload = JSON.parse(updateEvent?.payloadJson ?? "{}") as { absorbed?: string };
    expect(updatePayload.absorbed).toBe(lower.id);

    // the reflection row records the contradiction merge
    const recorded = latestReflection(db.handle);
    const insights = JSON.parse(recorded?.insights ?? "{}") as { mergedIds: string[] };
    expect(insights.mergedIds).toContain(lower.id);
  });
});

describe("reflection prompt contract", () => {
  test("prompt renders the fact/theme blocks the scripts parse", () => {
    const prompt = buildReflectPrompt({
      periodStart: "2026-11-01T00:00:00.000Z",
      periodEnd: "2026-11-07T00:00:00.000Z",
      digests: ["Previous week digest."],
      newFacts: [
        {
          id: "f_abc",
          type: "relationship",
          subject: "manager",
          predicate: "",
          content: "User's manager is Parisa.",
          confidence: 0.8,
          status: "active",
        },
      ],
      themes: [],
    });
    expect(prompt).toContain("NEW FACTS:");
    expect(prompt).toContain(
      "f_abc | relationship | manager |  | User's manager is Parisa. | conf 0.80 | active",
    );
    void REFLECT_PROMPT_VERSION;
    void buildReflectSystem;
    void chatStructured;
  });
});
