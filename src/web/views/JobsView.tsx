import { CircleCheck, CircleX, Hourglass, Loader2, Sparkles } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, type HealthView, type HostStatusView, type JobView } from "../api";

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

function StateIcon({ state }: { state: string }) {
  if (state === "done") return <CircleCheck size={14} aria-hidden />;
  if (state === "failed") return <CircleX size={14} aria-hidden />;
  if (state === "running") return <Loader2 size={14} className="animate-spin" aria-hidden />;
  return <Hourglass size={14} aria-hidden />;
}

function hostLabel(status: HostStatusView): string {
  if (status.mock) return "mock, no probe";
  return `chat ${status.chat} · embed ${status.embed}`;
}

/**
 * Jobs & health view (docs/10 screen 4): the ingest/reflect queue with
 * per-job state, background-failure toasts (sonner), a manual reflection
 * trigger, provider config summary, and live llama.cpp host status. Under
 * MOCK_PROVIDERS the probe is skipped ("mock, no probe") so the offline e2e
 * rule holds; live mode probes /health with a short timeout (src/providers).
 */
export function JobsView() {
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [health, setHealth] = useState<HealthView | null>(null);
  const [host, setHost] = useState<HostStatusView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seenStates = useRef(new Map<string, string>());

  const refresh = useCallback(async () => {
    try {
      const [jobList, healthView, hostView] = await Promise.all([
        api.listJobs(100),
        api.health(),
        api.hostStatus(),
      ]);
      // background-failure toasts (docs/10): announce transitions the user
      // did not necessarily watch happen
      for (const job of jobList) {
        const previous = seenStates.current.get(job.id);
        seenStates.current.set(job.id, job.state);
        if (previous === undefined || previous === job.state) continue;
        const label = job.type;
        if (job.state === "failed") {
          toast.error(`${label} failed`, { description: job.error ?? "see jobs view" });
        } else if (job.state === "done") {
          toast.success(`${label} done`);
        }
      }
      setJobs(jobList);
      setHealth(healthView);
      setHost(hostView);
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
      const message = caught instanceof Error ? caught.message : String(caught);
      setError(message);
      toast.error("reflection trigger failed", { description: message });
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
          <div className="mt-3 flex items-center gap-2 text-sm">
            <dt className="text-faint">model host</dt>
            <dd>
              {host === null ? (
                <span className="text-faint">checking...</span>
              ) : (
                <span
                  data-testid="host-status"
                  data-mock={host.mock ? "true" : "false"}
                  data-chat={host.chat}
                  data-embed={host.embed}
                  className={
                    host.mock
                      ? "text-amber-400"
                      : host.chat === "up" && host.embed === "up"
                        ? "text-emerald-400"
                        : "text-red-400"
                  }
                >
                  {hostLabel(host)}
                </span>
              )}
            </dd>
          </div>
        </section>

        <section>
          <div className="flex items-center justify-between">
            <h2 className="text-xs uppercase tracking-wide text-faint">queue</h2>
            <button
              type="button"
              data-testid="reflect-run"
              onClick={() => void reflect()}
              className="flex items-center gap-1.5 rounded-lg border border-line px-2 py-1 text-xs text-muted hover:text-ink focus-visible:outline focus-visible:outline-accent"
            >
              <Sparkles size={12} aria-hidden />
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
                    <span className="flex items-center gap-2 text-ink">
                      <StateIcon state={job.state} />
                      {job.type}
                    </span>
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
