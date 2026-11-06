# 09 - Implementation Plan (phased, acceptance-gated)

Each phase ends with its acceptance criteria green. Phases are ordered so every phase ships something runnable.

## Phase 0 - Scaffold (half a day)

- `bun init`, TS strict, elysia + zod + drizzle + bun:sqlite, vite react app skeleton (`@tailwindcss/vite`, `@import "tailwindcss"`), `.env.example`, `data/` dir, eslint+prettier. `git init` if the tree is not yet a repo. `.gitignore` covers `.env`, `data/`, `runs/`.
- Migrations: all truth tables (01-ARCHITECTURE schema) incl. `pages`, `memory_events`, `themes`, `eval_runs`, and the memory columns (`type`, `superseded_by`, `decay_class`, `predicate`, `last_accessed`) plus `sessions.mode`. FTS5 and `vec0` are raw SQL, not drizzle tables.
- Playwright smoke: `e2e/health.spec.ts` asserts `/api/health` and the empty shell `composer`. `bun run e2e` exists from this phase on.
- **Accept**: `bun run dev:api` serves `/api/health`; `bun run db:migrate` idempotent; `bun check`, `bun test`, and `bun run e2e` green.

## Phase 1 - Providers and storage spine (1 day)

- `src/providers`: OpenAI-compatible adapter over `ai` + `@ai-sdk/openai-compatible`; three configs (llamacpp/z.ai/avalai); usage logging; retry w/ backoff; redacted traces. Read `message.content` only. Drop `reasoning_content`. Structured output uses `generateText` + `Output.object`. Do not call `generateObject`.
- `scripts/sixpath/` holds the systemd units (`--embedding --pooling last` on 8081). A human installs them. Agents do not SSH.
- Repositories over truth tables; SQLite pragmas from 06; embedding cache table keyed by `sha256(model + dim + role + text)`.
- **Accept**: mock chat completion and mock embedding are deterministic under `MOCK_PROVIDERS=1`; usage rows land in `agent_runs`; embedding cache hits on a repeat call with the same role; a test proves no outbound socket in mock mode. Live calls against the three providers are a manual smoke when keys and the LAN host are up.

## Phase 2 - Deterministic ingestion (2 days)

- `src/ingest` adapters: PDF (unpdf + line derivation), markdown (mdast), youtube (youtube-transcript), web (readability+linkedom+turndown). Each returns `SourceDoc` with pages/locators; coverage + warnings (`partial`, scans marked `ocr_unsupported`).
- Sentence chunker + passage builder (03 stage 2) with fixture corpus tests.
- Job queue (SQLite `jobs`, checkpoints, p-limit pool), `POST /sources`, `GET /sources/:id`.
- Persian fixture: a multi-sentence Persian passage yields more than one sentence (`sbd`, else `Intl.Segmenter`).
- **Accept**: committed fixtures (one PDF, one markdown, one saved caption file, one saved HTML article) produce passages whose page/line locators match the fixture oracle; kill -9 mid-ingest resumes; re-ingest of the same file is a no-op. Live YouTube or URL fetches are a manual smoke, not the gate.

## Phase 3 - Agentic chunker (3 days)

- Stage 3 embed (Qwen3-Embedding via llama.cpp; query-side instruction prefix), stage 4 sibling search, stage 5 contextualize+extract (local model, zod schema, escalation path to cloud), stage 6 merge/dedup, stage 7 projections (FTS5 + knu_vec).
- Budgets + escalation + checkpointing per 03; `sources.status` transitions; coverage reporting.
- **Accept**: end-to-end ingest of a committed chapter fixture under `MOCK_PROVIDERS=1`: >=90% of KNU locators resolve to the fixture's page oracle; dedup merges obvious duplicates; budgets enforced (unit tests with a fake clock); cloud escalation triggers on injected low-confidence output.

## Phase 4 - Retrieval and advisor core (3 days)

- `src/search`: FTS5+vec hybrid, RRF k=60, per-mentor retrieval, optional rerank behind flag.
- `src/agent`: rewrite (cache), judge (rubric), page-fetch tool, loop with loop-detection, budget enforcement; synthesis prompt; exact quote verifier; AI SDK 7 UI-message stream; `POST /chat`; messages + `quotes` persisted; safety path.
- **Accept**: scripted situation question -> streamed answer with >=2 mentor perspectives, >=2 verified quotes, disagreement surfaced when present; `assess` mode asks <=2 questions and gives no options; forced thin-corpus case -> `meta.mode="outside"`; quote verifier drops an injected fake quote.

## Phase 5 - Memory (2 days)

- Extract->Decide->Ops after exchange + at session close; temporal fields; dedup; flagged low-confidence; injection block (600 tok, relevance gate); boundaries as hard filters; reflection job (croner) with digest/patterns/consolidation/decay; `/memory` endpoints.
- **Accept**: memory fixture suite from 08 green end-to-end; memory block visible in a debug UI route; supersede path leaves audit rows.

## Phase 6 - Web UI (2-3 days)

- Chat with UI-message streaming, mode switcher, citation chips -> passage panel (page text + highlight), mentors & sources manager (upload, progress, coverage), memory list (keep/discard flagged facts), jobs view.
- **Accept**: `e2e/journey.spec.ts` passes on fixtures: upload two sources, ask, open a citation chip (`data-passage-id`), the panel highlight equals the stored quote, memory grows after the second session. Screenshots cover empty, streaming, citation, sources, memory, jobs, and dark.

## Phase 7 - Eval and perf (2 days)

- Eval suites from 08 wired into `bun test` + `eval_runs`; `perf:report` with the 06 latency table; fixture labeling session (30-100 retrieval pairs).
- The Playwright harness already exists (Phase 0). This phase adds the numeric gates and keeps writing `runs/<ts>/` artifacts (screenshots, server log tail, console dump, `agent_runs` export).
- `bun run optimize` may exist as a stub that exits with a clear message until eval fixtures are present. Do not block this phase on `@ax-llm/ax`.
- **Accept**: citation validity >= 0.95 on the fixture set; hit@5 baseline recorded in `eval_runs`; when the LAN models are warm, p95 first token < 2.5s and full answer < 15s. When the host is down, record the skip in STATE. The mock suite stays green either way.

## Phase 8 - Hardening (1-2 days)

- Crash/kill tests, provider outage behavior (cloud down -> local-only degraded mode + honest `meta`), reindex with changed content (lineage preserved), Persian-source smoke (Qwen3-Embedding).
- **Accept**: chaos suite green; README quickstart verified on a clean clone.

## Order-critical notes for the implementing agent

- Build 02 before 03: locators are the spine; every later stage assumes correct page/line data.
- Keep `src/search` pure: deterministic functions over db - the judge/agent wraps it, never replaces it.
- The quote verifier and the safety path are code, not prompts. Do not let them drift into prompt-only behavior.
- Pin model tags per environment in `.env` (`MODEL_EXTRACTION`, `MODEL_SYNTHESIS`, `EMBED_MODEL`) - never hardcode in code.
