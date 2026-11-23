import { nanoid } from "nanoid";
import { Elysia } from "elysia";
import { z } from "zod";
import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import { CHUNK_POLICY, composePolicyVersion } from "../chunker/policy";
import { CONTEXTUALIZE_EXTRACT_PROMPT_VERSION } from "../prompts/contextualize-extract";
import { config } from "../config";
import type { DbHandle } from "../db/client";
import { mentors, passages } from "../db/schema";
import { eq } from "drizzle-orm";
import {
  deleteMentorCascade,
  deleteSourceCascade,
  getSource,
  listSourcesForMentor,
  resetLibrary,
} from "../db/repositories/sources";
import { countEmptyPages, countPages } from "../db/repositories/pages";
import { passageStats } from "../db/repositories/passages";
import { countKnus, knusForPassage } from "../db/repositories/knowledge-units";
import { countSourceVectors } from "../db/repositories/vectors";
import { enqueueJob, getJob, listJobs, listJobsForSource } from "../db/repositories/jobs";
import { advise } from "../chat/advise";
import { runDiscover } from "../discover/run";
import { MOVE_FALLBACK } from "../discover/moves";
import {
  createDiscoverSession,
  getDiscoveryTarget,
  listThinkings,
  saveDiscoveryState,
} from "../discover/store";
import {
  createSession,
  getSession,
  insertMessage,
  isSessionMode,
  listMessages,
  setSessionMode,
  SESSION_MODES,
} from "../chat/store";
import { enqueueReflection } from "../jobs/schedule";
import { runMemoryPipeline } from "../memory";
import { buildMemoryBlock, validityLabel } from "../memory";
import {
  countFlaggedFacts,
  getMemoryFact,
  insertMemoryEvent,
  listEventsForFact,
  listMemoryFacts,
  softDeleteMemoryFact,
  updateMemoryFact,
  MEMORY_FACT_STATUSES,
  type MemoryFactRow,
} from "../db/repositories/memory-facts";
import { RegisterError, registerSource } from "../ingest/register";
import { clearUploadDir, existingUploadPath, removeSourceUploads, sha256Hex } from "../ingest/uploads";
import { probeModelHosts } from "../providers";
import type { SourceKind } from "../ingest/types";

export interface ApiDeps {
  db: DbHandle;
  /** override for tests; defaults to config.uploadDir */
  uploadDir?: string;
}

const mentorBody = z.object({
  name: z.string().min(1).max(200),
  bio: z.string().max(4000).optional(),
});

const sourceJsonBody = z.object({
  mentorId: z.string().min(1),
  url: z.url(),
  title: z.string().min(1).max(500).optional(),
  kind: z.literal("web_article").optional(),
});

const sourceMultipartBody = z.object({
  mentorId: z.string().min(1),
  title: z.string().min(1).max(500).optional(),
  kind: z.enum(["pdf", "youtube", "markdown", "web_article"]).optional(),
  file: z.instanceof(File),
});

const sessionBody = z.object({
  mode: z.enum(["advice", "assess", "review"]).optional(),
  title: z.string().min(1).max(300).optional(),
});

const chatBody = z.object({
  sessionId: z.string().min(1),
  content: z.string().min(1).max(8000),
  mode: z.enum(["advice", "assess", "review", "discover"]).optional(),
  /** Discover only: the Show-the-passage control. Ignored on other modes. */
  showPassage: z.boolean().optional(),
  /** Discover only: language of the spoken conversation. Ignored on other modes. */
  language: z.enum(["en", "fa"]).optional(),
});

const discoverOpenBody = z.object({
  language: z.enum(["en", "fa"]).optional(),
});

const discoverSessionBody = z.object({
  knuId: z.string().min(1),
});

const memoryPatchBody = z.object({
  status: z.enum(MEMORY_FACT_STATUSES).optional(),
  content: z.string().min(1).max(1000).optional(),
  validUntil: z.iso.datetime({ offset: true }).nullable().optional(),
});

