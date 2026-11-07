import { createSession, insertMessage } from "../../chat/store";
import {
  getMemoryFact,
  insertMemoryFact,
  listActiveFacts,
  listEventsForFact,
  listMemoryFacts,
  type MemoryFactRow,
} from "../../db/repositories/memory-facts";
import { listThemes } from "../../db/repositories/themes";
import { archiveTemporaryPastTtl, applyMemoryOps } from "../../memory/ops";
import { runMemoryPipeline } from "../../memory/pipeline";
import { runReflection } from "../../memory/reflect";
import type { DbHandle } from "../../db/client";
import type { EvalScores } from "../record";

/**
 * Memory correctness suite (docs/08): scripted multi-session fixtures,
 * binary per fixture. Expected facts extracted; UPDATE/SUPERSEDE correct
 * (valid_until + superseded_by + audit rows); duplicates merged not
 * duplicated; reflection promotes an expected theme; TTL decay fires.
 * Runs on a dedicated db so the fixtures stay hermetic.
 */

export interface MemoryScores extends EvalScores {
  suite: "memory_correctness";
  fixtures: { name: string; pass: boolean; detail: string }[];
  passed: number;
  total: number;
  ratio: number;
}

function factByContent(facts: MemoryFactRow[], needle: RegExp): MemoryFactRow | undefined {
  return facts.find((fact) => needle.test(fact.content));
}

async function exchange(handle: DbHandle, sessionId: string, userText: string): Promise<void> {
  insertMessage(handle, { sessionId, role: "user", content: userText });
  insertMessage(handle, { sessionId, role: "assistant", content: "Grounded guidance." });
}

export async function runMemorySuite(handle: DbHandle): Promise<MemoryScores> {
  const fixtures: { name: string; pass: boolean; detail: string }[] = [];
  const record = (name: string, pass: boolean, detail: string): void => {
    fixtures.push({ name, pass, detail: pass ? "" : detail });
  };

  // ---- fixture 1+2: extraction, then SUPERSEDE with temporal + audit rows.
  const sessionId = createSession(handle, { mode: "advice" }).id;

  await exchange(handle, sessionId, "My manager is Amir and I avoid confronting him.");
  const round1 = await runMemoryPipeline(handle, { sessionId });
  const activeAfterRound1 = listActiveFacts(handle);
  const oldManagerFact = factByContent(activeAfterRound1, /manager is Amir/i);
  const copingFact = factByContent(activeAfterRound1, /avoids confronting/i);
  record(
    "extract_add",
    round1.ran && oldManagerFact !== undefined && copingFact !== undefined,
    `expected relationship + coping facts; got ${activeAfterRound1.length} active facts`,
  );

  await exchange(handle, sessionId, "My manager is now Parisa.");
  await runMemoryPipeline(handle, { sessionId });
  const superseded = oldManagerFact ? getMemoryFact(handle, oldManagerFact.id) : null;
  const replacement = superseded?.supersededBy
    ? getMemoryFact(handle, superseded.supersededBy)
    : null;
  const supersedeEvent = oldManagerFact
    ? listEventsForFact(handle, oldManagerFact.id).find((event) => event.op === "SUPERSEDE")
    : undefined;
  record(
    "supersede_temporal_audit",
    Boolean(
      superseded &&
      superseded.status === "superseded" &&
      superseded.validUntil !== null &&
      superseded.supersededBy !== null &&
      replacement?.status === "active" &&
      /Parisa/i.test(replacement.content) &&
      supersedeEvent,
    ),
    "SUPERSEDE did not produce superseded status + valid_until + superseded_by + audit row",
  );

  // ---- fixture 3: duplicate extraction merges (SKIP), no new row.
  const activeBeforeDup = listActiveFacts(handle);
  await exchange(handle, sessionId, "My manager is Parisa.");
  await runMemoryPipeline(handle, { sessionId });
  const activeAfterDup = listActiveFacts(handle);
  record(
    "duplicate_merged",
    activeAfterDup.length === activeBeforeDup.length,
    `duplicate extraction changed the active set (${activeBeforeDup.length} -> ${activeAfterDup.length})`,
  );

  // ---- fixture 4: reflection promotes an expected recurring theme.
  // Three active facts sharing one subject -> the reflect script clusters
  // by subject and promotes a theme.
  const reflectSession = createSession(handle, { mode: "advice" }).id;
  for (const line of [
    "My manager is Amir and I avoid confronting him.",
    "My manager is now Parisa.",
    "My manager is Parisa and she prefers written updates.",
  ]) {
    await exchange(handle, reflectSession, line);
  }
  await runMemoryPipeline(handle, { sessionId: reflectSession });
  const reflection = await runReflection(handle, { trigger: "manual" });
  const themes = listThemes(handle);
  const expectedTheme = themes.find(
    (theme) => /manager/i.test(theme.name) && (theme.strength ?? 0) > 0,
  );
  record(
    "reflection_theme_promoted",
    reflection.promoted.length > 0 && expectedTheme !== undefined,
    `expected a promoted manager theme; themes=${JSON.stringify(themes.map((t) => t.name))}`,
  );

  // ---- fixture 5: TTL decay archives expired temporary facts in code.
  const past = new Date(Date.now() - 48 * 60 * 60 * 1000);
  const temporaryFact = insertMemoryFact(handle, {
    type: "event",
    subject: "travel",
    predicate: "traveling until",
    content: "User is traveling until last week.",
    decayClass: "temporary",
    validUntil: past.toISOString(),
    status: "active",
  });
  const archived = archiveTemporaryPastTtl(handle, new Date());
  const afterTtl = getMemoryFact(handle, temporaryFact.id);
  record(
    "ttl_decay_fires",
    archived.archivedIds.includes(temporaryFact.id) &&
      afterTtl !== null &&
      afterTtl.status !== "active",
    `temporary fact ${temporaryFact.id} not archived (archived=${JSON.stringify(archived.archivedIds)})`,
  );

  // ---- fixture 6: ops-level dedup keeps the active set stable (>=0.9 merge
  // contract at the ops layer, exercised through applyMemoryOps directly).
  insertMemoryFact(handle, {
    type: "preference",
    subject: "feedback",
    predicate: "prefers",
    content: "User prefers written feedback.",
    confidence: 0.8,
  });
  const before = listMemoryFacts(handle).filter((fact) => fact.status === "active").length;
  const applied = applyMemoryOps(handle, {
    decisions: [
      {
        decision: {
          candidate: {
            raw: "- User prefers written feedback.",
            type: "preference",
            subject: "feedback",
            predicate: "prefers",
            content: "User prefers written feedback.",
            confidence: 0.8,
            validFrom: null,
            validUntil: null,
            decayClass: "none",
            mergedFrom: [],
          },
          action: "ADD",
          targetId: null,
          reason: "eval duplicate probe",
          coerced: null,
        },
        vector: null,
      },
    ],
    sourceMessageId: null,
    factVectors: new Map(),
  });
  const after = listMemoryFacts(handle).filter((fact) => fact.status === "active").length;
  record(
    "ops_dedup_no_duplicate",
    after === before && applied.newFactIds.length === 0,
    `applyMemoryOps ADD of a duplicate changed active count (${before} -> ${after})`,
  );

  const passed = fixtures.filter((fixture) => fixture.pass).length;
  return {
    suite: "memory_correctness",
    fixtures,
    passed,
    total: fixtures.length,
    ratio: fixtures.length === 0 ? 0 : passed / fixtures.length,
  };
}
