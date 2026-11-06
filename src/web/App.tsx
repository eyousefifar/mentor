import { useState } from "react";

const MODES = [
  { id: "advice", label: "Advice" },
  { id: "assess", label: "Assess" },
  { id: "review", label: "Review" },
] as const;

type ModeId = (typeof MODES)[number]["id"];

/**
 * Phase 0 shell: chat layout per docs/10 with the e2e hooks.
 * Streaming, citations, and sources arrive in later phases.
 */
export default function App() {
  const [mode, setMode] = useState<ModeId>("advice");
  const [draft, setDraft] = useState("");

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
        className="flex flex-1 flex-col items-center justify-center gap-2 px-6"
      >
        <p className="text-lg text-zinc-400">Ask your mentors.</p>
        <p className="max-w-md text-center text-sm text-zinc-600">
          Ingest their books, speeches, and notes, then bring a situation.
          Answers cite page and line.
        </p>
      </main>

      <form
        data-testid="composer-form"
        className="border-t border-zinc-800 px-6 py-4"
        onSubmit={(event) => event.preventDefault()}
      >
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <textarea
            data-testid="composer"
            aria-label="Message"
            rows={2}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Describe the situation..."
            className="flex-1 resize-none rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-3 text-sm text-zinc-100 placeholder:text-zinc-600 focus-visible:border-amber-500 focus-visible:outline-none"
          />
          <button
            type="submit"
            data-testid="send"
            disabled={draft.trim().length === 0}
            className="rounded-lg bg-amber-500 px-4 py-3 text-sm font-medium text-zinc-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-600"
          >
            Send
          </button>
        </div>
      </form>
    </div>
  );
}