function factView(fact: MemoryFactRow) {
  return {
    id: fact.id,
    type: fact.type,
    subject: fact.subject,
    predicate: fact.predicate,
    content: fact.content,
    validFrom: fact.validFrom,
    validUntil: fact.validUntil,
    validity: validityLabel(fact),
    status: fact.status,
    decayClass: fact.decayClass,
    supersededBy: fact.supersededBy,
    lastAccessed: fact.lastAccessed,
    confidence: fact.confidence,
    sourceMessageId: fact.sourceMessageId,
    createdAt: fact.createdAt,
  };
}

function eventView(event: ReturnType<typeof listEventsForFact>[number]) {
  return {
    id: event.id,
    memoryFactId: event.memoryFactId,
    op: event.op,
    reason: event.reason,
    payload: event.payloadJson ? safeJson(event.payloadJson) : null,
    ts: event.ts,
  };
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

type SetStatus = { status?: number | string };

function errorBody(set: SetStatus, status: number, message: string) {
  set.status = status;
  return { error: message };
}

function isMultipartBody(body: unknown): body is Record<string, unknown> {
  return (
    typeof body === "object" &&
    body !== null &&
    "file" in body &&
    (body as { file?: unknown }).file instanceof File
  );
}

/** Coverage summary for a source card (same counters as GET /sources/:id). */
function sourceCoverage(store: ApiDeps["db"], source: { id: string }) {
  return {
    pages: countPages(store, source.id),
    passages: passageStats(store, source.id),
    knus: {
      current: countKnus(store, source.id),
      total: countKnus(store, source.id, false),
    },
    vectors: {
      passages: countSourceVectors(store, "passage", source.id),
      knus: countSourceVectors(store, "knu", source.id),
    },
  };
}

function sourceView(store: ApiDeps["db"], source: ReturnType<typeof getSource>) {
  if (!source) return null;
  return {
    id: source.id,
    mentorId: source.mentorId,
    kind: source.kind,
    title: source.title,
    url: source.url,
    status: source.status,
    version: source.version,
    createdAt: source.createdAt,
    coverage: sourceCoverage(store, source),
  };
}

function discoverResponse(
  store: DbHandle,
  args: {
    sessionId: string;
    content: string | null;
    userMessageId?: string | null;
    showPassage?: boolean;
    language?: "en" | "fa";
  },
) {
  const uiStream = createUIMessageStream({
    onError: (error) => String(error instanceof Error ? error.message : error).slice(0, 200),
    execute: async ({ writer }) => {
      const assistantId = `m_${nanoid(12)}`;
      writer.write({ type: "start", messageId: assistantId });
      writer.write({ type: "start-step" });
      try {
        await runDiscover(store, {
          sessionId: args.sessionId,
          content: args.content,
          messageId: assistantId,
          userMessageId: args.userMessageId ?? null,
          showPassage: args.showPassage,
          language: args.language,
          sink: writer,
        });
        writer.write({ type: "finish-step" });
        writer.write({ type: "finish" });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        writer.write({ type: "error", errorText: message.slice(0, 300) });
        writer.write({ type: "finish-step" });
        writer.write({ type: "finish" });
      }
    },
  });
  return createUIMessageStreamResponse({ stream: uiStream, keepAliveMs: 15_000 });
}

function firstZodIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  return issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "invalid body";
}

