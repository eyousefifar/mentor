import { eq } from "drizzle-orm";
import { advise } from "../../chat/advise";
import { createSession } from "../../chat/store";
import type { CitationData } from "../../chat/ui-message";
import { normalizeForMatch } from "../../chunker/normalize";
import { locatorsOf, type QuotablePassage } from "../../agent/quotes";
import { passages, quotes } from "../../db/schema";
import type { DbHandle } from "../../db/client";
import { MOCK_FAKE_QUOTE } from "../../agent/mock-scripting";
import type { EvalScores } from "../record";

/**
 * Citation validity suite (docs/08 "the product's spine"): runs the full
 * production advisor flow over fixture questions, then re-checks every
 * citation the product emitted the way the UI would consume it:
 *
 *  - every `citation` data part quotes its OWN passage as a normalized
 *    exact substring, with locators identical to the passage row;
 *  - every quote-shaped span in the rendered prose is a normalized exact
 *    substring of some current passage (no fabricated quote text anywhere);
 *  - the quotes table receipt rows re-verify against their passages;
 *  - the scripted fake quote never reaches prose or citations.
 *
 * validity = valid / total over emitted citations + prose spans; the gate
 * is >= 0.95 (eval.config.json).
 */

export interface AnswerArtifact {
  question: string;
  sessionMode: "advice" | "assess" | "review";
  answerJson: Record<string, unknown>;
  prose: string;
  citations: CitationData[];
  messageId: string | null;
}

export interface CitationInvalid {
  question: string;
  kind: "citation_part" | "prose_span" | "quotes_row" | "locators";
  detail: string;
}

export interface CitationScores extends EvalScores {
  suite: "citation_validity";
  answers: number;
  emittedCitations: number;
  proseSpans: number;
  quotesRows: number;
  /** every persisted quotes receipt row re-verifies against its passage */
  quotesRowsValid: boolean;
  total: number;
  valid: number;
  validity: number;
  fakeQuoteLeaked: boolean;
  invalid: CitationInvalid[];
}

interface CollectedChunk {
  type: string;
  data?: unknown;
  delta?: string;
  id?: string;
}

/** Sink that records citation parts and assembles the streamed prose. */
class CollectingSink {
  citations: CitationData[] = [];
  private textById = new Map<string, string>();
  private order: string[] = [];

  write(chunk: CollectedChunk): void {
    if (chunk.type === "data-citation" && chunk.data) {
      this.citations.push(chunk.data as CitationData);
      return;
    }
    if (chunk.type === "text-start" && typeof chunk.id === "string") {
      this.textById.set(chunk.id, "");
      this.order.push(chunk.id);
      return;
    }
    if (chunk.type === "text-delta" && typeof chunk.id === "string") {
      const current = this.textById.get(chunk.id) ?? "";
      this.textById.set(chunk.id, current + (chunk.delta ?? ""));
    }
  }

  prose(): string {
    return this.order.map((id) => this.textById.get(id) ?? "").join("\n\n");
  }
}

/** Quote-shaped spans in rendered prose (straight or curly double quotes). */
export function proseQuoteSpans(prose: string): string[] {
  const spans: string[] = [];
  for (const match of prose.matchAll(/"([^"\n]{20,400})"/g)) spans.push(match[1]);
  for (const match of prose.matchAll(/“([^”\n]{20,400})”/g)) spans.push(match[1]);
  return spans;
}

function passageToQuotable(row: typeof passages.$inferSelect): QuotablePassage {
  return {
    passageId: row.id,
    sourceId: row.sourceId,
    sourceTitle: null,
    mentorName: "",
    kind: "",
    nodePath: row.nodePath,
    pageFrom: row.pageFrom,
    lineFrom: row.lineFrom,
    pageTo: row.pageTo,
    lineTo: row.lineTo,
    text: row.text,
  };
}

