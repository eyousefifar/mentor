import { useEffect, useMemo, useRef, useState } from "react";
import { api, type PassageDetail } from "../api";
import { locateQuote } from "../highlight";

export interface CitationChip {
  passageId: string;
  mentor: string;
  quote: string;
  sourceTitle: string | null;
  locators: { page: number; lineFrom: number; lineTo: number }[];
}

/**
 * Citation side panel (docs/10): the stored passage with the verified quote
 * highlighted, source meta, keyboard close. Passages are the only citable
 * evidence, so the text always comes from GET /api/passages/:id, never from
 * the stream.
 */
export function CitationPanel(props: {
  citation: CitationChip;
  onClose: () => void;
}) {
  const { citation, onClose } = props;
  const [passage, setPassage] = useState<PassageDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let cancelled = false;
    setPassage(null);
    setFailed(false);
    api
      .passage(citation.passageId)
      .then((detail) => {
        if (!cancelled) setPassage(detail);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [citation.passageId]);

  // Escape closes; initial focus goes to the close button (focus trap start).
  useEffect(() => {
    closeButtonRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const span = useMemo(
    () => (passage ? locateQuote(passage.text, citation.quote) : null),
    [passage, citation.quote],
  );

  const meta = passage ?? {
    mentorName: citation.mentor,
    sourceTitle: citation.sourceTitle,
    pageFrom: citation.locators[0]?.page ?? null,
    lineFrom: citation.locators[0]?.lineFrom ?? null,
    lineTo: citation.locators[0]?.lineTo ?? null,
    nodePath: null as string | null,
  };

  const locator =
    meta.pageFrom !== null
      ? `p.${meta.pageFrom} L${meta.lineFrom ?? "?"}${
          meta.lineTo !== null && meta.lineTo !== meta.lineFrom
            ? `-${meta.lineTo}`
            : ""
        }`
      : null;

  return (
    <aside
      data-testid="citation-panel"
      aria-label={`Cited passage from ${citation.mentor}`}
      className="fixed right-0 top-0 z-20 flex h-full w-[26rem] max-w-full flex-col border-l border-line bg-panel shadow-2xl"
    >
      <div className="flex items-start justify-between gap-2 border-b border-line px-5 py-4">
        <div>
          <h2 className="text-sm font-medium text-ink">
            {meta.mentorName ?? "Passage"}
            {locator && (
              <span className="ml-2 text-xs text-accent">{locator}</span>
            )}
          </h2>
          {meta.sourceTitle && (
            <p className="mt-1 text-xs text-muted">{meta.sourceTitle}</p>
          )}
          {meta.nodePath && <p className="text-xs text-faint">{meta.nodePath}</p>}
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          data-testid="citation-panel-close"
          aria-label="Close citation panel"
          onClick={onClose}
          className="rounded-lg border border-line px-2 py-1 text-xs text-muted hover:text-ink focus-visible:outline focus-visible:outline-accent"
        >
          close
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4">
        {failed && (
          <p className="text-sm text-red-400" data-testid="citation-panel-error">
            passage unavailable ({citation.passageId})
          </p>
        )}
        {!failed && passage === null && (
          <p className="text-sm text-faint">loading passage...</p>
        )}
        {passage !== null && (
          <>
            {span ? (
              <p
                className="font-serif text-sm leading-6 text-ink whitespace-pre-wrap"
                data-testid="citation-passage"
              >
                {passage.text.slice(0, span.start)}
                <mark
                  data-testid="citation-highlight"
                  className="bg-accent/25 text-ink rounded-sm"
                >
                  {passage.text.slice(span.start, span.end)}
                </mark>
                {passage.text.slice(span.end)}
              </p>
            ) : (
              <p
                className="font-serif text-sm leading-6 text-ink whitespace-pre-wrap"
                data-testid="citation-passage"
              >
                {passage.text}
              </p>
            )}
            <blockquote
              data-testid="citation-quote"
              className="mt-4 border-l-2 border-accent/60 pl-3 font-serif text-sm leading-6 text-muted"
            >
              <span className="mr-1 text-xs uppercase tracking-wide text-faint">
                verbatim
              </span>
              {citation.quote}
            </blockquote>
          </>
        )}
      </div>
    </aside>
  );
}
