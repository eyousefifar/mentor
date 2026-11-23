import { DefaultChatTransport } from "ai";
import { useChat } from "@ai-sdk/react";
import { SendHorizontal, Square } from "lucide-react";
import { motion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { MentorUIMessage } from "../../chat/ui-message";
import { citationLabel, linkifyCitations, passageIdFromCiteClick } from "../citations";
import { CitationPanel, type CitationChip } from "../components/CitationPanel";
import { Markdown } from "../components/Markdown";

const MESSAGE_ENTER = { opacity: 0, y: 6 } as const;
const MESSAGE_ENTER_TRANSITION = { duration: 0.18, ease: "easeOut" } as const;

const MODES = [
  { id: "advice", label: "Advice" },
  { id: "assess", label: "Assess" },
  { id: "review", label: "Review" },
] as const;

type ModeId = (typeof MODES)[number]["id"];

const EXAMPLES = [
  "I must decide on my work plan today, and my patience with the team is gone.",
  "A stakeholder keeps blocking me; how do I respond without escalating?",
  "I avoid hard conversations with my manager and it is costing me.",
];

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

/**
 * Chat surface (docs/10 screen 1): useChat over the advisor UI-message
 * stream, mode switcher, stage line while researching, citation chips that
 * open the passage side panel. Session creation is lazy (first send) and the
 * session closes on pagehide so the memory pipeline runs (docs/05).
 */
export function ChatView() {
  const [mode, setMode] = useState<ModeId>("advice");
  const [draft, setDraft] = useState("");
  const [panelCitation, setPanelCitation] = useState<CitationChip | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  // the transport closure reads the ref, so mode changes apply to the next send
  const modeRef = useRef<ModeId>("advice");

  const transport = useMemo(
    () =>
      new DefaultChatTransport<MentorUIMessage>({
        api: "/api/chat",
        prepareSendMessagesRequest: async ({ messages }) => {
          let sessionId = sessionIdRef.current;
          if (!sessionId) {
            const response = await fetch("/api/sessions", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ mode: modeRef.current }),
            });
            if (!response.ok) throw new Error(`session failed (${response.status})`);
            sessionId = ((await response.json()) as { id: string }).id;
            sessionIdRef.current = sessionId;
          }
          const lastUser = [...messages].reverse().find((message) => message.role === "user");
          const content = (lastUser?.parts ?? [])
            .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
            .map((part) => part.text)
            .join("\n")
            .trim();
          return { body: { sessionId, content, mode: modeRef.current } };
        },
      }),
    [],
  );

  const chat = useChat<MentorUIMessage>({ transport });
  const { messages, sendMessage, stop, regenerate, clearError, status, error } = chat;
  const streaming = status === "submitted" || status === "streaming";

  // docs/05: session close runs Extract->Decide->Ops over a wider tail; the
  // ref keeps the listener stable across sessions.
  useEffect(() => {
    const closeSession = () => {
      const sessionId = sessionIdRef.current;
      if (!sessionId) return;
      void fetch(`/api/sessions/${sessionId}/close`, { method: "POST", keepalive: true }).catch(
        () => {},
      );
      sessionIdRef.current = null;
    };
    window.addEventListener("pagehide", closeSession);
    return () => window.removeEventListener("pagehide", closeSession);
  }, []);

  const selectMode = useCallback((next: ModeId) => {
    setMode(next);
    modeRef.current = next;
  }, []);

  const openCite = useCallback((event: MouseEvent, chips: CitationChip[]) => {
    const passageId = passageIdFromCiteClick(event.target);
    if (!passageId) return;
    event.preventDefault();
    const known = chips.find((chip) => chip.passageId.toLowerCase() === passageId.toLowerCase());
    setPanelCitation(
      known ?? {
        passageId,
        mentor: "",
        quote: "",
        sourceTitle: null,
        kind: null,
        locators: [],
      },
    );
  }, []);

  const submit = useCallback(() => {
    const content = draft.trim();
    if (content.length === 0 || streaming) return;
    setDraft("");
    void sendMessage({ text: content });
  }, [draft, streaming, sendMessage]);

  const lastMessage = messages[messages.length - 1];
  const parts = lastMessage?.role === "assistant" ? lastMessage.parts : [];
  const stages = parts.filter((part): part is Extract<typeof part, { type: "data-stage" }> =>
    part.type === "data-stage",
  );
  const lastStage = stages[stages.length - 1]?.data;
  const coverageMode = lastStage?.stage === "done" ? lastStage.mode : undefined;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-line px-4 py-2">
        <div className="flex items-center gap-1" role="tablist" aria-label="Session mode">
          {MODES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={mode === entry.id}
              data-testid={`mode-${entry.id}`}
              onClick={() => selectMode(entry.id)}
              className={`rounded-lg px-3 py-1 text-xs transition-colors focus-visible:outline focus-visible:outline-accent ${
                mode === entry.id ? "bg-panel text-accent" : "text-muted hover:bg-raised hover:text-ink"
              }`}
            >
              {entry.label}
            </button>
          ))}
        </div>
        {coverageMode && coverageMode !== "grounded" && (
          <span
            data-testid="coverage-mode"
            className="rounded border border-line px-2 py-0.5 text-xs text-muted"
          >
            {coverageMode}: corpus does not cover this fully
          </span>
        )}
      </div>

      <main
        aria-live="polite"
        data-testid="thread"
        className="flex flex-1 flex-col gap-4 overflow-y-auto px-6 py-6"
      >
        {messages.length === 0 && (
          <div className="mx-auto my-auto max-w-xl text-center">
            <p className="text-lg text-ink">Ask your mentors.</p>
            <p className="mt-2 text-sm text-faint">
              Ingest their books, speeches, and notes, then bring a situation. Answers cite page
              and line.
            </p>
            <div className="mt-6 flex flex-col gap-2">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  data-testid="example-prompt"
                  onClick={() => setDraft(example)}
                  className="rounded-lg border border-line bg-raised px-4 py-2 text-left text-sm text-muted hover:border-accent/60 hover:text-ink focus-visible:outline focus-visible:outline-accent"
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((message) => {
          if (message.role === "user") {
            const content = message.parts
              .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
              .map((part) => part.text)
              .join("");
            return (
              <motion.div
                key={message.id}
                data-testid="msg-user"
                initial={MESSAGE_ENTER}
                animate={{ opacity: 1, y: 0 }}
                transition={MESSAGE_ENTER_TRANSITION}
                className="ml-auto w-fit max-w-3xl rounded-lg bg-panel px-4 py-3 text-sm text-ink"
              >
                {content}
              </motion.div>
            );
          }

          const assistantParts = message.parts;
          // text parts are prose segments; the server persists them joined
          // with a blank line, so render must too (else "text.### Heading"
          // glues together and markdown never sees the heading)
          const assistantText = assistantParts
            .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
            .map((part) => part.text)
            .join("\n\n");
          const assistantCitations = assistantParts.filter(
            (part): part is Extract<typeof part, { type: "data-citation" }> =>
              part.type === "data-citation",
          );
          const chips = assistantCitations.map(chipOf);
          const assistantStages = assistantParts.filter(
            (part): part is Extract<typeof part, { type: "data-stage" }> =>
              part.type === "data-stage",
          );
          const assistantStage = assistantStages[assistantStages.length - 1]?.data;
          const isActive = streaming && message.id === lastMessage?.id;
          const stageLine =
            isActive && assistantStage && assistantStage.stage !== "done"
              ? assistantStage.label
              : null;

          return (
            <motion.div
              key={message.id}
              data-testid="msg-assistant"
              initial={MESSAGE_ENTER}
              animate={{ opacity: 1, y: 0 }}
              transition={MESSAGE_ENTER_TRANSITION}
              className="max-w-3xl"
            >
              {stageLine && (
                <p data-testid="stage-line" className="mb-2 text-xs text-accent/90">
                  {stageLine}...
                </p>
              )}
              {/* docs/10: markdown renders progressively (marked + DOMPurify).
                  Addresses inside the prose open the same passage panel as the chips. */}
              <div onClick={(event) => openCite(event, chips)}>
                <Markdown text={linkifyCitations(assistantText, chips)} />
              </div>
              {isActive && assistantText.length === 0 && !stageLine && (
                <p className="mt-2 text-xs text-faint">working...</p>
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
            </motion.div>
          );
        })}

        {error && (
          <div
            data-testid="msg-error"
            role="alert"
            className="max-w-3xl rounded-lg border border-red-900/60 bg-raised px-4 py-3 text-sm text-red-400"
          >
            <p>{error.message}</p>
            <button
              type="button"
              data-testid="msg-error-retry"
              onClick={() => {
                clearError();
                void regenerate();
              }}
              className="mt-2 rounded-lg border border-line px-2 py-1 text-xs text-ink hover:border-accent/60 focus-visible:outline focus-visible:outline-accent"
            >
              retry
            </button>
          </div>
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
            disabled={streaming}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            placeholder="Describe the situation..."
            className="flex-1 resize-none rounded-lg border border-line bg-raised px-4 py-3 text-sm text-ink placeholder:text-faint focus-visible:border-accent focus-visible:outline-none disabled:opacity-50"
          />
          {streaming ? (
            <button
              type="button"
              data-testid="stop"
              onClick={() => void stop()}
              className="flex items-center gap-1.5 rounded-lg border border-line px-4 py-3 text-sm text-ink hover:border-red-500/60 focus-visible:outline focus-visible:outline-accent"
            >
              <Square size={14} aria-hidden />
              Stop
            </button>
          ) : (
            <button
              type="submit"
              data-testid="send"
              disabled={draft.trim().length === 0}
              className="flex items-center gap-1.5 rounded-lg bg-accent px-4 py-3 text-sm font-medium text-surface transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:bg-panel disabled:text-faint focus-visible:outline focus-visible:outline-accent"
            >
              <SendHorizontal size={14} aria-hidden />
              Send
            </button>
          )}
        </div>
      </form>

      {panelCitation && (
        <CitationPanel citation={panelCitation} onClose={() => setPanelCitation(null)} />
      )}
    </div>
  );
}
