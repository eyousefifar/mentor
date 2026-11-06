import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { DbHandle } from "../client";
import { quotes } from "../schema";

export type QuoteRow = typeof quotes.$inferSelect;

export interface QuoteInsert {
  messageId: string;
  /** the only citable target (ANCHOR invariant 2) */
  passageId: string;
  /** optional provenance, never the citation */
  knuId?: string | null;
  quote: string;
  verified: number;
  /** json locators copied from the passage row, never from the model */
  locatorsJson: string;
}

/** Persist one row per quote attached to an assistant message. */
export function insertQuotes(handle: DbHandle, rows: QuoteInsert[]): void {
  if (rows.length === 0) return;
  handle.db
    .insert(quotes)
    .values(rows.map((row) => ({ id: `q_${nanoid(12)}`, knuId: null, ...row })))
    .run();
}

export function quotesForMessage(handle: DbHandle, messageId: string): QuoteRow[] {
  return handle.db.select().from(quotes).where(eq(quotes.messageId, messageId)).all();
}
