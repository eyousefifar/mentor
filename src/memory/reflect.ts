import { asc, gt } from "drizzle-orm";
import { config } from "../config";
import type { DbHandle } from "../db/client";
import { memoryFacts, messages } from "../db/schema";
import {
  getMemoryFact,
  insertMemoryEvent,
  listMemoryFacts,
  updateMemoryFact,
  type MemoryFactRow,
} from "../db/repositories/memory-facts";
import {
  insertReflection,
  latestReflection,
  type ReflectionRow,
} from "../db/repositories/reflections";
import { listThemes, upsertTheme, type ThemeRow } from "../db/repositories/themes";
import { chatStructured, type ProviderMode } from "../providers";
import { REFLECT_PROMPT_VERSION, buildReflectPrompt, buildReflectSystem } from "../prompts/reflect";
import { archiveTemporaryPastTtl } from "./ops";
import { reflectionOutputSchema, type ReflectionOutput } from "./types";

/**
 * docs/05 reflection job (weekly schedule + POST /reflect):
 * 1. digest: what happened this period (LLM).
 * 2. pattern detection: recurring subject clusters -> themes.
 * 3. consolidation: near-duplicate merges, contradiction resolution,
 *    promoted advisor-ready bullets (feed the next injection theme line).
 * 4. decay: temporary facts past TTL archive (deterministic sweep, code
 *    owned; the model's decay list is intersected with that rule, and
 *    durable facts are never auto-deleted without a user confirm).
 * Every applied op writes audit rows; the outputs land in reflections.
 */

const EPOCH = "1970-01-01T00:00:00.000Z";
const MAX_THEME_STRENGTH_FLOOR = 3;

export interface ReflectionResult {
  reflectionId: string;
  periodStart: string;
  periodEnd: string;
  digest: string[];
  themes: ThemeRow[];
  promoted: string[];
  mergedIds: string[];
  archivedIds: string[];
  ignoredDecayIds: string[];
}

function loadFactsSince(handle: DbHandle, sinceIso: string): MemoryFactRow[] {
  return handle.db
    .select()
    .from(memoryFacts)
    .where(gt(memoryFacts.createdAt, sinceIso))
    .all()
    .filter((fact) => fact.status !== "expired");
}

const DIGEST_SESSIONS = 6;
const DIGEST_CLIP = 120;

/** docs/05 digest step: recent sessions (exchange counts + last user
 * words) feed the prompt alongside the new facts. */
