import { DocAssembler } from "../assemble";
import { AdapterError, type DocBlock, type SourceDoc } from "../types";

/** Parse "HH:MM:SS.mmm" or "MM:SS.mmm" into milliseconds. */
function parseTimestamp(raw: string): number | null {
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(raw.trim());
  if (!match) return null;
  const [, h, m, s, ms] = match;
  const hours = h ? Number(h) : 0;
  const millis = Number(ms.padEnd(3, "0"));
  return ((hours * 60 + Number(m)) * 60 + Number(s)) * 1000 + millis;
}

interface Cue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
}

/**
 * Saved-captions adapter (docs/09 Phase 2): offline WebVTT files, the format
 * `yt-dlp --write-auto-subs` / YouTube's "show transcript" save produce.
 * Live transcript fetching is a later manual smoke, never this adapter.
 *
 * Page = cue ordinal (docs/01 "per-page/per-cue text"), one line per cue.
 * Cue start/end times are kept in SourceDoc.meta under `cue:<n>`.
 */
export function parseCaptions(input: string, title?: string): SourceDoc {
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!/^WEBVTT(\s|$)/.test(text.trimStart())) {
    throw new AdapterError("invalid_vtt", "saved captions must be WebVTT (WEBVTT header)");
  }

  const cues: Cue[] = [];
  for (const chunk of text.split(/\n{2,}/)) {
    const lines = chunk.split("\n").filter((l) => l.trim().length > 0);
    if (lines.length === 0) continue;
    const first = lines[0].trim();
    if (first.startsWith("WEBVTT") || first.startsWith("NOTE") || first.startsWith("STYLE")
      || first.startsWith("REGION")) {
      continue;
    }
    const timingIndex = lines.findIndex((l) => l.includes("-->"));
    if (timingIndex === -1) continue;

    const [rawStart, rawEnd] = lines[timingIndex].split("-->");
    const startMs = parseTimestamp(rawStart ?? "");
    const endMs = parseTimestamp(rawEnd ?? "");
    if (startMs === null || endMs === null) continue;

    // Strip inline markup (<c>, <00:00:01.000> word timings, speaker tags)
    // and collapse whitespace: cue text is the spoken content only.
    const body = lines
      .slice(timingIndex + 1)
      .join(" ")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (body.length === 0) continue;

    cues.push({ index: 0, startMs, endMs, text: body });
  }

  // Rolling auto-captions repeat the tail of the previous cue; keep the
  // first of each consecutive duplicate run.
  const deduped: Cue[] = [];
  for (const cue of cues) {
    if (deduped.length > 0 && deduped[deduped.length - 1].text === cue.text) continue;
    deduped.push(cue);
  }
  if (deduped.length === 0) {
    throw new AdapterError("empty_captions", "no usable cues in saved captions");
  }
  deduped.forEach((cue, i) => {
    cue.index = i + 1;
  });

  const assembler = new DocAssembler(
    deduped.map((cue) => ({ page: cue.index, text: cue.text })),
  );
  const blocks: DocBlock[] = [];
  const meta: Record<string, string> = {};
  for (const cue of deduped) {
    const block = assembler.block("cue", `cue[${cue.index}]`, "", assembler.pageKeys(cue.index));
    if (block) blocks.push(block);
    meta[`cue:${cue.index}`] =
      `${formatMs(cue.startMs)} --> ${formatMs(cue.endMs)}`;
  }

  return {
    kind: "youtube",
    title: title ?? "Saved captions",
    pages: assembler.pages,
    blocks,
    warnings: [],
    meta,
  };
}

function formatMs(ms: number): string {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const millis = ms % 1000;
  const base = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${base}.${String(millis).padStart(3, "0")}`;
}
