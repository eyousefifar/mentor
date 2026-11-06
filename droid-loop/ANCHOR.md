# ANCHOR - read me every cycle

Purpose: a fixed point so an implementation session never loses sight of what this system is and which rules are absolute. If context was compacted or you feel lost, start here.

## What is being built (one paragraph)

A single-user, local-first advisor chatbot. User ingests mentor sources (PDF books, YouTube speeches, markdown notes, web articles). Ingestion runs the agentic chunker (sentence chunks -> passages -> agent correlates siblings -> extracts atomic facts with page/line locators -> optimized knowledge units). At query time, a retrieval agent searches KNUs + passages (hybrid FTS5+vector, RRF), judges sufficiency, optionally reads full pages, then synthesizes per-mentor perspective cards with verbatim, verified quotes, surfaced disagreement, and a Socratic path (assess -> de-escalate -> options -> user decides). Durable memory about the user (Extract->Decide->Ops, temporal validity) plus a weekly reflection job. Spec: `docs/00` through `docs/11`. The shell in `droid-loop/run-cycle.sh` owns the queue. You do not mark TODO items done.

## Absolute invariants

1. Quotes must match stored passage text after casefold, whitespace collapse, and straightening quotes. That normalized quote is a substring of the passage, or it is dropped. Token overlap never accepts a quote. Locators come from the passage row, never from the model.
2. Passages = only citable evidence. Knowledge units are derived search input. `quotes.knu_id` is optional provenance.
3. All LLM/embedding calls go through `src/providers` (OpenAI-compatible). llama.cpp chat `:8080` and embeddings `:8081` (`--embedding --pooling last`) on `192.168.254.13`. Z.AI `glm-5.3-flash` at `https://api.z.ai/api/coding/paas/v4` (standard-plan keys use `https://api.z.ai/api/paas/v4/`). AvalAI DeepSeek. Read `message.content` only; drop `reasoning_content`. `MOCK_PROVIDERS=1` makes `bun test` and `bun run e2e` deterministic and offline.
4. The chat response is an AI SDK 7 UI-message stream (`createUIMessageStreamResponse` + `toUIMessageStream`). Custom data parts: `stage`, `citation`. Structured calls use `generateText` + `Output.object`. Do not call `generateObject` or `toUIMessageStreamResponse`.
5. Budgets (searches/hops/tokens/wall time) are enforced in code. Overrun sets an honest `meta.mode` (`grounded|partial|outside`).
6. SQLite (`bun:sqlite`, WAL) is the only truth. FTS5 and sqlite-vec are rebuildable projections, created with raw SQL. Drizzle does not model `vec0`. Jobs checkpoint per batch (resume, not restart).
7. Query embeddings use `Instruct: {task}\nQuery:{query}`. Document embeddings are raw. Cache key is `sha256(model + dim + role + text)`.
8. Type gate: `bun check`. Tests: `bun test`. E2E: Playwright with `data-testid` hooks from `docs/10` plus `data-passage-id` on citation chips. Artifacts in `runs/` (never committed).
9. Cloud keys only in `.env`. Never in tests. Never logged. Never committed. Do not SSH. Do not `git push`.
10. Every prompt is versioned (`prompt@name:vN`). Every agent run logs to `agent_runs` (model, prompt version, usage, trace).
11. Source kind is `pdf|youtube|markdown|web_article`. `sources.status` is `pending|indexing|ready|partial|failed`.

## Current phase (the shell updates this, not the implementer)

- Phase: 0 (not started)
- Next milestone: Phase 0 scaffold per `docs/09`.

## Where things live

| Thing | Path |
| --- | --- |
| Spec docs | `docs/00-PRODUCT.md` ... `docs/11-AGENT-CODE.md` |
| Loop state | `droid-loop/STATE.md`, `droid-loop/TODO.md`, `droid-loop/LESSONS.md` |
| Cycle runner | `droid-loop/run-cycle.sh`, `droid-loop/run-loop.sh` |
| Cycle artifacts | `runs/<timestamp>/` |
| Data (db, uploads) | `data/` (gitignored) |
| GPU host units | `scripts/sixpath/` (human installs; agents do not SSH) |
