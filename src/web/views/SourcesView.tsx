import { Globe, RefreshCw, Upload, UserPlus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, type MentorView, type SourceView } from "../api";

const STATUS_STYLES: Record<string, string> = {
  ready: "text-emerald-400 border-emerald-900/60",
  partial: "text-amber-400 border-amber-900/60",
  indexing: "text-sky-400 border-sky-900/60",
  pending: "text-muted border-line",
  failed: "text-red-400 border-red-900/60",
};

function statusStyle(status: string): string {
  return STATUS_STYLES[status] ?? "text-muted border-line";
}

function coverageLine(source: SourceView): string {
  const parts = [
    `pages ${source.coverage.pages}`,
    `passages ${source.coverage.passages.current}`,
    `KNUs ${source.coverage.knus.current}`,
    `vectors ${source.coverage.vectors.passages + source.coverage.vectors.knus}`,
  ];
  return parts.join(" · ");
}

/**
 * Sources & mentors manager (docs/10 screen 2): mentor cards with their
 * sources, upload (file or web url), ingest progress with coverage, reindex,
 * status badges. The list polls while anything is pending/indexing.
 */
export function SourcesView() {
  const [mentors, setMentors] = useState<MentorView[]>([]);
  const [mentorName, setMentorName] = useState("");
  const [mentorId, setMentorId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const seenStatuses = useRef(new Map<string, string>());

  const announceTransitions = useCallback((list: MentorView[]) => {
    // docs/10: toasts for background outcomes - ingest progress is polled,
    // so surface ready/failed transitions the user may not be watching
    for (const mentor of list) {
      for (const source of mentor.sources) {
        const previous = seenStatuses.current.get(source.id);
        seenStatuses.current.set(source.id, source.status);
        if (previous === undefined || previous === source.status) continue;
        const title = source.title ?? source.url ?? source.id;
        if (source.status === "ready") {
          toast.success(`${title} ingested`);
        } else if (source.status === "failed") {
          toast.error(`${title} ingest failed`, { description: "see the sources view" });
        } else if (source.status === "partial") {
          toast.warning(`${title} partially ingested`, {
            description: "some pages had no text layer; coverage reduced",
          });
        }
      }
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const list = await api.listMentors();
      setMentors(list);
      setMentorId((current) =>
        current === "" && list.length > 0 ? (list[0]?.id ?? "") : current,
      );
      setError(null);
      announceTransitions(list);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      setError(message);
      toast.error("sources refresh failed", { description: message });
    }
  }, [announceTransitions]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const pending = mentors.some((mentor) =>
    mentor.sources.some((source) => source.status === "pending" || source.status === "indexing"),
  );

  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => window.clearInterval(timer);
  }, [pending, refresh]);

  const createMentor = useCallback(async () => {
    const name = mentorName.trim();
    if (name.length === 0) return;
    setBusy(true);
    try {
      await api.createMentor(name);
      setMentorName("");
      await refresh();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      setError(message);
      toast.error("mentor creation failed", { description: message });
    } finally {
      setBusy(false);
    }
  }, [mentorName, refresh]);

  const uploadFile = useCallback(async () => {
    const file = fileInputRef.current?.files?.[0];
    if (!file || mentorId === "") return;
    setBusy(true);
    try {
      await api.uploadFile(mentorId, file);
      if (fileInputRef.current) fileInputRef.current.value = "";
      toast.success(`${file.name} queued for ingest`);
      await refresh();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      setError(message);
      toast.error(`${file.name} upload failed`, { description: message });
    } finally {
      setBusy(false);
    }
  }, [mentorId, refresh]);

  const uploadUrl = useCallback(async () => {
    if (url.trim().length === 0 || mentorId === "") return;
    setBusy(true);
    try {
      await api.uploadUrl(mentorId, url.trim());
      setUrl("");
      toast.success("url queued for ingest");
      await refresh();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      setError(message);
      toast.error("url ingest failed", { description: message });
    } finally {
      setBusy(false);
    }
  }, [mentorId, url, refresh]);

  const reindex = useCallback(
    async (sourceId: string) => {
      try {
        const result = await api.reindex(sourceId);
        if (result.noop) toast.info("reindex skipped: content and policy unchanged");
        await refresh();
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        setError(message);
        toast.error("reindex failed", { description: message });
      }
    },
    [refresh],
  );

  return (
    <div className="flex h-full flex-col overflow-y-auto px-6 py-6">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <h1 className="text-sm font-medium tracking-wide text-muted">Sources & mentors</h1>

        <section className="rounded-lg border border-line bg-raised px-4 py-4">
          <h2 className="text-xs uppercase tracking-wide text-faint">add mentor</h2>
          <div className="mt-2 flex gap-2">
            <input
              data-testid="mentor-name"
              aria-label="Mentor name"
              value={mentorName}
              onChange={(event) => setMentorName(event.target.value)}
              placeholder="e.g. Sun Tzu"
              className="flex-1 rounded-lg border border-line bg-surface px-3 py-2 text-sm focus-visible:border-accent focus-visible:outline-none"
            />
            <button
              type="button"
              data-testid="mentor-create"
              disabled={busy || mentorName.trim().length === 0}
              onClick={() => void createMentor()}
              className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-surface hover:opacity-90 disabled:cursor-not-allowed disabled:bg-panel disabled:text-faint focus-visible:outline focus-visible:outline-accent"
            >
              <UserPlus size={14} aria-hidden />
              Create
            </button>
          </div>
        </section>

        <section className="rounded-lg border border-line bg-raised px-4 py-4">
          <h2 className="text-xs uppercase tracking-wide text-faint">add source</h2>
          {mentors.length === 0 ? (
            <p className="mt-2 text-sm text-faint">create a mentor first</p>
          ) : (
            <div className="mt-2 flex flex-col gap-2">
              <select
                data-testid="source-mentor"
                aria-label="Mentor for the new source"
                value={mentorId}
                onChange={(event) => setMentorId(event.target.value)}
                className="rounded-lg border border-line bg-surface px-3 py-2 text-sm focus-visible:border-accent focus-visible:outline-none"
              >
                {mentors.map((mentor) => (
                  <option key={mentor.id} value={mentor.id}>
                    {mentor.name}
                  </option>
                ))}
              </select>
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  data-testid="source-upload"
                  type="file"
                  aria-label="Source file (pdf, markdown, saved captions, saved html)"
                  className="flex-1 text-sm text-muted file:mr-3 file:rounded-lg file:border-0 file:bg-panel file:px-3 file:py-2 file:text-sm file:text-ink"
                />
                <button
                  type="button"
                  data-testid="source-submit"
                  disabled={busy || mentorId === ""}
                  onClick={() => void uploadFile()}
                  className="flex items-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-surface hover:opacity-90 disabled:cursor-not-allowed disabled:bg-panel disabled:text-faint focus-visible:outline focus-visible:outline-accent"
                >
                  <Upload size={14} aria-hidden />
                  Upload
                </button>
              </div>
              <div className="flex items-center gap-2">
                <input
                  data-testid="source-url"
                  type="url"
                  aria-label="Source url (web article or YouTube)"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                  placeholder="https://... (article or video)"
                  className="flex-1 rounded-lg border border-line bg-surface px-3 py-2 text-sm focus-visible:border-accent focus-visible:outline-none"
                />
                <button
                  type="button"
                  data-testid="source-url-submit"
                  disabled={busy || mentorId === "" || url.trim().length === 0}
                  onClick={() => void uploadUrl()}
                  className="flex items-center gap-1.5 rounded-lg border border-line px-3 py-2 text-sm text-ink hover:border-accent/60 disabled:cursor-not-allowed disabled:text-faint focus-visible:outline focus-visible:outline-accent"
                >
                  <Globe size={14} aria-hidden />
                  Fetch
                </button>
              </div>
            </div>
          )}
        </section>

        {error && <p className="text-sm text-red-400">{error}</p>}

        {mentors.length === 0 ? (
          <p className="text-sm text-faint">no mentors yet</p>
        ) : (
          mentors.map((mentor) => (
            <section
              key={mentor.id}
              data-testid="mentor-card"
              data-mentor-name={mentor.name}
              className="rounded-lg border border-line bg-raised px-4 py-4"
            >
              <h2 className="text-sm font-medium text-ink">{mentor.name}</h2>
              {mentor.bio && <p className="mt-1 text-xs text-faint">{mentor.bio}</p>}
              <ul className="mt-3 flex flex-col gap-2">
                {mentor.sources.length === 0 && (
                  <li className="text-sm text-faint">no sources yet</li>
                )}
                {mentor.sources.map((source) => (
                  <li
                    key={source.id}
                    data-testid="source-card"
                    data-status={source.status}
                    className="flex flex-col gap-1 rounded-lg border border-line bg-surface px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm text-ink">
                        {source.title ?? source.url ?? source.id}
                        <span className="ml-2 text-xs text-faint">{source.kind}</span>
                      </span>
                      <span
                        data-testid="source-status"
                        className={`rounded border px-2 py-0.5 text-xs ${statusStyle(source.status)}`}
                      >
                        {source.status}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span data-testid="ingest-progress" className="text-xs text-faint">
                        {coverageLine(source)}
                      </span>
                      <button
                        type="button"
                        data-testid="source-reindex"
                        onClick={() => void reindex(source.id)}
                        className="flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-muted hover:text-ink focus-visible:outline focus-visible:outline-accent"
                      >
                        <RefreshCw size={12} aria-hidden />
                        reindex
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
