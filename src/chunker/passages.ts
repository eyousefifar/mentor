import { createHash } from "node:crypto";
import { DocAssembler } from "../ingest/assemble";
import type { DocBlock, SourceDoc } from "../ingest/types";
import { CHUNK_POLICY, type ChunkPolicy } from "./policy";
import { detectLocale, splitSentences } from "./sentences";
import { countTokens } from "./tokens";

export interface PassageDraft {
  nodePath: string;
  pageFrom: number;
  lineFrom: number;
  pageTo: number;
  lineTo: number;
  charStart: number;
  charEnd: number;
  /** exact slice of the doc text at [charStart, charEnd) */
  text: string;
  tokenCount: number;
  /** sha256 of text */
  hash: string;
}

/**
 * Stage 2 (docs/03, deterministic, no LLM): boundaries first (headings,
 * sections, scenes), then pack blocks up to the token target. A passage
 * never crosses a section boundary; oversize blocks are force-split into
 * sentence windows with `policy.overlapRatio` overlap. Passage text is
 * always an exact slice of the doc text at its own char offsets.
 */
export function buildPassages(
  doc: SourceDoc,
  opts: {
    policy?: ChunkPolicy;
  } = {},
): PassageDraft[] {
  const policy = opts.policy ?? CHUNK_POLICY;
  if (doc.pages.length === 0) return [];
  const assembler = new DocAssembler(doc.pages);
  const locale = detectLocale(doc.blocks.map((b) => b.text).join(" ").slice(0, 2000));

  // Adapter contract check: block text must be an exact slice of the
  // assembled doc text. A mismatch is an adapter bug, not bad input.
  for (const block of doc.blocks) {
    if (assembler.text.slice(block.charStart, block.charEnd) !== block.text) {
      throw new Error(
        `adapter bug: block ${block.path} char offsets do not match the assembled doc text`,
      );
    }
  }

  // Contiguous sections: a heading block never appears in doc.blocks
  // (adapters encode headings in headingPath), so grouping consecutive
  // blocks by headingPath yields the sections delimited by headings.
  const sections: { headingPath: string; blocks: DocBlock[] }[] = [];
  for (const block of doc.blocks) {
    const last = sections[sections.length - 1];
    if (last && last.headingPath === block.headingPath) {
      last.blocks.push(block);
    } else {
      sections.push({ headingPath: block.headingPath, blocks: [block] });
    }
  }

  const drafts: PassageDraft[] = [];

  for (const section of sections) {
    let buf: DocBlock[] = [];
    let bufTokens = 0;
    const flush = () => {
      if (buf.length > 0) {
        drafts.push(passageFromBlockRange(buf, assembler, section.headingPath));
        buf = [];
        bufTokens = 0;
      }
    };

    for (const block of section.blocks) {
      const blockTokens = countTokens(block.text);
      if (blockTokens > policy.hardMaxTokens) {
        // Forced split (docs/03): sentence windows at the hard cap with
        // overlap only here.
        flush();
        drafts.push(...forcedSplit(block, assembler, policy, locale));
        continue;
      }
      const closeForTarget = bufTokens >= policy.targetTokens;
      const closeForRange =
        bufTokens >= policy.minTokens && bufTokens + blockTokens > policy.softMaxTokens;
      if (buf.length > 0 && (closeForTarget || closeForRange)) flush();
      buf.push(block);
      bufTokens += blockTokens;
    }
    flush();
  }

  return drafts;
}

/** Last path segment, e.g. "p[2]" out of "h1[1]/h2[1]/p[2]". */
function lastSegment(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? path : path.slice(index + 1);
}

/** "p[1]" + "p[2]" -> "p[1-2]"; mixed tags keep both segments. */
function joinRange(first: DocBlock, last: DocBlock, headingPath: string): string {
  const firstSeg = lastSegment(first.path);
  const lastSeg = lastSegment(last.path);
  const prefix = headingPath;
  if (firstSeg === lastSeg) return `${prefix}${prefix ? "/" : ""}${firstSeg}`;
  const tagMatch = /^(\w+)\[(\d+)\]$/.exec(firstSeg);
  const tagMatch2 = /^(\w+)\[(\d+)\]$/.exec(lastSeg);
  if (tagMatch && tagMatch2 && tagMatch[1] === tagMatch2[1]) {
    return `${prefix}${prefix ? "/" : ""}${tagMatch[1]}[${tagMatch[2]}-${tagMatch2[2]}]`;
  }
  return `${prefix}${prefix ? "/" : ""}${firstSeg}+${lastSeg}`;
}

function passageFromBlockRange(
  blocks: DocBlock[],
  assembler: DocAssembler,
  headingPath: string,
): PassageDraft {
  const charStart = blocks[0].charStart;
  const charEnd = blocks[blocks.length - 1].charEnd;
  return draft(
    joinRange(blocks[0], blocks[blocks.length - 1], headingPath),
    charStart,
    charEnd,
    assembler,
  );
}

function draft(
  nodePath: string,
  charStart: number,
  charEnd: number,
  assembler: DocAssembler,
): PassageDraft {
  const text = assembler.text.slice(charStart, charEnd);
  const from = assembler.locate(charStart);
  const to = assembler.locate(Math.max(charStart, charEnd - 1));
  return {
    nodePath,
    pageFrom: from.page,
    lineFrom: from.line,
    pageTo: to.page,
    lineTo: to.line,
    charStart,
    charEnd,
    text,
    tokenCount: countTokens(text),
    hash: createHash("sha256").update(text).digest("hex"),
  };
}

function forcedSplit(
  block: DocBlock,
  assembler: DocAssembler,
  policy: ChunkPolicy,
  locale: string,
): PassageDraft[] {
  const sentences = splitSentences(block.text, locale);
  if (sentences.length <= 1) {
    // No usable sentence boundaries inside the block; keep it whole.
    return [draft(block.path, block.charStart, block.charEnd, assembler)];
  }

  const overlapTokens = Math.floor(policy.hardMaxTokens * policy.overlapRatio);
  const drafts: PassageDraft[] = [];
  let window: { start: number; end: number; tokens: number }[] = [];
  let windowTokens = 0;
  const flushWindow = () => {
    if (window.length === 0) return;
    const charStart = block.charStart + window[0].start;
    const charEnd = block.charStart + window[window.length - 1].end;
    drafts.push(draft(`${block.path}/part[${drafts.length + 1}]`, charStart, charEnd, assembler));
    window = [];
    windowTokens = 0;
  };

  for (const sentence of sentences) {
    const tokens = countTokens(sentence.text);
    if (windowTokens + tokens > policy.hardMaxTokens && window.length > 0) {
      // Carry trailing sentences into the next window for overlap.
      const carry: typeof window = [];
      let carryTokens = 0;
      for (let i = window.length - 1; i >= 0; i--) {
        if (carryTokens + window[i].tokens > overlapTokens) break;
        carry.unshift(window[i]);
        carryTokens += window[i].tokens;
      }
      flushWindow();
      window = carry;
      windowTokens = carryTokens;
    }
    window.push({ start: sentence.start, end: sentence.end, tokens });
    windowTokens += tokens;
  }
  flushWindow();
  return drafts;
}