function loadRecentSessionDigests(handle: DbHandle, sinceIso: string): string[] {
  const rows = handle.db
    .select({ sessionId: messages.sessionId, role: messages.role, content: messages.content })
    .from(messages)
    .where(gt(messages.createdAt, sinceIso))
    .orderBy(asc(messages.createdAt))
    .all();
  const bySession = new Map<string, { exchanges: number; lastUser: string }>();
  for (const row of rows) {
    const entry = bySession.get(row.sessionId) ?? { exchanges: 0, lastUser: "" };
    entry.exchanges += 1;
    if (row.role === "user") {
      const clipped = row.content.replace(/\s+/g, " ").trim();
      entry.lastUser =
        clipped.length > DIGEST_CLIP ? `${clipped.slice(0, DIGEST_CLIP)}...` : clipped;
    }
    bySession.set(row.sessionId, entry);
  }
  return [...bySession.entries()].slice(-DIGEST_SESSIONS).map(([sessionId, entry]) => {
    const last = entry.lastUser.length > 0 ? `; last user message: "${entry.lastUser}"` : "";
    return `session ${sessionId}: ${entry.exchanges} message(s) since last reflection${last}`;
  });
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Merge keep/drop pairs: keep higher confidence, drop archives with audit. */
function applyPairResolutions(
  handle: DbHandle,
  pairs: { keepId: string; dropId: string; reason: string }[],
  defaultReason: string,
  nowIso: string,
): string[] {
  const mergedIds: string[] = [];
  for (const pair of pairs) {
    const keep = getMemoryFact(handle, pair.keepId);
    const drop = getMemoryFact(handle, pair.dropId);
    if (!keep || !drop || keep.id === drop.id) continue;
    if (keep.status !== "active" || drop.status !== "active") continue;
    const keepWins = (keep.confidence ?? 0) >= (drop.confidence ?? 0);
    const winner = keepWins ? keep : drop;
    const loser = keepWins ? drop : keep;
    updateMemoryFact(handle, winner.id, {
      confidence: Math.max(keep.confidence ?? 0, drop.confidence ?? 0),
    });
    updateMemoryFact(handle, loser.id, { status: "expired", validUntil: nowIso });
    insertMemoryEvent(handle, {
      memoryFactId: loser.id,
      op: "DELETE",
      reason: pair.reason || defaultReason,
      payload: {
        mergedInto: winner.id,
        keptContent: winner.content,
        droppedContent: loser.content,
      },
      ts: nowIso,
    });
    insertMemoryEvent(handle, {
      memoryFactId: winner.id,
      op: "UPDATE",
      reason: pair.reason || defaultReason,
      payload: { absorbed: loser.id },
      ts: nowIso,
    });
    mergedIds.push(loser.id);
  }
  return mergedIds;
}

export async function runReflection(
  handle: DbHandle,
  opts: { providers?: ProviderMode; now?: Date; trigger?: "schedule" | "manual" } = {},
): Promise<ReflectionResult> {
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const last = latestReflection(handle);
  const periodStart = last?.createdAt ?? EPOCH;
  const periodEnd = nowIso;
  const trigger = opts.trigger ?? "manual";

  const newFacts = loadFactsSince(handle, periodStart);
  // docs/05 digest step: summarize recent sessions + new memories, so the
  // model sees actual session activity, never a hardcoded "(none yet)".
  const digests = loadRecentSessionDigests(handle, periodStart);
  const themes = listThemes(handle, 20);

  const result = await chatStructured<ReflectionOutput>({
    db: handle,
    taskClass: "reflection",
    promptVersion: REFLECT_PROMPT_VERSION,
    system: buildReflectSystem(),
    prompt: buildReflectPrompt({
      periodStart,
      periodEnd,
      digests,
      newFacts: newFacts.map((fact) => ({
        id: fact.id,
        type: fact.type ?? "identity",
        subject: fact.subject ?? "user",
        predicate: fact.predicate ?? "",
        content: fact.content,
        confidence: fact.confidence ?? 0.5,
        status: fact.status,
      })),
      themes: themes.map((theme) => ({
        name: theme.name,
        description: theme.description ?? "",
        strength: theme.strength ?? 0,
      })),
    }),
    stage: "reflection",
    temperature: 0.3,
    providers: opts.providers,
    schema: reflectionOutputSchema,
  });
  const output = result.object;

  // ---- Decay: deterministic sweep is the rule; the model only confirms. ----
  const sweep = archiveTemporaryPastTtl(handle, now);
  // Model ids the deterministic TTL rule does not cover are ignored and
  // recorded: durable facts are never auto-deleted without user confirm.
  const ignoredDecayIds = output.decay.archiveFactIds.filter(
    (id) => !sweep.archivedIds.includes(id),
  );

  // ---- Consolidation: merges + contradiction resolution (audited). ----
  const activeIds = new Set(
    listMemoryFacts(handle, { statuses: ["active"], limit: 1000 }).map((fact) => fact.id),
  );
  const mergedFromConsolidation = applyPairResolutions(
    handle,
    output.consolidation.merges.filter(
      (pair) => activeIds.has(pair.keepId) && activeIds.has(pair.dropId),
    ),
    "reflection consolidation: near-duplicate merged",
    nowIso,
  );
  const mergedFromContradictions = applyPairResolutions(
    handle,
    output.consolidation.contradictions
      .filter((pair) => activeIds.has(pair.keepId) && activeIds.has(pair.dropId))
      .map((pair) => ({ keepId: pair.keepId, dropId: pair.dropId, reason: pair.resolution })),
    "reflection consolidation: contradiction resolved",
    nowIso,
  );

  // ---- Patterns -> themes; promotions -> advisor-ready bullets. ----
  const themeRows: ThemeRow[] = [];
  for (const pattern of output.patterns) {
    const members = pattern.memberFactIds.filter((id) => getMemoryFact(handle, id) !== null);
    themeRows.push(
      upsertTheme(handle, {
        name: pattern.name,
        description: pattern.description,
        strength: clamp01(members.length / MAX_THEME_STRENGTH_FLOOR),
        status: "active",
      }),
    );
  }
  const promoted = output.consolidation.promote.map((entry) => entry.bullet);
  if (promoted.length === 0 && themeRows.length > 0) {
    promoted.push(
      `Recurring theme: ${themeRows[0].name} (${themeRows[0].description || "repeats across sessions"})`,
    );
  }

  const mergedIds = [...mergedFromConsolidation, ...mergedFromContradictions];
  const reflection: ReflectionRow = insertReflection(handle, {
    periodStart,
    periodEnd,
    digest: output.digest.join("\n"),
    insights: {
      patterns: output.patterns,
      promoted: output.consolidation.promote,
      archivedIds: sweep.archivedIds,
      mergedIds,
      ignoredDecayIds,
    },
    opsJson: {
      trigger,
      themesUpserted: themeRows.map((theme) => theme.id),
      mergedIds,
      archivedIds: sweep.archivedIds,
      modelRunId: result.runId,
    },
  });

  return {
    reflectionId: reflection.id,
    periodStart,
    periodEnd,
    digest: output.digest,
    themes: themeRows,
    promoted,
    mergedIds,
    archivedIds: sweep.archivedIds,
    ignoredDecayIds,
  };
}

export const REFLECTION_INTERVAL_DAYS = config.reflectIntervalDays;
