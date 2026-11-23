/**
 * User-facing citation addresses. Passage and source ids stay in the data
 * attributes the panel needs. The visible label is the mentor, the source
 * title, and the line or page from the passage row.
 */

export interface CiteLocator {
  page: number;
  lineFrom: number;
  lineTo: number;
}

export interface CiteRef {
  passageId: string;
  mentor?: string | null;
  sourceTitle?: string | null;
  kind?: string | null;
  locators?: CiteLocator[];
  quote?: string;
}

const PASSAGE_ID = "p_[0-9a-f]{8,64}";
const SOURCE_ID = "s_[A-Za-z0-9_-]{8,}";

/** Where in the source this passage sits. Page 1 of a note is the file itself. */
export function citationPlace(input: {
  kind?: string | null;
  locators?: CiteLocator[];
  lineFrom?: number | null;
  lineTo?: number | null;
}): string | null {
  const locators = input.locators ?? [];
  const first = locators[0];
  const lineFrom = first?.lineFrom ?? input.lineFrom ?? null;
  const lineTo = first?.lineTo ?? input.lineTo ?? lineFrom;
  const page = first?.page ?? null;
  const lastPage = locators.length > 1 ? (locators[locators.length - 1]?.page ?? page) : page;
  const lines =
    lineFrom == null
      ? null
      : lineTo != null && lineTo !== lineFrom
        ? `lines ${lineFrom}–${lineTo}`
        : `line ${lineFrom}`;
  const showPage =
    input.kind === "pdf" ||
    (page != null && page > 1) ||
    (lastPage != null && lastPage > 1);
  const pages =
    showPage && page != null
      ? lastPage != null && lastPage !== page
        ? `pp. ${page}–${lastPage}`
        : `p. ${page}`
      : null;
  const place = [pages, lines].filter((part) => part != null && part.length > 0).join(", ");
  return place.length > 0 ? place : null;
}

/** Readable address. Never includes a passage id or a source id. */
export function citationLabel(input: {
  mentor?: string | null;
  sourceTitle?: string | null;
  kind?: string | null;
  locators?: CiteLocator[];
  lineFrom?: number | null;
  lineTo?: number | null;
}): string {
  const place = citationPlace(input);
  const mentor = input.mentor?.trim() || null;
  const title = input.sourceTitle?.trim() || null;
  const bits = [mentor, title && title !== mentor ? title : null, place].filter(
    (bit): bit is string => bit != null && bit.length > 0,
  );
  if (bits.length > 0) return bits.join(" · ");
  return place ?? "source";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function anchor(passageId: string, label: string): string {
  const id = escapeHtml(passageId);
  const text = escapeHtml(label);
  return `<a href="#cite/${id}" data-testid="citation-ref" data-passage-id="${id}" aria-label="Open ${text}">${text}</a>`;
}

function isMachineSourceId(token: string): boolean {
  if (!/^s_[A-Za-z0-9_-]{8,}$/.test(token)) return false;
  const body = token.slice(2);
  const hasDigit = /[0-9]/.test(body);
  const hasUpper = /[A-Z]/.test(body);
  const hasLower = /[a-z]/.test(body);
  return hasDigit || (hasUpper && hasLower);
}

/**
 * Turn model-copied ids into passage links.
 * Handles `[[cite:p_…]]`, `(p_… | s_… | L81-85)`, and a copied CANDIDATE header.
 * Locators on a known ref win over the line numbers the model wrote.
 */
export function linkifyCitations(text: string, refs: CiteRef[]): string {
  const byId = new Map(refs.map((ref) => [ref.passageId.toLowerCase(), ref]));
  const labelFor = (id: string, lineFrom?: string, lineTo?: string): string => {
    const ref = byId.get(id.toLowerCase());
    if (ref) return citationLabel(ref);
    const from = lineFrom != null ? Number(lineFrom) : null;
    const to = lineTo != null ? Number(lineTo) : from;
    return citationLabel({
      lineFrom: from != null && Number.isFinite(from) ? from : null,
      lineTo: to != null && Number.isFinite(to) ? to : null,
    });
  };
  const linked = (id: string, from?: string, to?: string) => anchor(id, labelFor(id, from, to));

  let next = text.replace(
    new RegExp(`\\[\\[cite:(${PASSAGE_ID})\\]\\]`, "gi"),
    (_match, id: string) => linked(id),
  );
  next = next.replace(
    new RegExp(
      `\\(\\s*(${PASSAGE_ID})\\s*\\|\\s*${SOURCE_ID}\\s*\\|\\s*(?:page\\s+\\d+\\s+)?L(\\d+)(?:\\s*[-–]\\s*(\\d+))?\\s*\\)`,
      "gi",
    ),
    (_match, id: string, from: string, to?: string) => linked(id, from, to),
  );
  next = next.replace(
    new RegExp(
      `(${PASSAGE_ID})\\s*\\|\\s*${SOURCE_ID}\\s*\\|\\s*(?:page\\s+\\d+\\s+)?L(\\d+)(?:\\s*[-–]\\s*(\\d+))?`,
      "gi",
    ),
    (_match, id: string, from: string, to?: string) => linked(id, from, to),
  );
  next = next.replace(
    new RegExp(`CANDIDATE\\s+(${PASSAGE_ID})\\s*\\|\\s*source\\s+${SOURCE_ID}[^\\n]*`, "gi"),
    (_match, id: string) => linked(id),
  );
  next = next.replace(
    new RegExp(`(?<!#cite/)(?<!data-passage-id=")(${PASSAGE_ID})`, "gi"),
    (_match, id: string) => linked(id),
  );
  next = next.replace(new RegExp(`\\b${SOURCE_ID}\\b`, "g"), (token) =>
    isMachineSourceId(token) ? "" : token,
  );
  return next;
}

/** Passage id carried by an in-answer address link, if this click hit one. */
export function passageIdFromCiteClick(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  const anchor = target.closest("a");
  if (!anchor) return null;
  const href = anchor.getAttribute("href") ?? "";
  const match = /^#cite\/(p_[0-9a-f]{8,64})$/i.exec(href);
  return match?.[1] ?? null;
}