export async function runCitationSuite(
  handle: DbHandle,
  questions: { question: string; sessionMode: "advice" | "assess" | "review" }[],
): Promise<{ scores: CitationScores; artifacts: AnswerArtifact[] }> {
  const invalid: CitationInvalid[] = [];
  const artifacts: AnswerArtifact[] = [];
  let emittedCitations = 0;
  let validCitations = 0;
  let proseSpans = 0;
  let validSpans = 0;
  let quotesRows = 0;
  let validQuoteRows = 0;
  let fakeQuoteLeaked = false;

  const allCurrent = handle.db
    .select()
    .from(passages)
    .where(eq(passages.isCurrent, 1))
    .all()
    .map(passageToQuotable);
  const anyPassageContains = (quote: string): boolean => {
    const needle = normalizeForMatch(quote);
    return allCurrent.some((passage) => normalizeForMatch(passage.text).includes(needle));
  };

  for (const entry of questions) {
    const session = createSession(handle, { mode: entry.sessionMode });
    const sink = new CollectingSink();
    const result = await advise(handle, {
      sessionId: session.id,
      content: entry.question,
      mode: entry.sessionMode,
      sink,
    });
    const prose = sink.prose();
    artifacts.push({
      question: entry.question,
      sessionMode: entry.sessionMode,
      answerJson: result.answerJson,
      prose,
      citations: sink.citations,
      messageId: null,
    });

    // 1) Emitted citation parts: exact quote of their own passage + row locators.
    const passageById = new Map(allCurrent.map((passage) => [passage.passageId, passage]));
    for (const citation of sink.citations) {
      emittedCitations += 1;
      if (normalizeForMatch(citation.quote) === normalizeForMatch(MOCK_FAKE_QUOTE)) {
        fakeQuoteLeaked = true;
      }
      const passage = passageById.get(citation.passageId);
      if (!passage) {
        invalid.push({
          question: entry.question,
          kind: "citation_part",
          detail: `citation references unknown passage ${citation.passageId}`,
        });
        continue;
      }
      const quoteOk = normalizeForMatch(passage.text).includes(normalizeForMatch(citation.quote));
      const locatorsOk = JSON.stringify(citation.locators) === JSON.stringify(locatorsOf(passage));
      if (quoteOk && locatorsOk) {
        validCitations += 1;
      } else {
        invalid.push({
          question: entry.question,
          kind: quoteOk ? "locators" : "citation_part",
          detail: quoteOk
            ? `locators ${JSON.stringify(citation.locators)} do not match the passage row`
            : `citation quote is not an exact substring of passage ${citation.passageId}`,
        });
      }
    }

    // 2) Prose quote spans: every quoted string must be a real passage quote.
    for (const span of proseQuoteSpans(prose)) {
      proseSpans += 1;
      if (normalizeForMatch(span) === normalizeForMatch(MOCK_FAKE_QUOTE)) fakeQuoteLeaked = true;
      if (anyPassageContains(span)) {
        validSpans += 1;
      } else {
        invalid.push({
          question: entry.question,
          kind: "prose_span",
          detail: `prose quotes text that matches no stored passage: "${span.slice(0, 60)}…"`,
        });
      }
    }
  }

  // Quotes rows are keyed by the persisted assistant message; verify all
  // rows created during this suite in one pass (fresh tmp db = eval-only).
  const allQuoteRows = handle.db.select().from(quotes).all();
  const passageById = new Map(allCurrent.map((passage) => [passage.passageId, passage]));
  for (const row of allQuoteRows) {
    quotesRows += 1;
    const passage = passageById.get(row.passageId);
    const ok =
      row.verified === 1 &&
      passage !== undefined &&
      normalizeForMatch(passage.text).includes(normalizeForMatch(row.quote));
    if (ok) validQuoteRows += 1;
    else
      invalid.push({
        question: "(quotes table)",
        kind: "quotes_row",
        detail: `quotes row ${row.id} does not re-verify against passage ${row.passageId}`,
      });
  }

  const total = emittedCitations + proseSpans;
  const valid = validCitations + validSpans;
  const validity = total === 0 ? 0 : valid / total;

  return {
    scores: {
      suite: "citation_validity",
      answers: questions.length,
      emittedCitations,
      proseSpans,
      quotesRows,
      quotesRowsValid: validQuoteRows === quotesRows,
      total,
      valid,
      validity,
      fakeQuoteLeaked,
      invalid: invalid.slice(0, 20),
    },
    artifacts,
  };
}
