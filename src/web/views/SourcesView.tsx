import { Globe, RefreshCw, Upload, UserPlus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api, type MentorView, type SourceView } from "../api";
import { ConfirmButton } from "../components/ConfirmButton";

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
 * sources, upload (one or many files, or a web url), ingest progress with
 * coverage, reindex, and delete. Delete removes the source, its index, and
 * the saved file. The list polls while anything is pending/indexing.
 */
export function SourcesView() {
  const [mentors, setMentors] = useState<MentorView[]>([]);
  const [mentorName, setMentorName] = useState("");
  const [mentorId, setMentorId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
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

  const sourceIds = useMemo(
    () => mentors.flatMap((mentor) => mentor.sources.map((source) => source.id)),
    [mentors],
  );

  const toggleSource = useCallback((sourceId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(sourceId)) next.delete(sourceId);
      else next.add(sourceId);
      return next;
    });
  }, []);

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
    const files = [...(fileInputRef.current?.files ?? [])];
    if (files.length === 0 || mentorId === "") return;
    setBusy(true);
    const failures: string[] = [];
    for (const file of files) {
      try {
        await api.uploadFile(mentorId, file);
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        failures.push(`${file.name}: ${message}`);
      }
    }
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (failures.length === 0) {
      setError(null);
      toast.success(
        files.length === 1 ? `${files[0]?.name} queued for ingest` : `${files.length} files queued for ingest`,
      );
    } else {
      setError(failures.join("\n"));
      toast.error(
        failures.length === files.length ? "upload failed" : `${failures.length} of ${files.length} uploads failed`,
        { description: failures.join("\n") },
      );
    }
    try {
      await refresh();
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

  const dropSelected = useCallback((ids: string[]) => {
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) next.delete(id);
      return next;
    });
  }, []);

  const removeSource = useCallback(
    async (source: SourceView) => {
      const title = source.title ?? source.url ?? source.id;
      try {
        await api.deleteSource(source.id);
        seenStatuses.current.delete(source.id);
        dropSelected([source.id]);
        toast.success(`${title} deleted`);
        await refresh();
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        setError(message);
        toast.error("delete failed", { description: message });
      }
    },
    [dropSelected, refresh],
  );

  const removeSelected = useCallback(async () => {
    const ids = [...selected];
    if (ids.length === 0) return;
    try {
      const result = await api.deleteSources(ids);
      for (const id of ids) seenStatuses.current.delete(id);
      setSelected(new Set());
      toast.success(result.deleted === 1 ? "1 source deleted" : `${result.deleted} sources deleted`);
      await refresh();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      setError(message);
      toast.error("delete failed", { description: message });
    }
  }, [refresh, selected]);

  const removeMentor = useCallback(
    async (mentor: MentorView) => {
      try {
        await api.deleteMentor(mentor.id);
        for (const source of mentor.sources) seenStatuses.current.delete(source.id);
        dropSelected(mentor.sources.map((source) => source.id));
        toast.success(`${mentor.name} deleted`);
        await refresh();
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        setError(message);
        toast.error("delete failed", { description: message });
      }
    },
    [dropSelected, refresh],
  );

  const eraseLibrary = useCallback(async () => {
    try {
      await api.resetLibrary();
      seenStatuses.current.clear();
      setSelected(new Set());
      toast.success("library erased");
      await refresh();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      setError(message);
      toast.error("reset failed", { description: message });
    }
  }, [refresh]);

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
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-sm font-medium tracking-wide text-muted">Sources & mentors</h1>
          <ConfirmButton
            testId="library-reset"
            idleLabel="Fresh start"
            armedLabel="Erase all data"
            onConfirm={() => void eraseLibrary()}
          />
        </div>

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
                  multiple
                  aria-label="Source files (pdf, markdown, saved captions, saved html). Several files can be chosen."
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

        {sourceIds.length > 0 && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-raised px-4 py-3">
            <span className="text-xs text-muted">
              {selected.size === 0 ? "Select sources to delete them together" : `${selected.size} selected`}
            </span>
            <span className="flex items-center gap-2">
              <button
                type="button"
                data-testid="source-select-all"
                onClick={() =>
                  setSelected((current) =>
                    current.size === sourceIds.length ? new Set() : new Set(sourceIds),
                  )
                }
                className="rounded border border-line px-2 py-1 text-xs text-muted hover:text-ink focus-visible:outline focus-visible:outline-accent"
              >
                {selected.size === sourceIds.length ? "clear" : "select all"}
              </button>
              {selected.size > 0 && (
                <ConfirmButton
                  key={[...selected].sort().join(",")}
                  testId="source-bulk-delete"
                  idleLabel={selected.size === 1 ? "Delete 1" : `Delete ${selected.size}`}
                  armedLabel="Confirm delete"
                  onConfirm={() => void removeSelected()}
                />
              )}
            </span>
          </div>
        )}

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
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-medium text-ink">{mentor.name}</h2>
                <ConfirmButton
                  testId="mentor-delete"
                  idleLabel="Delete mentor"
                  armedLabel="Confirm delete"
                  onConfirm={() => void removeMentor(mentor)}
                />
              </div>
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
                      <span className="flex min-w-0 items-center gap-2 text-sm text-ink">
                        <input
                          type="checkbox"
                          data-testid="source-select"
                          aria-label={`Select ${source.title ?? source.url ?? "source"}`}
                          checked={selected.has(source.id)}
                          onChange={() => toggleSource(source.id)}
                          className="accent-accent"
                        />
                        <span className="truncate">
                          {source.title ?? source.url ?? source.id}
                          <span className="ml-2 text-xs text-faint">{source.kind}</span>
                        </span>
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
                      <span className="flex items-center gap-1">
                        <button
                          type="button"
                          data-testid="source-reindex"
                          onClick={() => void reindex(source.id)}
                          className="flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-muted hover:text-ink focus-visible:outline focus-visible:outline-accent"
                        >
                          <RefreshCw size={12} aria-hidden />
                          reindex
                        </button>
                        <ConfirmButton
                          testId="source-delete"
                          idleLabel="delete"
                          armedLabel="Confirm"
                          onConfirm={() => void removeSource(source)}
                        />
                      </span>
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
