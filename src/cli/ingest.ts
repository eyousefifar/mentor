import { existsSync, readFileSync } from "node:fs";
import { nanoid } from "nanoid";
import { resolve } from "node:path";
import { config } from "../config";
import { runMigrations } from "../db/migrate";
import { openDb } from "../db/client";
import { mentors } from "../db/schema";
import { getJob } from "../db/repositories/jobs";
import { countKnus } from "../db/repositories/knowledge-units";
import { countPages } from "../db/repositories/pages";
import { passageStats } from "../db/repositories/passages";
import { getSource } from "../db/repositories/sources";
import { RegisterError, registerSource } from "../ingest/register";
import type { SourceKind } from "../ingest/types";
import { drainJobs } from "../jobs/queue";

/**
 * CLI ingest (README quickstart): register a file or URL for a mentor and
 * run the ingest pipeline to completion in this process. The API server is
 * not required; the same job queue and handlers run inline.
 *
 *   bun run ingest ./book.pdf --mentor "Sun Tzu" [--title "..."] [--kind pdf]
 */

function usage(): never {
  console.error(
    "usage: bun run ingest <file-or-url> --mentor <name> [--title <title>] [--kind pdf|youtube|markdown|web_article]",
  );
  process.exit(2);
}

function parseArgs(argv: string[]): {
  target: string;
  mentor: string;
  title?: string;
  kind?: SourceKind;
} {
  const positional: string[] = [];
  let mentor: string | undefined;
  let title: string | undefined;
  let kind: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--mentor") mentor = argv[++i];
    else if (arg === "--title") title = argv[++i];
    else if (arg === "--kind") kind = argv[++i];
    else if (arg.startsWith("--")) usage();
    else positional.push(arg);
  }
  if (positional.length !== 1 || !mentor) usage();
  const SOURCE_KINDS: readonly string[] = ["pdf", "youtube", "markdown", "web_article"];
  if (kind !== undefined && !SOURCE_KINDS.includes(kind)) usage();
  return {
    target: positional[0],
    mentor,
    title,
    kind: kind as SourceKind | undefined,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  runMigrations(config.dbPath);
  const handle = openDb(config.dbPath);

  // find the mentor by name (case-insensitive); create one on first use so
  // the quickstart one-liner works against a fresh database
  const name = args.mentor;
  const existing = handle.db.select().from(mentors).all().find(
    (row) => row.name.toLowerCase() === name.toLowerCase(),
  );
  const mentorId = existing?.id ?? `men_${nanoid(12)}`;
  if (!existing) {
    handle.db.insert(mentors).values({ id: mentorId, name, bio: null }).run();
    console.log(`[ingest] created mentor "${name}" (${mentorId})`);
  }

  const isUrl = /^https?:\/\//i.test(args.target);
  const kind: SourceKind | null = args.kind ?? (isUrl ? "web_article" : null);
  let bytes: Uint8Array | undefined;
  let fileName: string | undefined;
  if (!isUrl) {
    const filePath = resolve(args.target);
    if (!existsSync(filePath)) {
      console.error(`[ingest] file not found: ${filePath}`);
      process.exit(2);
    }
    bytes = new Uint8Array(readFileSync(filePath));
    fileName = filePath.split("/").at(-1);
  }

  const result = await registerSource({
    db: handle,
    mentorId,
    bytes,
    fileName,
    url: isUrl ? args.target : undefined,
    title: args.title,
    kind: kind ?? undefined,
  });

  if (result.deduped) {
    const source = getSource(handle, result.sourceId);
    console.log(
      `[ingest] already ingested (source ${result.sourceId}, status ${source?.status ?? "?"}); nothing to do`,
    );
    process.exit(0);
  }

  // run the queue inline until our job settles (wall-budget requeues need
  // another drain pass; cap the passes so a stuck job cannot spin forever)
  const jobId = result.jobId as string;
  for (let pass = 0; pass < 20; pass += 1) {
    await drainJobs(handle);
    const job = getJob(handle, jobId);
    if (job && job.state !== "queued" && job.state !== "running") break;
  }
  const job = getJob(handle, jobId);
  const source = getSource(handle, result.sourceId);
  const stats = passageStats(handle, result.sourceId);
  const summary =
    `source ${result.sourceId} status=${source?.status ?? "?"} ` +
    `pages=${countPages(handle, result.sourceId)} passages=${stats.total} knus=${countKnus(handle, result.sourceId)}`;
  if (job?.state === "done") {
    console.log(`[ingest] ${summary}`);
    process.exit(source?.status === "ready" || source?.status === "partial" ? 0 : 1);
  }
  console.error(`[ingest] job ${jobId} ended as ${job?.state ?? "?"}: ${job?.error ?? "unknown error"}`);
  process.exit(1);
}

try {
  await main();
} catch (error) {
  if (error instanceof RegisterError) {
    console.error(`[ingest] ${error.message}`);
    process.exit(2);
  }
  console.error(`[ingest] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
