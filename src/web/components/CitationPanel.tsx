import { Dialog } from "radix-ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type PassageDetail } from "../api";
import { citationPlace } from "../citations";
import { locateQuote } from "../highlight";

export interface CitationChip {
  passageId: string;
  mentor: string;
  quote: string;
  sourceTitle: string | null;
  kind?: string | null;
  locators: { page: number; lineFrom: number; lineTo: number }[];
}

interface RelatedKnu {
  id: string;
  fact: string;
  summary: string | null;
}

/**
 * Citation side panel (docs/10): a Radix dialog sheet (focus-trapped,
 * Escape-closable, keyboard operated) showing the stored passage with the
 * verified quote highlighted, source meta, and an "open related KNUs"
 * link. Passages are the only citable evidence, so the text always comes
 * from GET /api/passages/:id; KNUs render as derived context, not quotes.
 */
export function CitationPanel(props: {
  citation: CitationChip;
  onClose: () => void;
}) {
  const { citation, onClose } = props;
  const [passage, setPassage] = useState<PassageDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [knus, setKnus] = useState<RelatedKnu[] | null>(null);
  const [knusOpen, setKnusOpen] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let cancelled = false;
    setPassage(null);
    setFailed(false);
    setKnus(null);
    setKnusOpen(false);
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

  const loadKnus = useCallback(() => {
    setKnusOpen(true);
    if (knus !== null) return;
    api
      .passageKnus(citation.passageId)
      .then((body) => setKnus(body.knus))
      .catch(() => setKnus([]));
  }, [citation.passageId, knus]);

  const span = useMemo(
    () => (passage ? locateQuote(passage.text, citation.quote) : null),
    [passage, citation.quote],
  );

  const meta = passage ?? {
    mentorName: citation.mentor,
    sourceTitle: citation.sourceTitle,
    kind: citation.kind ?? null,
    pageFrom: citation.locators[0]?.page ?? null,
    lineFrom: citation.locators[0]?.lineFrom ?? null,
    lineTo: citation.locators[0]?.lineTo ?? null,
    nodePath: null as string | null,
  };

  const place =
    meta.pageFrom !== null && meta.lineFrom !== null
      ? citationPlace({
          kind: meta.kind,
          locators: [
            {
              page: meta.pageFrom,
              lineFrom: meta.lineFrom,
              lineTo: meta.lineTo ?? meta.lineFrom,
            },
          ],
        })
      : citationPlace(citation);

  const highlightRef = useRef<HTMLElement>(null);
  useEffect(() => {
    highlightRef.current?.scrollIntoView({ block: "center" });
  }, [span]);

  return (
    <Dialog.Root open onOpenChange={(open) => {
      if (!open) onClose();
    }}>
      <Dialog.Portal>
        <Dialog.Overlay className="mentor-overlay fixed inset-0 z-10 bg-black/50" />
        <Dialog.Content
          data-testid="citation-panel"
          aria-describedby={undefined}
          className="mentor-panel fixed right-0 top-0 z-20 flex h-full w-[26rem] max-w-full flex-col border-l border-line bg-panel shadow-2xl focus:outline-none"
        >
          <div className="flex items-start justify-between gap-2 border-b border-line px-5 py-4">
            <div>
              <Dialog.Title className="text-sm font-medium text-ink">
                {meta.mentorName || "Passage"}
              </Dialog.Title>
              {meta.sourceTitle && (
                <p className="mt-1 text-xs text-muted">{meta.sourceTitle}</p>
              )}
              {place && <p className="text-xs text-accent">{place}</p>}
            </div>
            <Dialog.Close
              ref={closeButtonRef}
              data-testid="citation-panel-close"
              aria-label="Close citation panel"
              className="rounded-lg border border-line px-2 py-1 text-xs text-muted hover:text-ink focus-visible:outline focus-visible:outline-accent"
            >
              close
            </Dialog.Close>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {failed && (
              <p className="text-sm text-red-400" data-testid="citation-panel-error">
                This passage is no longer in the index.
              </p>
            )}
            {!failed && passage === null && (
              <p className="text-sm text-faint">loading passage...</p>
            )}
            {passage !== null && (
              <>
                <p
                  className="whitespace-pre-wrap font-serif text-sm leading-6 text-ink"
                  data-testid="citation-passage"
                >
                  {span ? (
                    <>
                      {passage.text.slice(0, span.start)}
                      <mark
                        ref={highlightRef}
                        data-testid="citation-highlight"
                        className="rounded-sm bg-accent/25 text-ink"
                      >
                        {passage.text.slice(span.start, span.end)}
                      </mark>
                      {passage.text.slice(span.end)}
                    </>
                  ) : (
                    passage.text
                  )}
                </p>
                <blockquote
                  data-testid="citation-quote"
                  className="mt-4 border-l-2 border-accent/60 pl-3 font-serif text-sm leading-6 text-muted"
                >
                  <span className="mr-1 text-xs uppercase tracking-wide text-faint">
                    verbatim
                  </span>
                  {citation.quote}
                </blockquote>

                <button
                  type="button"
                  data-testid="citation-knus"
                  onClick={loadKnus}
                  aria-expanded={knusOpen}
                  className="mt-4 text-xs text-accent underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-accent"
                >
                  {knusOpen ? "hide related KNUs" : "open related KNUs"}
                </button>
                {knusOpen && (
                  <ul
                    data-testid="citation-knu-list"
                    className="mt-2 flex flex-col gap-2 border-t border-line pt-2"
                  >
                    {knus === null && <li className="text-xs text-faint">loading...</li>}
                    {knus !== null && knus.length === 0 && (
                      <li className="text-xs text-faint">no linked knowledge units</li>
                    )}
                    {knus !== null &&
                      knus.map((knu) => (
                        <li
                          key={knu.id}
                          data-testid="citation-knu"
                          className="rounded-lg border border-line bg-surface px-3 py-2 text-xs leading-5 text-muted"
                        >
                          {knu.fact}
                          {knu.summary && <span className="block text-faint">{knu.summary}</span>}
                        </li>
                      ))}
                  </ul>
                )}
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
