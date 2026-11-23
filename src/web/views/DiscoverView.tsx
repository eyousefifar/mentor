import { DefaultChatTransport } from "ai";
import { useChat } from "@ai-sdk/react";
import { Dialog } from "radix-ui";
import { SendHorizontal, Square } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { DiscoverTraceData, MentorUIMessage } from "../../chat/ui-message";
import { citationLabel, linkifyCitations, passageIdFromCiteClick } from "../citations";
import { CitationPanel, type CitationChip } from "../components/CitationPanel";
import { Markdown } from "../components/Markdown";
import { api, type ThinkingView } from "../api";

function chipOf(part: Extract<MentorUIMessage["parts"][number], { type: "data-citation" }>): CitationChip {
  return {
    passageId: part.data.passageId,
    mentor: part.data.mentor,
    quote: part.data.quote,
    sourceTitle: part.data.sourceTitle,
    kind: part.data.kind,
    locators: part.data.locators,
  };
}

function readAssistant(body: string): MentorUIMessage {
  let id = `m_open_${Date.now()}`;
  let text = "";
  const parts: MentorUIMessage["parts"] = [];
  for (const event of body.split("\n\n")) {
    const line = event.split("\n").find((entry) => entry.startsWith("data: "));
    if (!line) continue;
    let chunk: { type?: string; messageId?: string; delta?: string; data?: unknown };
    try {
      chunk = JSON.parse(line.slice("data: ".length)) as typeof chunk;
    } catch {
      continue;
    }
    if (chunk.type === "start" && typeof chunk.messageId === "string") id = chunk.messageId;
    if (chunk.type === "text-delta" && typeof chunk.delta === "string") text += chunk.delta;
    if (chunk.type === "data-citation" || chunk.type === "data-stage" || chunk.type === "data-discover") {
      parts.push({ type: chunk.type, data: chunk.data } as MentorUIMessage["parts"][number]);
    }
  }
  return { id, role: "assistant", parts: [{ type: "text", text }, ...parts] };
}

type DiscoverLanguage = "en" | "fa";

function LanguageToggle({
  language,
  onChange,
}: {
  language: DiscoverLanguage;
  onChange: (language: DiscoverLanguage) => void;
}) {
  const item = (active: boolean) =>
    `rounded-md px-2.5 py-1 ${active ? "bg-accent text-surface" : "text-muted hover:text-ink"} focus-visible:outline focus-visible:outline-accent`;
  return (
    <div
      className="inline-flex w-fit items-center rounded-lg border border-line bg-raised p-0.5 text-xs"
      role="group"
      aria-label="Conversation language"
    >
      <button
        type="button"
        data-testid="discover-lang-en"
        aria-pressed={language === "en"}
        onClick={() => onChange("en")}
        className={item(language === "en")}
      >
        English
      </button>
      <button
        type="button"
        data-testid="discover-lang-fa"
        aria-pressed={language === "fa"}
        onClick={() => onChange("fa")}
        className={item(language === "fa")}
      >
        فارسی
      </button>
    </div>
  );
}

function localAssistant(text: string): MentorUIMessage {
  return {
    id: `local_${Date.now()}`,
    role: "assistant",
    parts: [{ type: "text", text }],
  };
}

/**
 * Discover (docs/10): pick one current knowledge unit, then a conversation
 * that helps you land it. The opening turn is the agent's, not a fake user line.
 */
export function DiscoverView() {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [thinking, setThinking] = useState<ThinkingView | null>(null);
  const [language, setLanguage] = useState<DiscoverLanguage>("en");

  if (!sessionId || !thinking) {
    return (
      <ThinkingPicker
        language={language}
        onLanguage={setLanguage}
        onChoose={(nextSession, nextThinking) => {
          setSessionId(nextSession);
          setThinking(nextThinking);
        }}
      />
    );
  }

  return (
    <DiscoverThread
      key={sessionId}
      sessionId={sessionId}
      thinking={thinking}
      language={language}
      onLanguage={setLanguage}
      onBack={() => {
        setSessionId(null);
        setThinking(null);
      }}
    />
  );
}

