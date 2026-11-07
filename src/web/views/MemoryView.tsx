import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { api, type MemoryFactView } from "../api";

/**
 * Memory view (docs/10 screen 3): facts grouped by type with validity
 * ranges, keep/discard for flagged entries, boundaries as hard rules, and
 * the injection-block preview (the Phase 5 debug surface, same hooks).
 * Served at both #/memory and #/debug/memory.
 */
export function MemoryView() {
  const [facts, setFacts] = useState<MemoryFactView[]>([]);
  const [flaggedCount, setFlaggedCount] = useState(0);
  const [query, setQuery] = useState("conflict with my manager at work");
  const [block, setBlock] = useState("");
  const [themeLine, setThemeLine] = useState<string | null>(null);
  const [tokens, setTokens] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const [list, debug] = await Promise.all([
        api.memory(),
        api.debugMemory(query),
      ]);
      setFacts(list.facts);
      setFlaggedCount(list.flaggedCount);
      setBlock(debug.block);
      setThemeLine(debug.themeLine);
      setTokens(debug.approxTokens);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }, [query]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setStatus = useCallback(
    async (id: string, status: "active" | "expired") => {
      try {
        await api.patchMemory(id, { status });
        toast.success(status === "active" ? "fact kept" : "fact discarded");
        await refresh();
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        setError(message);
        toast.error("memory update failed", { description: message });
      }
    },
    [refresh],
  );

  const remove = useCallback(
    async (id: string) => {
      if (!window.confirm("Forget this fact? It is archived with an audit row.")) return;
      try {
        await api.deleteMemory(id);
        toast.success("fact archived");
        await refresh();
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        setError(message);
        toast.error("memory delete failed", { description: message });
      }
    },
    [refresh],
  );

  const grouped = useMemo(() => {
    const groups = new Map<string, MemoryFactView[]>();
    for (const fact of facts) {
      const key = fact.type ?? "other";
      const list = groups.get(key) ?? [];
      list.push(fact);
      groups.set(key, list);
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [facts]);

  const boundaries = facts.filter((fact) => fact.type === "boundary" && fact.status === "active");

  return (
    <div className="flex h-full flex-col overflow-y-auto px-6 py-6">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <header className="flex items-center justify-between">
          <h1 className="text-sm font-medium tracking-wide text-muted">Memory</h1>
          <a
            href="#/"
            data-testid="debug-back"
            className="text-xs text-faint hover:text-ink"
          >
            back to chat
          </a>
        </header>

        {error && <p className="text-sm text-red-400">{error}</p>}

        <section className="rounded-lg border border-line bg-raised px-4 py-4">
          <h2 className="text-xs uppercase tracking-wide text-faint">
            injection block preview
          </h2>
          <div className="mt-2 flex gap-2">
            <input
              data-testid="debug-query"
              aria-label="Query for the memory block preview"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="flex-1 rounded-lg border border-line bg-surface px-3 py-2 text-sm focus-visible:border-accent focus-visible:outline-none"
            />
            <button
              type="button"
              data-testid="debug-refresh"
              onClick={() => void refresh()}
              className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-surface hover:opacity-90 focus-visible:outline focus-visible:outline-accent"
            >
              Preview block
            </button>
          </div>
          {themeLine && (
            <p className="mt-2 text-xs text-accent/80" data-testid="debug-theme-line">
              {themeLine}
            </p>
          )}
          <p className="mt-2 text-xs text-faint">
            injection block (~{tokens} tokens, budget 600)
          </p>
          <pre
            data-testid="memory-block"
            className="mt-2 whitespace-pre-wrap rounded-lg border border-line bg-surface px-4 py-3 text-sm leading-6 text-ink"
          >
            {block.length > 0 ? block : "(empty memory block)"}
          </pre>
        </section>

        {boundaries.length > 0 && (
          <section className="rounded-lg border border-red-900/50 bg-raised px-4 py-4">
            <h2 className="text-xs uppercase tracking-wide text-red-400">
              boundaries (hard rules)
            </h2>
            <ul className="mt-2 flex flex-col gap-1">
              {boundaries.map((fact) => (
                <li key={fact.id} className="text-sm text-ink">
                  {fact.content}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <h2 className="text-xs uppercase tracking-wide text-faint">
            facts ({facts.length}) · flagged {flaggedCount}
          </h2>
          {facts.length === 0 && <p className="mt-2 text-sm text-faint">no facts yet</p>}
          {grouped.map(([type, list]) => (
            <div key={type} className="mt-4">
              <h3 className="text-xs uppercase tracking-wide text-accent/80">{type}</h3>
              <ul className="mt-2 flex flex-col gap-2">
                {list.map((fact) => (
                  <li
                    key={fact.id}
                    data-testid="memory-fact"
                    data-status={fact.status}
                    data-fact-id={fact.id}
                    className="rounded-lg border border-line bg-raised px-4 py-3 text-sm"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <span className="text-ink">{fact.content}</span>
                      {fact.status === "flagged" && (
                        <span className="flex shrink-0 gap-1">
                          <button
                            type="button"
                            data-testid="fact-keep"
                            onClick={() => void setStatus(fact.id, "active")}
                            className="rounded border border-line px-2 py-1 text-xs text-emerald-400 hover:border-emerald-700 focus-visible:outline focus-visible:outline-accent"
                          >
                            keep
                          </button>
                          <button
                            type="button"
                            data-testid="fact-discard"
                            onClick={() => void setStatus(fact.id, "expired")}
                            className="rounded border border-line px-2 py-1 text-xs text-red-400 hover:border-red-700 focus-visible:outline focus-visible:outline-accent"
                          >
                            discard
                          </button>
                        </span>
                      )}
                      {fact.status !== "flagged" && (
                        <button
                          type="button"
                          data-testid="fact-delete"
                          onClick={() => void remove(fact.id)}
                          className="shrink-0 rounded border border-line px-2 py-1 text-xs text-faint hover:text-red-400 focus-visible:outline focus-visible:outline-accent"
                        >
                          forget
                        </button>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-faint">
                      {fact.status} · {fact.validity} ·{" "}
                      {fact.confidence !== null ? `conf ${fact.confidence.toFixed(2)}` : "conf ?"}
                      {fact.decayClass ? ` · decay ${fact.decayClass}` : ""}
                      {fact.supersededBy ? " · superseded" : ""}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