/** API routes (docs/01 surface). Zod validates every request body. */
export function createApiApp(deps: ApiDeps) {
  const store = deps.db;
  const uploadDir = deps.uploadDir ?? config.uploadDir;

  return (
    new Elysia({ name: "api", prefix: "/api" })
      .get("/health", () => ({
        ok: true,
        service: "mentor",
        providers: config.mockProviders ? "mock" : "live",
        mock: config.mockProviders,
        models: config.models,
        llamacpp: {
          chatUrl: config.llamacpp.chatUrl,
          embedUrl: config.llamacpp.embedUrl,
        },
        zai: {
          baseUrl: config.zai.baseUrl,
          configured: config.zai.apiKey !== null,
        },
      }))

      // Live model host status for the jobs screen (docs/10 screen 4).
      // Mock mode answers without any socket (offline e2e rule); live mode
      // probes llama.cpp /health with a short timeout and reports honestly.
      .get("/health/host", async () => {
        if (config.mockProviders) {
          return { mock: true, chat: "unprobed", embed: "unprobed" };
        }
        const status = await probeModelHosts();
        return { mock: false, chat: status.chat, embed: status.embed };
      })

      // Mentors with their sources + coverage (docs/10 sources manager).
      .get("/mentors", () => {
        const rows = store.db.select().from(mentors).all();
        return {
          mentors: rows.map((mentor) => ({
            id: mentor.id,
            name: mentor.name,
            bio: mentor.bio,
            createdAt: mentor.createdAt,
            sources: listSourcesForMentor(store, mentor.id)
              .map((source) => sourceView(store, source))
              .filter((source) => source !== null),
          })),
        };
      })

      .post("/mentors", ({ body, set }) => {
        const parsed = mentorBody.safeParse(body);
        if (!parsed.success) return errorBody(set, 400, firstZodIssue(parsed.error));
        const id = `men_${nanoid(12)}`;
        store.db
          .insert(mentors)
          .values({ id, name: parsed.data.name, bio: parsed.data.bio ?? null })
          .run();
        set.status = 201;
        return { id, name: parsed.data.name, bio: parsed.data.bio ?? null };
      })

      .post("/sources", async ({ body, set }) => {
        try {
          if (isMultipartBody(body)) {
            const parsed = sourceMultipartBody.safeParse(body);
            if (!parsed.success) return errorBody(set, 400, firstZodIssue(parsed.error));
            const bytes = new Uint8Array(await parsed.data.file.arrayBuffer());
            const result = await registerSource({
              db: store,
              mentorId: parsed.data.mentorId,
              bytes,
              fileName: parsed.data.file.name || undefined,
              title: parsed.data.title,
              kind: parsed.data.kind,
              uploadDir,
            });
            set.status = result.deduped ? 200 : 201;
            return result;
          }
          const parsed = sourceJsonBody.safeParse(body);
          if (!parsed.success) return errorBody(set, 400, firstZodIssue(parsed.error));
          const result = await registerSource({
            db: store,
            mentorId: parsed.data.mentorId,
            url: parsed.data.url,
            title: parsed.data.title,
            kind: parsed.data.kind ?? "web_article",
            uploadDir,
          });
          set.status = result.deduped ? 200 : 201;
          return result;
        } catch (error) {
          if (error instanceof RegisterError) {
            if (error.code === "mentor_not_found") {
              return errorBody(set, 404, error.message);
            }
            return errorBody(set, 400, error.message);
          }
          throw error;
        }
      })

      .get("/sources/:id", ({ params, set }) => {
        const source = getSource(store, params.id);
        if (!source) return errorBody(set, 404, "source not found");
        const warnings: string[] = [];
        if (source.kind === "pdf") {
          const emptyPages = countEmptyPages(store, source.id);
          if (emptyPages > 0) {
            warnings.push(`ocr_unsupported:${emptyPages} page(s) without a text layer`);
          }
        }
        return {
          id: source.id,
          mentorId: source.mentorId,
          kind: source.kind,
          title: source.title,
          url: source.url,
          status: source.status,
          version: source.version,
          policyVersion: source.policyVersion,
          contentHash: source.contentHash,
          createdAt: source.createdAt,
          coverage: {
            pages: countPages(store, source.id),
            passages: passageStats(store, source.id),
            knus: {
              current: countKnus(store, source.id),
              total: countKnus(store, source.id, false),
            },
            vectors: {
              passages: countSourceVectors(store, "passage", source.id),
              knus: countSourceVectors(store, "knu", source.id),
            },
          },
          warnings,
          jobs: listJobsForSource(store, source.id).map((job) => ({
            id: job.id,
            type: job.type,
            state: job.state,
            attempts: job.attempts,
            error: job.error,
          })),
        };
      })

      .post("/sources/:id/reindex", async ({ params, set }) => {
        const source = getSource(store, params.id);
        if (!source) return errorBody(set, 404, "source not found");
        const kind = source.kind as SourceKind;

        // docs/03 reindex policy: same content hash + same policy composite
        // (chunk + embed model + extraction prompt) -> no-op.
        const plannedPolicyVersion = composePolicyVersion(
          CHUNK_POLICY.version,
          config.models.embed,
          config.embedDim,
          CONTEXTUALIZE_EXTRACT_PROMPT_VERSION,
        );
        if (
          source.status === "ready" &&
          source.contentHash &&
          (source.policyVersion ?? "") === plannedPolicyVersion
        ) {
          const upload = existingUploadPath(uploadDir, source.id, kind);
          if (!upload && !source.url) return { noop: true, jobId: null };
          if (upload) {
            const hash = sha256Hex(await Bun.file(upload).bytes());
            if (hash === source.contentHash) return { noop: true, jobId: null };
          }
        }

        const upload = existingUploadPath(uploadDir, source.id, kind);
        const payload = upload
          ? { sourceId: source.id, uploadPath: upload, force: true }
          : source.url
            ? { sourceId: source.id, url: source.url, force: true }
            : null;
        if (!payload) {
          return errorBody(set, 400, "source has neither a saved upload nor a url to re-read");
        }
        const job = enqueueJob(store, {
          type: "ingest_source",
          payload,
          budget: { maxWallMs: 30 * 60 * 1000 },
        });
        return { noop: false, jobId: job.id };
      })

      .delete("/sources/:id", ({ params, set }) => {
        const source = getSource(store, params.id);
        if (!source) return errorBody(set, 404, "source not found");
        deleteSourceCascade(store, source.id);
        removeSourceUploads(uploadDir, source.id);
        return { deleted: true };
      })

      .post("/sources/bulk-delete", ({ body, set }) => {
        const parsed = z
          .object({ ids: z.array(z.string().min(1)).min(1).max(500) })
          .safeParse(body);
        if (!parsed.success) return errorBody(set, 400, firstZodIssue(parsed.error));
        let deleted = 0;
        for (const id of parsed.data.ids) {
          if (!getSource(store, id)) continue;
          deleteSourceCascade(store, id);
          removeSourceUploads(uploadDir, id);
          deleted += 1;
        }
        return { deleted };
      })

      .delete("/mentors/:id", ({ params, set }) => {
        const sourceIds = deleteMentorCascade(store, params.id);
        if (!sourceIds) return errorBody(set, 404, "mentor not found");
        for (const sourceId of sourceIds) removeSourceUploads(uploadDir, sourceId);
        return { deleted: true, sources: sourceIds.length };
      })

      .post("/reset", () => {
        const result = resetLibrary(store);
        clearUploadDir(uploadDir);
        return result;
      })

      .get("/jobs/:id", ({ params, set }) => {
        const job = getJob(store, params.id);
        if (!job) return errorBody(set, 404, "job not found");
        return job;
      })

      .get("/jobs", ({ query }) => {
        const parsed = z.coerce.number().int().min(1).max(200).default(50).safeParse(query.limit);
        const limit = parsed.success ? parsed.data : 50;
        return {
          jobs: listJobs(store, limit).map((job) => ({
            id: job.id,
            type: job.type,
            state: job.state,
            attempts: job.attempts,
            error: job.error,
            updatedAt: job.updatedAt,
          })),
        };
      })

      // ---- Discover (pick a thinking, then a two-role conversation) ----

      .get("/discover/thinkings", ({ query }) => {
        const q = typeof query.q === "string" ? query.q.slice(0, 200) : "";
        return { thinkings: listThinkings(store, q) };
      })

      .post("/discover/sessions", ({ body, set }) => {
        const parsed = discoverSessionBody.safeParse(body ?? {});
        if (!parsed.success) return errorBody(set, 400, firstZodIssue(parsed.error));
        const created = createDiscoverSession(store, parsed.data.knuId);
        if (!created) return errorBody(set, 404, "thinking not found");
        set.status = 201;
        return {
          id: created.session.id,
          mode: created.session.mode,
          title: created.session.title,
          thinking: created.thinking,
        };
      })

      .post("/discover/sessions/:id/open", ({ params, body, set }) => {
        const session = getSession(store, params.id);
        if (!session) return errorBody(set, 404, "session not found");
        if (session.mode !== "discover") return errorBody(set, 400, "not a discover session");
        const parsed = discoverOpenBody.safeParse(body ?? {});
        if (!parsed.success) return errorBody(set, 400, firstZodIssue(parsed.error));
        return discoverResponse(store, {
          sessionId: session.id,
          content: null,
          language: parsed.data.language,
        });
      })

      .post("/discover/sessions/:id/show", ({ params, set }) => {
        const target = getDiscoveryTarget(store, params.id);
        if (!target) return errorBody(set, 404, "discover session not found");
        if (target.status === "declined") return errorBody(set, 409, "this thinking was left");
        saveDiscoveryState(store, params.id, { permission: "granted" });
        return { permission: "granted" as const };
      })

      .post("/discover/sessions/:id/found", ({ params, set }) => {
        const target = getDiscoveryTarget(store, params.id);
        if (!target) return errorBody(set, 404, "discover session not found");
        if (target.status === "declined") return errorBody(set, 409, "this thinking was left");
        if (target.status !== "discovered") {
          saveDiscoveryState(store, params.id, { status: "discovered", lastMove: "reflect_discovery" });
          insertMessage(store, {
            sessionId: params.id,
            role: "assistant",
            content: MOVE_FALLBACK.reflect_discovery,
            answerJson: JSON.stringify({ discover: true, move: "reflect_discovery", protocol_state: "assess" }),
          });
        }
        return { status: "discovered" as const, utterance: MOVE_FALLBACK.reflect_discovery };
      })

      .post("/discover/sessions/:id/leave", ({ params, set }) => {
        const target = getDiscoveryTarget(store, params.id);
        if (!target) return errorBody(set, 404, "discover session not found");
        if (target.status !== "declined") {
          saveDiscoveryState(store, params.id, { status: "declined", lastMove: "decline_gracefully" });
          insertMessage(store, {
            sessionId: params.id,
            role: "assistant",
            content: MOVE_FALLBACK.decline_gracefully,
            answerJson: JSON.stringify({ discover: true, move: "decline_gracefully", protocol_state: "decide" }),
          });
        }
        return { status: "declined" as const, utterance: MOVE_FALLBACK.decline_gracefully };
      })

      // ---- Advisor chat (docs/01 surface, docs/04 streaming protocol) ----

      .post("/sessions", ({ body, set }) => {
        const parsed = sessionBody.safeParse(body ?? {});
        if (!parsed.success) return errorBody(set, 400, firstZodIssue(parsed.error));
        const session = createSession(store, { mode: parsed.data.mode, title: parsed.data.title });
        set.status = 201;
        return {
          id: session.id,
          mode: session.mode,
          title: session.title,
          createdAt: session.createdAt,
        };
      })

      .post("/chat", ({ body, set }) => {
        const parsed = chatBody.safeParse(body);
        if (!parsed.success) return errorBody(set, 400, firstZodIssue(parsed.error));
        const session = getSession(store, parsed.data.sessionId);
        if (!session) return errorBody(set, 404, "session not found");
        if (session.mode === "discover") {
          if (parsed.data.mode !== undefined && parsed.data.mode !== "discover") {
            return errorBody(set, 400, "a discover session stays on the thinking you picked");
          }
        } else if (parsed.data.mode === "discover") {
          return errorBody(set, 400, "pick a thinking to start discover");
        }
        const mode =
          parsed.data.mode !== undefined && isSessionMode(parsed.data.mode)
            ? parsed.data.mode
            : (session.mode as (typeof SESSION_MODES)[number]);
        if (session.mode !== "discover" && mode !== session.mode) setSessionMode(store, session.id, mode);

        const userMessageId = insertMessage(store, {
          sessionId: session.id,
          role: "user",
          content: parsed.data.content,
        });

        if (session.mode === "discover") {
          return discoverResponse(store, {
            sessionId: session.id,
            content: parsed.data.content,
            userMessageId,
            showPassage: parsed.data.showPassage === true,
            language: parsed.data.language,
          });
        }
        if (mode === "discover") {
          return errorBody(set, 400, "pick a thinking to start discover");
        }

        const uiStream = createUIMessageStream({
          onError: (error) => String(error instanceof Error ? error.message : error).slice(0, 200),
          execute: async ({ writer }) => {
            const assistantId = `m_${nanoid(12)}`;
            writer.write({ type: "start", messageId: assistantId });
            writer.write({ type: "start-step" });
            try {
              await advise(store, {
                sessionId: session.id,
                content: parsed.data.content,
                mode,
                messageId: assistantId,
                userMessageId: userMessageId,
                sink: writer,
              });
              writer.write({ type: "finish-step" });
              writer.write({ type: "finish" });
            } catch (error) {
              const message = error instanceof Error ? error.message : String(error);
              writer.write({ type: "error", errorText: message.slice(0, 300) });
              writer.write({ type: "finish-step" });
              writer.write({ type: "finish" });
            }
          },
        });
        // AI SDK 7 UI-message stream (ANCHOR invariant 4); keepAlive gives the
        // ~15s SSE heartbeat from docs/04.
        return createUIMessageStreamResponse({ stream: uiStream, keepAliveMs: 15_000 });
      })

      .get("/messages/:sessionId", ({ params, set }) => {
        const session = getSession(store, params.sessionId);
        if (!session) return errorBody(set, 404, "session not found");
        return {
          session: { id: session.id, mode: session.mode, title: session.title },
          messages: listMessages(store, params.sessionId),
        };
      })

      // ---- Session close (docs/05: Extract->Decide->Ops also runs at
      // session close, over a larger tail window than per-exchange runs) ----

      .post("/sessions/:id/close", async ({ params, set }) => {
        const session = getSession(store, params.id);
        if (!session) return errorBody(set, 404, "session not found");
        // Idempotent: re-running over the same tail only yields SKIP
        // duplicates (decide), never double facts.
        try {
          const result = await runMemoryPipeline(store, {
            sessionId: session.id,
            tailLimit: 200,
          });
          return {
            sessionId: session.id,
            ran: result.ran,
            skippedReason: result.skippedReason,
            applied: result.applied.length,
            newFactIds: result.newFactIds,
          };
        } catch (error) {
          return errorBody(
            set,
            503,
            `memory pipeline failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      })

      // ---- Durable memory (docs/01 surface, docs/05 semantics) ----

      .get("/memory", ({ query }) => {
        const statuses =
          typeof query.status === "string" && query.status.length > 0
            ? query.status
                .split(",")
                .filter((status) => (MEMORY_FACT_STATUSES as readonly string[]).includes(status))
            : undefined;
        const types =
          typeof query.type === "string" && query.type.length > 0
            ? query.type.split(",")
            : undefined;
        const facts = listMemoryFacts(store, { statuses, types });
        return { facts: facts.map(factView), flaggedCount: countFlaggedFacts(store) };
      })

      .get("/memory/:id", ({ params, set }) => {
        const fact = getMemoryFact(store, params.id);
        if (!fact) return errorBody(set, 404, "memory fact not found");
        return { fact: factView(fact), events: listEventsForFact(store, fact.id).map(eventView) };
      })

      .patch("/memory/:id", ({ params, body, set }) => {
        const fact = getMemoryFact(store, params.id);
        if (!fact) return errorBody(set, 404, "memory fact not found");
        const parsed = memoryPatchBody.safeParse(body ?? {});
        if (!parsed.success) return errorBody(set, 400, firstZodIssue(parsed.error));
        const { status, content, validUntil } = parsed.data;
        if (status === undefined && content === undefined && validUntil === undefined) {
          return errorBody(set, 400, "patch must set status, content, or validUntil");
        }
        const reason =
          status === "active" && fact.status === "flagged"
            ? "manual:keep"
            : status === "expired"
              ? "manual:discard"
              : content !== undefined
                ? "manual:edit"
                : "manual:status";
        const updated = updateMemoryFact(store, fact.id, {
          status,
          content,
          validUntil: validUntil === undefined ? undefined : validUntil,
        });
        const event = insertMemoryEvent(store, {
          memoryFactId: fact.id,
          op: "UPDATE",
          reason,
          payload: {
            before: { status: fact.status, content: fact.content, validUntil: fact.validUntil },
            after: {
              status: status ?? fact.status,
              content: content ?? fact.content,
              validUntil: validUntil ?? fact.validUntil,
            },
          },
        });
        set.status = 200;
        return { fact: factView(updated as MemoryFactRow), event: eventView(event) };
      })

      .delete("/memory/:id", ({ params, set }) => {
        const result = softDeleteMemoryFact(store, params.id, "manual:delete (user confirm)");
        if (!result) return errorBody(set, 404, "memory fact not found");
        return { fact: factView(result.fact), eventId: result.eventId };
      })

      // ---- Reflection (docs/05: weekly schedule + manual trigger) ----

      .post("/reflect", ({ set }) => {
        const jobId = enqueueReflection(store, "manual");
        set.status = 202;
        return { jobId };
      })

      // ---- Debug: the exact memory injection block (docs/09 phase 5) ----

      .get("/debug/memory", async ({ query, set }) => {
        const queryText = typeof query.query === "string" ? query.query.slice(0, 2000) : "";
        const facts = listMemoryFacts(store, { statuses: ["active", "flagged"] });
        let block;
        try {
          block = await buildMemoryBlock(store, { query: queryText });
        } catch (error) {
          return errorBody(
            set,
            503,
            `memory block unavailable: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        return {
          query: queryText,
          block: block.block,
          core: block.core,
          themeLine: block.themeLine,
          boundaries: block.boundaries.map(factView),
          includedIds: block.includedIds,
          excluded: block.excluded,
          approxTokens: block.approxTokens,
          relevance: block.relevance,
          facts: facts.map(factView),
        };
      })

      .get("/passages/:id", ({ params, set }) => {
        const rows = store.db.select().from(passages).where(eq(passages.id, params.id)).all();
        const passage = rows[0];
        if (!passage) return errorBody(set, 404, "passage not found");
        const source = getSource(store, passage.sourceId);
        const mentor = source
          ? store.db.select().from(mentors).where(eq(mentors.id, source.mentorId)).all()[0]
          : undefined;
        return {
          id: passage.id,
          sourceId: passage.sourceId,
          sourceTitle: source?.title ?? null,
          kind: source?.kind ?? null,
          mentorId: source?.mentorId ?? null,
          mentorName: mentor?.name ?? null,
          nodePath: passage.nodePath,
          pageFrom: passage.pageFrom,
          lineFrom: passage.lineFrom,
          pageTo: passage.pageTo,
          lineTo: passage.lineTo,
          text: passage.text,
          tokenCount: passage.tokenCount,
        };
      })

      // Related KNUs for the citation panel's "open related KNUs" link
      // (docs/10). KNUs are derived search input; the passage stays the
      // citable evidence, so these render as context, never as quotes.
      .get("/passages/:id/knus", ({ params, set }) => {
        const rows = store.db.select().from(passages).where(eq(passages.id, params.id)).all();
        const passage = rows[0];
        if (!passage) return errorBody(set, 404, "passage not found");
        const knus = knusForPassage(store, passage.sourceId, passage.id);
        return {
          knus: knus.map((knu) => ({
            id: knu.id,
            fact: knu.fact,
            summary: knu.summary,
          })),
        };
      })
  );
}
