import { asc, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { DbHandle } from "../db/client";
import { messages, sessions } from "../db/schema";
import { quotesForMessage } from "../db/repositories/quotes";
import type { QuoteRow } from "../db/repositories/quotes";

export type SessionRow = typeof sessions.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;

export const SESSION_MODES = ["advice", "assess", "review", "discover"] as const;
export type SessionMode = (typeof SESSION_MODES)[number];

export function isSessionMode(value: string): value is SessionMode {
  return (SESSION_MODES as readonly string[]).includes(value);
}

export function createSession(handle: DbHandle, opts: { mode?: SessionMode; title?: string } = {}): SessionRow {
  const row = {
    id: `ses_${nanoid(12)}`,
    title: opts.title ?? null,
    mode: opts.mode ?? "advice",
  };
  handle.db.insert(sessions).values(row).run();
  return row as SessionRow;
}

export function getSession(handle: DbHandle, id: string): SessionRow | null {
  return handle.db.select().from(sessions).where(eq(sessions.id, id)).all()[0] ?? null;
}

export function setSessionMode(handle: DbHandle, id: string, mode: SessionMode): void {
  handle.db.update(sessions).set({ mode }).where(eq(sessions.id, id)).run();
}

export function insertMessage(
  handle: DbHandle,
  input: { id?: string; sessionId: string; role: string; content: string; answerJson?: string | null },
): string {
  const id = input.id ?? `m_${nanoid(12)}`;
  handle.db
    .insert(messages)
    .values({
      id,
      sessionId: input.sessionId,
      role: input.role,
      content: input.content,
      answerJson: input.answerJson ?? null,
    })
    .run();
  return id;
}

/** Finalize a pre-created (pending) assistant message with its content. */
export function updateMessageContent(
  handle: DbHandle,
  id: string,
  content: string,
  answerJson: string,
): void {
  handle.db.update(messages).set({ content, answerJson }).where(eq(messages.id, id)).run();
}

export interface HistoryMessage {
  id: string;
  role: string;
  content: string;
  answer: unknown;
  quotes: QuoteRow[];
  createdAt: string;
}

export function listMessages(handle: DbHandle, sessionId: string): HistoryMessage[] {
  const rows = handle.db
    .select()
    .from(messages)
    .where(eq(messages.sessionId, sessionId))
    .orderBy(asc(messages.createdAt))
    .all();
  return rows.map((row) => ({
    id: row.id,
    role: row.role,
    content: row.content,
    answer: row.answerJson ? safeParse(row.answerJson) : null,
    quotes: row.role === "assistant" ? quotesForMessage(handle, row.id) : [],
    createdAt: row.createdAt,
  }));
}

function safeParse(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}
