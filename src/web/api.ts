/**
 * Typed client for the /api surface used by the web views (docs/01, docs/10).
 * Response shapes mirror the Elysia handlers in src/api/index.ts; every
 * request body the views send is JSON built here, so there is one place to
 * adjust when the API contract moves.
 */

export interface SourceCoverage {
  pages: number;
  passages: { current: number; total: number; tokens: number };
  knus: { current: number; total: number };
  vectors: { passages: number; knus: number };
}

export interface SourceView {
  id: string;
  mentorId: string;
  kind: string;
  title: string | null;
  url: string | null;
  status: string;
  version: number;
  createdAt: string;
  coverage: SourceCoverage;
}

export interface MentorView {
  id: string;
  name: string;
  bio: string | null;
  createdAt: string;
  sources: SourceView[];
}

export interface MemoryFactView {
  id: string;
  type: string | null;
  subject: string | null;
  predicate: string | null;
  content: string;
  validFrom: string | null;
  validUntil: string | null;
  validity: string;
  status: string;
  decayClass: string | null;
  supersededBy: string | null;
  lastAccessed: string | null;
  confidence: number | null;
  createdAt: string;
}

export interface MemoryList {
  facts: MemoryFactView[];
  flaggedCount: number;
}

export interface JobView {
  id: string;
  type: string;
  state: string;
  attempts: number;
  error: string | null;
  updatedAt: string;
}

export interface PassageDetail {
  id: string;
  sourceId: string;
  sourceTitle: string | null;
  kind: string | null;
  mentorId: string | null;
  mentorName: string | null;
  nodePath: string | null;
  pageFrom: number | null;
  lineFrom: number | null;
  pageTo: number | null;
  lineTo: number | null;
  text: string;
  tokenCount: number | null;
}

export interface PassageKnus {
  knus: { id: string; fact: string; summary: string | null }[];
}

export interface ThinkingView {
  id: string;
  fact: string;
  summary: string | null;
  mentorName: string;
  sourceTitle: string | null;
  kind: string;
}

export interface HealthView {
  ok: boolean;
  service: string;
  providers: "mock" | "live";
  mock: boolean;
  models: { extraction: string; synthesis: string; embed: string };
  llamacpp: { chatUrl: string; embedUrl: string };
  zai: { baseUrl: string; configured: boolean };
}

export interface HostStatusView {
  mock: boolean;
  chat: "up" | "down" | "unprobed";
  embed: "up" | "down" | "unprobed";
}

export interface DebugMemoryView {
  query: string;
  block: string;
  core: string;
  themeLine: string | null;
  boundaries: MemoryFactView[];
  includedIds: string[];
  excluded: unknown[];
  approxTokens: number;
  relevance: unknown[];
  facts: MemoryFactView[];
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok) {
    let detail = `${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (typeof body.error === "string") detail = body.error;
    } catch {
      // non-JSON error body: keep the status code
    }
    throw new Error(`${path} failed: ${detail}`);
  }
  return (await response.json()) as T;
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  health: () => request<HealthView>("/api/health"),

  hostStatus: () => request<HostStatusView>("/api/health/host"),

  listMentors: () =>
    request<{ mentors: MentorView[] }>("/api/mentors").then((body) => body.mentors),

  createMentor: (name: string) =>
    request<{ id: string }>("/api/mentors", json({ name })),

  /** File upload (pdf / md / saved captions / saved html) for a mentor. */
  uploadFile: (mentorId: string, file: File) => {
    const form = new FormData();
    form.set("mentorId", mentorId);
    form.set("file", file);
    return request<{ sourceId: string }>("/api/sources", {
      method: "POST",
      body: form,
    });
  },

  /** Web-article ingest by url for a mentor. */
  uploadUrl: (mentorId: string, url: string) =>
    request<{ sourceId: string }>("/api/sources", json({ mentorId, url })),

  reindex: (sourceId: string) =>
    request<{ noop: boolean; jobId: string | null }>(
      `/api/sources/${sourceId}/reindex`,
      { method: "POST" },
    ),

  /** Drop the source, its indexed rows, and the saved upload. */
  deleteSource: (sourceId: string) =>
    request<{ deleted: true }>(`/api/sources/${sourceId}`, { method: "DELETE" }),

  /** Drop several sources and their index files. Unknown ids are skipped. */
  deleteSources: (ids: string[]) =>
    request<{ deleted: number }>("/api/sources/bulk-delete", json({ ids })),

  /** Drop a mentor and every source indexed under it. */
  deleteMentor: (mentorId: string) =>
    request<{ deleted: true; sources: number }>(`/api/mentors/${mentorId}`, { method: "DELETE" }),

  /** Empty mentors, sources, chats, memory, and saved uploads. */
  resetLibrary: () =>
    request<{ sources: number; mentors: number }>("/api/reset", { method: "POST" }),

  listJobs: (limit = 100) =>
    request<{ jobs: JobView[] }>(`/api/jobs?limit=${limit}`).then(
      (body) => body.jobs,
    ),

  reflect: () => request<{ jobId: string }>("/api/reflect", { method: "POST" }),

  passage: (id: string) => request<PassageDetail>(`/api/passages/${id}`),

  passageKnus: (id: string) => request<PassageKnus>(`/api/passages/${id}/knus`),

  memory: (query = "") => request<MemoryList>(`/api/memory${query}`),

  patchMemory: (
    id: string,
    patch: { status?: string; content?: string; validUntil?: string | null },
  ) => request<unknown>(`/api/memory/${id}`, { ...json(patch), method: "PATCH" }),

  deleteMemory: (id: string) =>
    request<unknown>(`/api/memory/${id}`, { method: "DELETE" }),

  debugMemory: (query: string) =>
    request<DebugMemoryView>(
      `/api/debug/memory?query=${encodeURIComponent(query)}`,
    ),

  listThinkings: (q = "") =>
    request<{ thinkings: ThinkingView[] }>(
      `/api/discover/thinkings?q=${encodeURIComponent(q)}`,
    ).then((body) => body.thinkings),

  createDiscoverSession: (knuId: string) =>
    request<{ id: string; thinking: ThinkingView }>("/api/discover/sessions", json({ knuId })),

  showPassage: (sessionId: string) =>
    request<{ permission: string }>(`/api/discover/sessions/${sessionId}/show`, { method: "POST" }),

  foundThinking: (sessionId: string) =>
    request<{ status: string; utterance: string }>(
      `/api/discover/sessions/${sessionId}/found`,
      { method: "POST" },
    ),

  leaveThinking: (sessionId: string) =>
    request<{ status: string; utterance: string }>(
      `/api/discover/sessions/${sessionId}/leave`,
      { method: "POST" },
    ),
};
