# 09 - Implementation Plan (phased, acceptance-gated)

Each phase ends with its acceptance criteria green. Phases are ordered so every phase ships something runnable.

## Phase 0 - Scaffold (half a day)

- `bun init`, TS strict, elysia + zod + drizzle + bun:sqlite, vite react app skeleton, `.env.example`, `data/` dir, eslint+prettier.
- Migrations: all truth tables (01-ARCHITECTURE schema) incl. `memory_events`, `themes`, `eval_runs`.
- **Accept**: `bun run dev:api` serves `/api/health`; `bun run db:migrate` idempotent; CI (typecheck + `bun test`) green on empty tests.

## Phase 1 - Providers and storage spine (1 day)

- `src/providers`: OpenAI-compatible adapter over `ai` + `@ai-sdk/openai-compatible`; three configs (llamacpp/z.ai/avalai); usage logging; retry w/ backoff; redacted traces. Also stand up `llama-server` chat (8080) + embedding (8081) on sixpath as systemd services.
- Repositories over truth tables; SQLite pragmas from 06; embedding cache table.
- **Accept**: chat completion against all three providers from a scratch script; usage rows land in `agent_runs`; embedding cache hit on repeat call.

## Phase 2 - Deterministic ingestion (2 days)

- `src/ingest` adapters: PDF (unpdf + line derivation), markdown (mdast), youtube (youtube-transcript), web (readability+linkedom+turndown). Each returns `SourceDoc` with pages/locators; coverage + warnings (`partial`, scans marked `ocr_unsupported`).
- Sentence chunker + passage builder (03 stage 2) with fixture corpus tests.
- Job queue (SQLite `jobs`, checkpoints, p-limit pool), `POST /sources`, `GET /sources/:id`.
- **Accept**: ingest one PDF + one md + one YT transcript + one URL -> passages with correct page/line locators verified by spot-check; kill -9 mid-ingest -> resume completes; re-ingest same file -> no-op.

## Phase 3 - Agentic chunker (3 days)

- Stage 3 embed (Qwen3-Embedding via llama.cpp; query-side instruction prefix), stage 4 sibling search, stage 5 contextualize+extract (local model, zod schema, escalation path to cloud), stage 6 merge/dedup, stage 7 projections (FTS5 + knu_vec).
- Budgets + escalation + checkpointing per 03; `sources.status` transitions; coverage reporting.
- **Accept**: end-to-end ingest of a real book chapter: >=90% of KNU locators resolve to correct pages (manual sample of 30); dedup merges obvious duplicates; budgets enforced (unit tests with fake clock); cloud escalation triggers on injected low-confidence output.

## Phase 4 - Retrieval and advisor core (3 days)

- `src/search`: FTS5+vec hybrid, RRF k=60, per-mentor retrieval, optional rerank behind flag.
- `src/agent`: rewrite (cache), judge (rubric), page-fetch tool, loop with loop-detection, budget enforcement; synthesis prompt; quote verifier; SSE protocol; `POST /chat`; messages + `quotes` persisted; safety path.
- **Accept**: scripted situation question -> streamed answer with >=2 mentor perspectives, >=2 verified quotes, disagreement surfaced when present; `assess` mode asks <=2 questions and gives no options; forced thin-corpus case -> `meta.mode="outside"`; quote verifier drops an injected fake quote.

## Phase 5 - Memory (2 days)

- Extract->Decide->Ops after exchange + at session close; temporal fields; dedup; flagged low-confidence; injection block (600 tok, relevance gate); boundaries as hard filters; reflection job (croner) with digest/patterns/consolidation/decay; `/memory` endpoints.
- **Accept**: memory fixture suite from 08 green end-to-end; memory block visible in a debug UI route; supersede path leaves audit rows.

## Phase 6 - Web UI (2-3 days)

- Chat with SSE rendering, mode switcher, citation chips -> passage panel (page text + highlight), mentors & sources manager (upload, progress, coverage), memory list (keep/discard flagged facts), jobs view.
- **Accept**: the full journey (00-PRODUCT) passes manually: add Sun Tzu PDF + one Peterson transcript, ask a work-conflict question, open both citations, see memory grow after two sessions.

## Phase 7 - Eval and perf (2 days)

- Eval suites from 08 wired into `bun test` + `eval_runs`; `perf:report` with the 06 latency table; fixture labeling session (30-100 retrieval pairs).
- Playwright e2e harness (`bun run e2e`, headless, `MOCK_PROVIDERS=1`): asserts the `data-testid` hooks from `10`, captures screenshots + server log tail + console dump + `agent_runs` export into `runs/<ts>/` - the artifacts the Droid loop's OBSERVE step consumes.
- **Accept**: citation validity >= 0.95 on the fixture set; hit@5 baseline recorded; p95 first token < 2s locally with warm models.

## Phase 8 - Hardening (1-2 days)

- Crash/kill tests, provider outage behavior (cloud down -> local-only degraded mode + honest `meta`), reindex with changed content (lineage preserved), Persian-source smoke (Qwen3-Embedding).
- **Accept**: chaos suite green; README quickstart verified on a clean clone.

## Order-critical notes for the implementing agent

- Build 02 before 03: locators are the spine; every later stage assumes correct page/line data.
- Keep `src/search` pure: deterministic functions over db - the judge/agent wraps it, never replaces it.
- The quote verifier and the safety path are code, not prompts. Do not let them drift into prompt-only behavior.
- Pin model tags per environment in `.env` (`MODEL_EXTRACTION`, `MODEL_SYNTHESIS`, `EMBED_MODEL`) - never hardcode in code.
