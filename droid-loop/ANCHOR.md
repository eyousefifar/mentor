# ANCHOR - read me every cycle

Purpose: a fixed point so the implementation agent never loses sight of what this system is and which rules are absolute. If context was compacted or you feel lost, start here.

## What is being built (one paragraph)

A single-user, local-first advisor chatbot. User ingests mentor sources (PDF books, YouTube speeches, markdown notes, web articles). Ingestion runs the agentic chunker (sentence chunks -> passages -> agent correlates siblings -> extracts atomic facts with page/line locators -> optimized knowledge units). At query time, a retrieval agent searches KNUs + passages (hybrid FTS5+vector, RRF), judges sufficiency, optionally reads full pages, then synthesizes per-mentor perspective cards with verbatim, verified quotes, surfaced disagreement, and a Socratic path (assess -> de-escalate -> options -> user decides). Durable memory about the user (Extract->Decide->Ops, temporal validity) plus a weekly reflection job. Spec: `docs/00-09`. UI spec: `docs/10`. Agent layer: `docs/11`.

## Absolute invariants

1. Quotes must match stored passage text exactly; locators come from extractors, never generators. Citation verification is code.
2. Passages = only citable evidence. Knowledge units are derived search input.
3. All LLM/embedding calls via `src/providers` (OpenAI-compatible: llama.cpp chat :8080 + embeddings :8081 on `192.168.254.13`; Z.AI `glm-5.3-flash`; AvalAI DeepSeek). `MOCK_PROVIDERS=1` = deterministic tests.
4. Budgets (searches/hops/tokens/wall time) enforced in code; overrun -> honest `meta.mode` (`grounded|partial|outside`).
5. SQLite (bun:sqlite, WAL) is the only truth; FTS5 + sqlite-vec are rebuildable projections. Jobs checkpoint per batch (resume, not restart).
6. Type gate: `bun check` (Bun-native). Tests: `bun test`. E2E: Playwright with `data-testid` hooks from `docs/10`, artifacts in `runs/` (never committed).
7. Cloud keys only in `.env`; never in tests; never logged.
8. Every prompt is versioned (`prompt@name:vN`); every agent run logs to `agent_runs` (model, prompt v, usage, trace).

## Current phase (update only on phase change)

- Phase: 0 (not started)
- Next milestone: Phase 0 scaffold per `docs/09` + loop files wired (`.gitignore` has `runs/`, `data/`, `.env`).

## Where things live

| Thing | Path |
| --- | --- |
| Spec docs | `docs/00-PRODUCT.md` ... `docs/09-IMPLEMENTATION-PLAN.md` |
| UI + agent decisions | `docs/10-UI.md`, `docs/11-AGENT-CODE.md` |
| Loop state | `droid-loop/STATE.md`, `droid-loop/TODO.md`, `droid-loop/LESSONS.md` |
| Cycle artifacts | `runs/<timestamp>/` |
| Data (db, uploads) | `data/` (gitignored) |
