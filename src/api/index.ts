import { nanoid } from "nanoid";
import { Elysia } from "elysia";
import { z } from "zod";
import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import {
  CHUNK_POLICY,
  composePolicyVersion,
} from "../chunker/policy";
import { CONTEXTUALIZE_EXTRACT_PROMPT_VERSION } from "../prompts/contextualize-extract";
import { config } from "../config";
import type { DbHandle } from "../db/client";
import { mentors, passages } from "../db/schema";
import { eq } from "drizzle-orm";
import { getSource } from "../db/repositories/sources";
import { countEmptyPages, countPages } from "../db/repositories/pages";
import { passageStats } from "../db/repositories/passages";
import { countKnus } from "../db/repositories/knowledge-units";
import { countSourceVectors } from "../db/repositories/vectors";
import {
  enqueueJob,
  getJob,
  listJobs,
  listJobsForSource,
} from "../db/repositories/jobs";
import { advise } from "../chat/advise";
import {
  createSession,
  getSession,
  insertMessage,
  isSessionMode,
  listMessages,
  setSessionMode,
  SESSION_MODES,
} from "../chat/store";
import { RegisterError, registerSource } from "../ingest/register";
import { existingUploadPath, sha256Hex } from "../ingest/uploads";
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
  mode: z.enum(["advice", "assess", "review"]).optional(),
});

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

function firstZodIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  return issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "invalid body";
}

/** API routes (docs/01 surface). Zod validates every request body. */
export function createApiApp(deps: ApiDeps) {
  const store = deps.db;
  const uploadDir = deps.uploadDir ?? config.uploadDir;

  return new Elysia({ name: "api", prefix: "/api" })
    .get("/health", () => ({
      ok: true,
      service: "mentor",
      providers: config.mockProviders ? "mock" : "live",
    }))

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

    // ---- Advisor chat (docs/01 surface, docs/04 streaming protocol) ----

    .post("/sessions", ({ body, set }) => {
      const parsed = sessionBody.safeParse(body ?? {});
      if (!parsed.success) return errorBody(set, 400, firstZodIssue(parsed.error));
      const session = createSession(store, { mode: parsed.data.mode, title: parsed.data.title });
      set.status = 201;
      return { id: session.id, mode: session.mode, title: session.title, createdAt: session.createdAt };
    })

    .post("/chat", ({ body, set }) => {
      const parsed = chatBody.safeParse(body);
      if (!parsed.success) return errorBody(set, 400, firstZodIssue(parsed.error));
      const session = getSession(store, parsed.data.sessionId);
      if (!session) return errorBody(set, 404, "session not found");
      const mode =
        parsed.data.mode !== undefined && isSessionMode(parsed.data.mode)
          ? parsed.data.mode
          : (session.mode as (typeof SESSION_MODES)[number]);
      if (mode !== session.mode) setSessionMode(store, session.id, mode);

      insertMessage(store, {
        sessionId: session.id,
        role: "user",
        content: parsed.data.content,
      });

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
    });
}
