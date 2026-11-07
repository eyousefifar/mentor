import { useCallback, useEffect, useState } from "react";
import { api, type HealthView, type JobView } from "../api";

const STATE_STYLES: Record<string, string> = {
  queued: "text-muted border-line",
  running: "text-sky-400 border-sky-900/60",
  done: "text-emerald-400 border-emerald-900/60",
  failed: "text-red-400 border-red-900/60",
  cancelled: "text-faint border-line",
};

function stateStyle(state: string): string {
  return STATE_STYLES[state] ?? "text-muted border-line";
}

/**
 * Jobs & health view (docs/10 screen 4): the ingest/reflect queue with
 * per-job state, a manual reflection trigger, and the provider config
 * summary. Under MOCK_PROVIDERS the summary says "mock" and never probes
 * the LAN (e2e must stay offline; ANCHOR invariant 3).
 */
export function JobsView() {
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [health, setHealth] = useState<HealthView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [jobList, healthView] = await Promise.all([api.listJobs(100), api.health()]);
      setJobs(jobList);
      setHealth(healthView);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const active = jobs.some((job) => job.state === "queued" || job.state === "running");

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

  const reflect = useCallback(async () => {
    try {
      await api.reflect();
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }, [refresh]);

  return (
    <div className="flex h-full flex-col overflow-y-auto px-6 py-6">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <h1 className="text-sm font-medium tracking-wide text-muted">Jobs & health</h1>

        {error && <p className="text-sm text-red-400">{error}</p>}

        <section className="rounded-lg border border-line bg-raised px-4 py-4">
          <h2 className="text-xs uppercase tracking-wide text-faint">providers</h2>
          {health === null ? (
            <p className="mt-2 text-sm text-faint">loading...</p>
          ) : (
            <dl className="mt-2 grid grid-cols-[9rem_1fr] gap-x-4 gap-y-1 text-sm" data-testid="provider-summary">
              <dt className="text-faint">mode</dt>
              <dd className={health.mock ? "text-amber-400" : "text-emerald-400"}>
                {health.providers}
                {health.mock ? " (deterministic, no outbound calls)" : ""}
              </dd>
              <dt className="text-faint">extraction</dt>
              <dd className="text-ink">{health.models.extraction}</dd>
              <dt className="text-faint">synthesis</dt>
              <dd className="text-ink">{health.models.synthesis}</dd>
              <dt className="text-faint">embeddings</dt>
              <dd className="text-ink">{health.models.embed}</dd>
              <dt className="text-faint">llama.cpp chat</dt>
              <dd className="text-muted">{health.llamacpp.chatUrl}</dd>
              <dt className="text-faint">llama.cpp embed</dt>
              <dd className="text-muted">{health.llamacpp.embedUrl}</dd>
            </dl>
          )}
        </section>

        <section>
          <div className="flex items-center justify-between">
            <h2 className="text-xs uppercase tracking-wide text-faint">queue</h2>
            <button
              type="button"
              data-testid="reflect-run"
              onClick={() => void reflect()}
              className="rounded-lg border border-line px-2 py-1 text-xs text-muted hover:text-ink focus-visible:outline focus-visible:outline-accent"
            >
              run reflection now
            </button>
          </div>
          {jobs.length === 0 ? (
            <p className="mt-2 text-sm text-faint">no jobs yet</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-2">
              {jobs.map((job) => (
                <li
                  key={job.id}
                  data-testid="job-row"
                  data-state={job.state}
                  className="rounded-lg border border-line bg-raised px-4 py-2 text-sm"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ink">{job.type}</span>
                    <span
                      data-testid="job-state"
                      className={`rounded border px-2 py-0.5 text-xs ${stateStyle(job.state)}`}
                    >
                      {job.state}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-faint">
                    {job.updatedAt} · attempts {job.attempts}
                    {job.error ? ` · ${job.error}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