function ThinkingPicker({
  language,
  onLanguage,
  onChoose,
}: {
  language: DiscoverLanguage;
  onLanguage: (language: DiscoverLanguage) => void;
  onChoose: (sessionId: string, thinking: ThinkingView) => void;
}) {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<ThinkingView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const handle = setTimeout(() => {
      void api
        .listThinkings(query)
        .then((thinkings) => {
          if (!cancelled) setRows(thinkings);
        })
        .catch((reason: unknown) => {
          if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [query]);

  const groups = new Map<string, ThinkingView[]>();
  for (const row of rows ?? []) {
    const list = groups.get(row.mentorName) ?? [];
    list.push(row);
    groups.set(row.mentorName, list);
  }

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-line px-6 py-4">
        <h1 className="text-sm font-medium text-ink">Discover</h1>
        <p className="mt-1 text-xs text-faint">
          Pick one thinking from your sources. The conversation helps you land it in your own words.
        </p>
        <div className="mt-3">
          <LanguageToggle language={language} onChange={onLanguage} />
        </div>
        <label className="mt-3 block text-xs text-muted" htmlFor="discover-search">
          Search thinkings
          <input
            id="discover-search"
            data-testid="discover-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Mentor, source, or words from the thinking"
            className="mt-1 w-full rounded-lg border border-line bg-raised px-3 py-2 text-sm text-ink placeholder:text-faint focus-visible:border-accent focus-visible:outline-none"
          />
        </label>
      </div>
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {error && <p className="text-sm text-red-400">{error}</p>}
        {rows && rows.length === 0 && (
          <p data-testid="discover-empty" className="text-sm text-muted">
            No thinkings yet.{" "}
            <a href="#/sources" className="text-accent">
              Add a source
            </a>{" "}
            first.
          </p>
        )}
        {[...groups.entries()].map(([mentor, thinkings]) => (
          <section key={mentor} className="mb-6">
            <h2 className="mb-2 text-xs tracking-wide text-faint">{mentor}</h2>
            <ul className="flex flex-col gap-2">
              {thinkings.map((row) => (
                <li
                  key={row.id}
                  data-testid="discover-thinking"
                  className="rounded-lg border border-line bg-raised px-4 py-3"
                >
                  <p className="text-sm text-ink">{row.fact}</p>
                  <p className="mt-1 text-xs text-faint">
                    {row.mentorName}
                    {row.sourceTitle ? ` · ${row.sourceTitle}` : ""}
                  </p>
                  <button
                    type="button"
                    data-testid="discover-choose"
                    disabled={busyId !== null}
                    onClick={() => {
                      setBusyId(row.id);
                      void api
                        .createDiscoverSession(row.id)
                        .then((created) => onChoose(created.id, row))
                        .catch((reason: unknown) => {
                          setError(reason instanceof Error ? reason.message : String(reason));
                          setBusyId(null);
                        });
                    }}
                    className="mt-2 rounded-lg bg-accent px-3 py-1 text-xs font-medium text-surface hover:opacity-90 disabled:opacity-50 focus-visible:outline focus-visible:outline-accent"
                  >
                    Work this
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function DiscoverThread({
  sessionId,
  thinking,
  language,
  onLanguage,
  onBack,
}: {
  sessionId: string;
  thinking: ThinkingView;
  language: DiscoverLanguage;
  onLanguage: (language: DiscoverLanguage) => void;
  onBack: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [prefix, setPrefix] = useState<MentorUIMessage[]>([]);
  const [extra, setExtra] = useState<MentorUIMessage[]>([]);
  const [opening, setOpening] = useState(true);
  const [closed, setClosed] = useState<"discovered" | "declined" | null>(null);
  const [panelCitation, setPanelCitation] = useState<CitationChip | null>(null);
  const [trace, setTrace] = useState<DiscoverTraceData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const showPassageRef = useRef(false);
  const languageRef = useRef(language);
  languageRef.current = language;
  const spokenRef = useRef(false);

  const transport = useMemo(
    () =>
      new DefaultChatTransport<MentorUIMessage>({
        api: "/api/chat",
        prepareSendMessagesRequest: ({ messages }) => {
          const lastUser = [...messages].reverse().find((message) => message.role === "user");
          const content = (lastUser?.parts ?? [])
            .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
            .map((part) => part.text)
            .join("\n")
            .trim();
          const showPassage = showPassageRef.current;
          showPassageRef.current = false;
          return {
            body: { sessionId, content, mode: "discover", showPassage, language: languageRef.current },
          };
        },
      }),
    [sessionId],
  );

  const chat = useChat<MentorUIMessage>({ transport });
  const { messages, sendMessage, stop, status, error } = chat;
  const streaming = opening || status === "submitted" || status === "streaming";
  const shown = [...prefix, ...messages, ...extra];

  useEffect(() => {
    if (spokenRef.current) return;
    let cancelled = false;
    const controller = new AbortController();
    setOpening(true);
    void (async () => {
      try {
        const response = await fetch(`/api/discover/sessions/${sessionId}/open`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ language }),
          signal: controller.signal,
        });
        const body = await response.text();
        if (!response.ok) throw new Error(`open failed (${response.status})`);
        if (cancelled) return;
        spokenRef.current = true;
        setPrefix([readAssistant(body)]);
      } catch (reason) {
        if (cancelled) return;
        setLoadError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        if (!cancelled) setOpening(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [sessionId, language]);

  const openCite = useCallback((event: MouseEvent, chips: CitationChip[]) => {
    const passageId = passageIdFromCiteClick(event.target);
    if (!passageId) return;
    event.preventDefault();
    const known = chips.find((chip) => chip.passageId.toLowerCase() === passageId.toLowerCase());
    setPanelCitation(
      known ?? { passageId, mentor: "", quote: "", sourceTitle: null, kind: null, locators: [] },
    );
  }, []);

  const submit = useCallback(() => {
    const content = draft.trim();
    if (content.length === 0 || streaming || closed) return;
    setDraft("");
    void sendMessage({ text: content });
  }, [closed, draft, sendMessage, streaming]);

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-line px-4 py-3" data-testid="discover-target" data-status={closed ?? "active"}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs text-faint">Thinking from</p>
            <p className="mt-1 text-sm text-ink">
              {thinking.mentorName}
              {thinking.sourceTitle ? ` · ${thinking.sourceTitle}` : ""}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <LanguageToggle language={language} onChange={onLanguage} />
            <button
              type="button"
              onClick={onBack}
              className="text-xs text-muted hover:text-ink focus-visible:outline focus-visible:outline-accent"
            >
              Choose another
            </button>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="discover-show"
            disabled={streaming || closed !== null}
            onClick={() => {
              showPassageRef.current = true;
              void api.showPassage(sessionId).then(() => sendMessage({ text: "Show me the passage." }));
            }}
            className="rounded-lg border border-line px-2 py-1 text-xs text-muted hover:text-ink disabled:opacity-50 focus-visible:outline focus-visible:outline-accent"
          >
            Show the passage
          </button>
          <button
            type="button"
            data-testid="discover-found"
            disabled={closed !== null}
            onClick={() => {
              void api.foundThinking(sessionId).then((result) => {
                setClosed("discovered");
                setExtra((current) => [...current, localAssistant(result.utterance)]);
              });
            }}
            className="rounded-lg border border-line px-2 py-1 text-xs text-muted hover:text-ink disabled:opacity-50 focus-visible:outline focus-visible:outline-accent"
          >
            I can say this
          </button>
          <button
            type="button"
            data-testid="discover-leave"
            disabled={closed !== null}
            onClick={() => {
              void api.leaveThinking(sessionId).then((result) => {
                setClosed("declined");
                setExtra((current) => [...current, localAssistant(result.utterance)]);
              });
            }}
            className="rounded-lg border border-line px-2 py-1 text-xs text-muted hover:text-ink disabled:opacity-50 focus-visible:outline focus-visible:outline-accent"
          >
            Leave this
          </button>
        </div>
      </div>

      <main aria-live="polite" data-testid="thread" className="flex flex-1 flex-col gap-4 overflow-y-auto px-6 py-6">
        {shown.map((message) => {
          if (message.role === "user") {
            const content = message.parts
              .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
              .map((part) => part.text)
              .join("");
            return (
              <div
                key={message.id}
                data-testid="msg-user"
                className="ml-auto w-fit max-w-3xl rounded-lg bg-panel px-4 py-3 text-sm text-ink"
              >
                {content}
              </div>
            );
          }
          const assistantText = message.parts
            .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
            .map((part) => part.text)
            .join("\n\n");
          const chips = message.parts
            .filter((part): part is Extract<typeof part, { type: "data-citation" }> => part.type === "data-citation")
            .map(chipOf);
          const turnTrace = message.parts.find(
            (part): part is Extract<typeof part, { type: "data-discover" }> => part.type === "data-discover",
          )?.data;
          return (
            <div key={message.id} data-testid="msg-assistant" className="max-w-3xl">
              <div onClick={(event) => openCite(event, chips)}>
                <Markdown text={linkifyCitations(assistantText, chips)} />
              </div>
              {turnTrace && (
                <button
                  type="button"
                  data-testid="discover-trace"
                  onClick={() => setTrace(turnTrace)}
                  className="mt-2 text-xs text-faint hover:text-ink focus-visible:outline focus-visible:outline-accent"
                >
                  How this was chosen
                </button>
              )}
              {chips.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {chips.map((chip, index) => (
                    <button
                      key={`${chip.passageId}-${index}`}
                      type="button"
                      data-testid="citation-chip"
                      data-passage-id={chip.passageId}
                      title={chip.quote}
                      onClick={() => setPanelCitation(chip)}
                      className="rounded-lg border border-line bg-raised px-2 py-1 text-left text-xs text-accent hover:border-accent/60 focus-visible:outline focus-visible:outline-accent"
                    >
                      {citationLabel(chip)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {(error || loadError) && (
          <p data-testid="msg-error" role="alert" className="text-sm text-red-400">
            {error?.message ?? loadError}
          </p>
        )}
      </main>

      <form
        data-testid="composer-form"
        className="border-t border-line px-6 py-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <textarea
            data-testid="composer"
            aria-label="Message"
            rows={2}
            value={draft}
            disabled={streaming || closed !== null}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            placeholder={closed ? "This thinking is closed." : "What is going on with this?"}
            className="flex-1 resize-none rounded-lg border border-line bg-raised px-4 py-3 text-sm text-ink placeholder:text-faint focus-visible:border-accent focus-visible:outline-none disabled:opacity-50"
          />
          {status === "streaming" || status === "submitted" ? (
            <button
              type="button"
              data-testid="stop"
              onClick={() => void stop()}
              className="flex items-center gap-1.5 rounded-lg border border-line px-4 py-3 text-sm text-ink focus-visible:outline focus-visible:outline-accent"
            >
              <Square size={14} aria-hidden />
              Stop
            </button>
          ) : (
            <button
              type="submit"
              data-testid="send"
              disabled={draft.trim().length === 0 || streaming || closed !== null}
              className="flex items-center gap-1.5 rounded-lg bg-accent px-4 py-3 text-sm font-medium text-surface disabled:cursor-not-allowed disabled:bg-panel disabled:text-faint focus-visible:outline focus-visible:outline-accent"
            >
              <SendHorizontal size={14} aria-hidden />
              Send
            </button>
          )}
        </div>
      </form>

      {panelCitation && <CitationPanel citation={panelCitation} onClose={() => setPanelCitation(null)} />}
      {trace && <DiscoverTraceDialog trace={trace} onClose={() => setTrace(null)} />}
    </div>
  );
}

function DiscoverTraceDialog({ trace, onClose }: { trace: DiscoverTraceData; onClose: () => void }) {
  const kept = trace.downgraded
    ? `Changed the move to ${trace.spokenMove}${trace.reason ? ` (${trace.reason})` : ""}.`
    : `Kept ${trace.spokenMove}.`;
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="mentor-overlay fixed inset-0 z-10 bg-black/50" />
        <Dialog.Content
          data-testid="discover-trace-panel"
          aria-describedby={undefined}
          className="mentor-panel fixed left-1/2 top-1/2 z-20 max-h-[80vh] w-[32rem] max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-line bg-panel p-5 shadow-2xl focus:outline-none"
        >
          <div className="flex items-start justify-between gap-3">
            <Dialog.Title className="text-sm font-medium text-ink">How this was chosen</Dialog.Title>
            <Dialog.Close
              data-testid="discover-trace-close"
              aria-label="Close trace"
              className="rounded-lg border border-line px-2 py-1 text-xs text-muted hover:text-ink focus-visible:outline focus-visible:outline-accent"
            >
              close
            </Dialog.Close>
          </div>
          <section className="mt-4">
            <h2 className="text-xs tracking-wide text-faint">Analyzer / planner</h2>
            <p className="mt-1 text-sm text-ink">
              Arousal {trace.arousal}, rupture {trace.rupture}. Account summarized: {trace.summarized ? "yes" : "no"}.
            </p>
            <p className="mt-1 text-sm text-ink">
              Phase {trace.phase}. Alliance {trace.alliance}. Proposed move {trace.proposed}.
            </p>
            <p className="mt-1 text-sm text-muted">
              Known: {trace.known.length > 0 ? trace.known.join("; ") : "nothing yet"}.
            </p>
            <p className="mt-1 text-sm text-muted">
              {trace.anchor ? `Staying with: ${trace.anchor}` : "Staying with what they just said."}
            </p>
            <p className="mt-1 text-sm text-muted">{trace.intent}</p>
            {trace.proposedPlant && (
              <p className="mt-1 text-sm text-muted">Question: {trace.proposedPlant}</p>
            )}
          </section>
          <section className="mt-4">
            <h2 className="text-xs tracking-wide text-faint">Code</h2>
            <p className="mt-1 text-sm text-ink">{kept}</p>
            <p className="mt-1 text-sm text-muted">
              {trace.plant ? `Question kept: ${trace.plant}` : "Question dropped."}
            </p>
            <p className="mt-1 text-sm text-muted">Quote {trace.quoteAllowed ? "allowed" : "not allowed"}.</p>
          </section>
          <section className="mt-4">
            <h2 className="text-xs tracking-wide text-faint">Conversationist</h2>
            <p className="mt-1 text-sm text-ink">{trace.tried}</p>
            <p className="mt-1 text-sm text-muted">
              {trace.replaced
                ? `Replaced (${trace.gate ?? "gate"})${trace.usedPlant ? " with the planner's question" : ""}.`
                : "Spoken as written."}
            </p>
          </section>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
