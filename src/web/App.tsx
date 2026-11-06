import { useCallback, useRef, useState } from "react";

const MODES = [
  { id: "advice", label: "Advice" },
  { id: "assess", label: "Assess" },
  { id: "review", label: "Review" },
] as const;

type ModeId = (typeof MODES)[number]["id"];

interface Citation {
  passageId: string;
  mentor: string;
  quote: string;
  sourceTitle: string | null;
  locators: { page: number; lineFrom: number; lineTo: number }[];
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  citations: Citation[];
  stage: string | null;
  streaming: boolean;
}

interface PassageDetail {
  id: string;
  text: string;
  sourceTitle: string | null;
  mentorName: string | null;
  pageFrom: number | null;
  lineFrom: number | null;
  pageTo: number | null;
  lineTo: number | null;
  nodePath: string | null;
}

/**
 * Phase 4 chat surface: minimal thread + composer wired to the advisor
 * UI-message stream (docs/04). Phase 6 replaces the hand-rolled SSE
 * consumption with `useChat` and adds the full citation side panel,
 * sources/mentors manager, memory and jobs views.
 */
export default function App() {
  const [mode, setMode] = useState<ModeId>("advice");
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [panel, setPanel] = useState<PassageDetail | null>(null);
  const sessionIdRef = useRef<string | null>(null);

  const send = useCallback(async () => {
    const content = draft.trim();
    if (content.length === 0 || streaming) return;
    setDraft("");
    setStreaming(true);

    const userMessage: ChatMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      text: content,
      citations: [],
      stage: null,
      streaming: false,
    };
    const assistantId = `a_${Date.now()}`;
    const assistant: ChatMessage = {
      id: assistantId,
      role: "assistant",
      text: "",
      citations: [],
      stage: "thinking",
      streaming: true,
    };
    setMessages((prev) => [...prev, userMessage, assistant]);

    const patchAssistant = (patch: (msg: ChatMessage) => ChatMessage) => {
      setMessages((prev) =>
        prev.map((msg) => (msg.id === assistantId ? patch(msg) : msg)),
      );
    };

    try {
      if (!sessionIdRef.current) {
        const response = await fetch("/api/sessions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode }),
        });
        if (!response.ok) throw new Error(`session failed (${response.status})`);
        const body = (await response.json()) as { id: string };
        sessionIdRef.current = body.id;
      }

      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: sessionIdRef.current, content, mode }),
      });
      if (!response.ok || !response.body) throw new Error(`chat failed (${response.status})`);

      // UI-message stream over SSE: `data: {chunk}` lines.
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";
        for (const event of events) {
          const line = event.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          let chunk: unknown;
          try {
            chunk = JSON.parse(line.slice("data: ".length));
          } catch {
            continue;
          }
          const parsed = chunk as {
            type: string;
            delta?: string;
            data?: Record<string, unknown>;
            errorText?: string;
          };
          if (parsed.type === "text-delta" && typeof parsed.delta === "string") {
            patchAssistant((msg) => ({ ...msg, text: msg.text + parsed.delta, stage: null }));
          } else if (parsed.type === "data-stage" && parsed.data) {
            patchAssistant((msg) => ({
              ...msg,
              stage: parsed.data!.stage === "done" ? null : String(parsed.data!.label ?? ""),
            }));
          } else if (parsed.type === "data-citation" && parsed.data) {
            const data = parsed.data;
            const citation: Citation = {
              passageId: String(data.passageId ?? ""),
              mentor: String(data.mentor ?? ""),
              quote: String(data.quote ?? ""),
              sourceTitle: data.sourceTitle == null ? null : String(data.sourceTitle),
              locators: (data.locators as Citation["locators"]) ?? [],
            };
            patchAssistant((msg) => ({ ...msg, citations: [...msg.citations, citation] }));
          } else if (parsed.type === "error" && typeof parsed.errorText === "string") {
            patchAssistant((msg) => ({
              ...msg,
              text: `${msg.text}\n\n_Error: ${parsed.errorText}_`,
            }));
          }
        }
      }
    } catch (error) {
      patchAssistant((msg) => ({
        ...msg,
        text: `${msg.text}\n\n_Error: ${error instanceof Error ? error.message : String(error)}_`,
      }));
    } finally {
      patchAssistant((msg) => ({ ...msg, streaming: false }));
      setStreaming(false);
    }
  }, [draft, mode, streaming]);

  const openCitation = useCallback(async (passageId: string) => {
    const response = await fetch(`/api/passages/${passageId}`);
    if (!response.ok) return;
    setPanel((await response.json()) as PassageDetail);
  }, []);

  const currentStage = messages.find((msg) => msg.role === "assistant" && msg.stage)?.stage;

  return (
    <div className="flex h-screen flex-col bg-zinc-950 text-zinc-100">
      <header className="flex items-center justify-between border-b border-zinc-800 px-6 py-3">
        <h1 className="text-sm font-medium tracking-wide text-zinc-300">Mentor</h1>
        <div className="flex items-center gap-1" role="tablist" aria-label="Session mode">
          {MODES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={mode === entry.id}
              data-testid={`mode-${entry.id}`}
              onClick={() => setMode(entry.id)}
              className={`rounded px-3 py-1 text-xs transition-colors ${
                mode === entry.id
                  ? "bg-zinc-800 text-amber-400"
                  : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
              }`}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </header>

      <main
        aria-live="polite"
        data-testid="thread"
        className="flex flex-1 flex-col gap-4 overflow-y-auto px-6 py-6"
      >
        {messages.length === 0 && (
          <div className="mx-auto my-auto max-w-md text-center">
            <p className="text-lg text-zinc-400">Ask your mentors.</p>
            <p className="mt-2 text-sm text-zinc-600">
              Ingest their books, speeches, and notes, then bring a situation. Answers cite page and
              line.
            </p>
          </div>
        )}
        {messages.map((message) =>
          message.role === "user" ? (
            <div
              key={message.id}
              data-testid="msg-user"
              className="mx-auto w-full max-w-3xl self-end rounded-lg bg-zinc-900 px-4 py-3 text-sm text-zinc-200"
            >
              {message.text}
            </div>
          ) : (
            <div key={message.id} data-testid="msg-assistant" className="mx-auto w-full max-w-3xl">
              {message.stage && (
                <p data-testid="stage-line" className="mb-2 text-xs text-amber-500/80">
                  {message.stage}...
                </p>
              )}
              <div className="whitespace-pre-wrap text-sm leading-6 text-zinc-200">
                {message.text}
              </div>
              {message.citations.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {message.citations.map((citation, index) => (
                    <button
                      key={`${citation.passageId}-${index}`}
                      type="button"
                      data-testid="citation-chip"
                      data-passage-id={citation.passageId}
                      title={citation.quote}
                      onClick={() => void openCitation(citation.passageId)}
                      className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs text-amber-400 hover:border-amber-600"
                    >
                      {citation.mentor}
                      {citation.locators[0]
                        ? `, p.${citation.locators[0].page} L${citation.locators[0].lineFrom}${
                            citation.locators[0].lineTo !== citation.locators[0].lineFrom
                              ? `-${citation.locators[0].lineTo}`
                              : ""
                          }`
                        : ""}
                    </button>
                  ))}
                </div>
              )}
              {message.streaming && currentStage === null && message.text.length === 0 && (
                <p className="mt-2 text-xs text-zinc-500">working...</p>
              )}
            </div>
          ),
        )}
      </main>

      {panel && (
        <aside
          data-testid="citation-panel"
          aria-label="Cited passage"
          className="fixed right-0 top-0 z-10 flex h-full w-96 flex-col border-l border-zinc-800 bg-zinc-900 px-5 py-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-zinc-200">
              {panel.mentorName ?? "Passage"}
              {panel.pageFrom !== null && (
                <span className="ml-2 text-xs text-amber-500">
                  p.{panel.pageFrom} L{panel.lineFrom}
                  {panel.lineTo !== null && panel.lineTo !== panel.lineFrom ? `-${panel.lineTo}` : ""}
                </span>
              )}
            </h2>
            <button
              type="button"
              data-testid="citation-panel-close"
              onClick={() => setPanel(null)}
              className="text-xs text-zinc-400 hover:text-zinc-200"
            >
              close
            </button>
          </div>
          {panel.sourceTitle && <p className="mt-1 text-xs text-zinc-500">{panel.sourceTitle}</p>}
          {panel.nodePath && <p className="text-xs text-zinc-600">{panel.nodePath}</p>}
          <p className="mt-4 whitespace-pre-wrap font-serif text-sm leading-6 text-zinc-300">
            {panel.text}
          </p>
        </aside>
      )}

      <form
        data-testid="composer-form"
        className="border-t border-zinc-800 px-6 py-4"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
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
            placeholder="Describe the situation..."
            className="flex-1 resize-none rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3 text-sm text-zinc-100 placeholder:text-zinc-600 focus-visible:border-amber-500 focus-visible:outline-none disabled:opacity-50"
          />
          <button
            type="submit"
            data-testid="send"
            disabled={draft.trim().length === 0 || streaming}
            className="rounded-lg bg-amber-500 px-4 py-3 text-sm font-medium text-zinc-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-600"
          >
            {streaming ? "..." : "Send"}
          </button>
        </div>
      </form>
    </div>
  );
}
