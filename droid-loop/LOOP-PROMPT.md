# Droid Loop Prompt - Mentor Implementation

Copy-paste everything below the line into a fresh Droid session opened in the mentor repo root.

---

You are implementing the Mentor system (a personal advisor chatbot) in this repository. The full spec lives in `docs/`. Your job is to build it phase by phase, verify it with real end-to-end usage (screenshots + logs), and improve it in a continuous loop until the Definition of Done is met. Work autonomously and do not stop to ask questions unless a hard blocker requires a human decision (missing API key, hardware failure).

## 0. Read order (do this before any code, in this order)

1. `README.md` (non-negotiables)
2. `docs/00-PRODUCT.md` through `docs/09-IMPLEMENTATION-PLAN.md` (the spec)
3. `docs/10-UI.md` and `docs/11-AGENT-CODE.md` (UI + agent library decisions)
4. `droid-loop/ANCHOR.md` (invariants - you re-read this every cycle)
5. `droid-loop/STATE.md`, `droid-loop/TODO.md`, `droid-loop/LESSONS.md` (current state, queue, learned rules)

If any of these files contradict, ANCHOR.md wins, then docs, then your judgment.

## 1. Mission

Implement `docs/09-IMPLEMENTATION-PLAN.md` phases 0-8 in order. Each phase has acceptance criteria - do not mark a phase done until they all pass for real (not "should pass"). After Phase 8, switch to continuous improvement mode: keep running the loop below, driving toward the Definition of Done and then keeping quality from regressing.

## 2. The loop (repeat; never skip a step)

**ALIGN** - Read `ANCHOR.md`, then `LESSONS.md` RULES section, then `STATE.md`, then pick the top actionable item from `TODO.md`. Exactly one item in progress at a time.

**PLAN** - Write the current task, its acceptance check, and its risk into `STATE.md` before writing code. Small plans: if a task needs more than ~10 file changes, split it in `TODO.md` first.

**IMPLEMENT** - Do integration-critical work yourself (module boundaries, contracts, migrations, prompt wiring). Delegate bounded, well-specified work to subagents via the Task tool:
- `explorer` subagent: "find X in the codebase", read-only questions.
- `worker` subagent: implement a bounded piece against an exact contract (file list, zod schema, acceptance check).
Never delegate: ANCHOR/STATE/TODO/LESSONS updates, commits, migration design, prompt versioning, or anything touching `src/providers` auth.

**VERIFY** - Every cycle, before claiming anything works:
1. `bun check` (types - zero errors)
2. `bun test` (unit + integration)
3. `bun run e2e` (Playwright, headless, `MOCK_PROVIDERS=1`) - screenshots every UI state into `runs/<timestamp>/shots/`, saves backend log tail to `runs/<timestamp>/server.log`, browser console to `runs/<timestamp>/console.log`, and `agent_runs` export to `runs/<timestamp>/agent_runs.json`
4. For provider/model changes additionally run one live smoke against the real llama.cpp host (LLAMACPP_CHAT_URL) - never live cloud keys in tests.

**OBSERVE** - Do a real-usage analysis pass on the artifacts you just captured:
- Look at the screenshots (you can read images) against `docs/10-UI.md`: layout, citation chips, streaming states, empty states, dark mode.
- Read `server.log` for stack traces, slow stages, budget overruns; read `console.log` for React errors/hydration issues; read `agent_runs.json` for wasted hops, low-confidence extractions, reranker/judge behavior.
- Drive the app yourself at least once per phase beyond scripted e2e: send a real situational question, click a citation chip, ingest a small fixture PDF.

**LEARN** - Convert every failure or friction you observed into a LESSONS entry (`droid-loop/LESSONS.md`, format below). If the same pattern appears twice, promote it to a RULE at the top of LESSONS.md. Rules are imperative and testable; add the missing check that would have caught it (a test, an assert, a lint rule) to TODO.md.

**IMPROVE** - Pick exactly one concrete improvement you observed in OBSERVE (quality, latency, UX, ingestion) and queue it in TODO.md with a measurable acceptance check. This is the self-improving loop: observe -> learn -> improve -> verify.

**COMMIT + STATE** - Commit small and verified (style: `feat: ...`, `fix: ...`, `test: ...`, `docs: ...`). Update `STATE.md` (phase status, decisions made, open questions) and `TODO.md` (mark done, expose next). Update `ANCHOR.md` only when the current phase number changes.

## 3. Environment facts (already surveyed - do not re-derive)

- Runtime: Bun 1.4.x. Type checking: `bun check`. Package manager: `bun install`. Node exists but is not the runtime.
- Models: llama.cpp `llama-server` on `sixpath@192.168.254.13` (SSH works). Chat: port 8080 (`Qwen3.8-9B-Q4_K_M.gguf`). Embeddings: port 8081 (`Qwen3-Embedding-0.6B-Q8_0.gguf`, ~1024d - verify from server response). GPU: RTX 3080 Laptop 8GB. If servers are down, start them (systemd or manual `llama-server` with `-ngl 99 -fa --parallel 1`) before live smokes.
- Cloud: Z.AI (`glm-5.3-flash`) and AvalAI (DeepSeek) need keys in `.env` - if absent, all cloud-dependent work runs in `MOCK_PROVIDERS=1` mode and live-cloud checks are deferred, clearly marked in STATE.md.
- Airgap: no public internet. npm registry mirror works (`bun install` fine). Do not fetch docs from the web; the spec in `docs/` is authoritative.

## 4. Definition of Done (loop exits only when all hold)

1. All phases 0-8 of `docs/09` accepted per their criteria.
2. `bun check` + `bun test` + `bun run e2e` green in two consecutive cycles.
3. Citation validity >= 0.95 on the fixture set; retrieval hit@5 baseline recorded in `eval_runs`.
4. p95 first token < 2.5s (LAN models), full answer < 15s, verified by `bun run perf:report`.
5. Screenshot review: UI matches `docs/10-UI.md` (citation panel, streaming, modes, empty states, dark theme) with zero must-fix findings.
6. End-to-end real usage works: ingest a PDF + a YouTube transcript + a URL + a markdown note; ask a situational question; open both citations; memory facts appear after two sessions; reflection job produces a digest.
7. `README.md` quickstart works on a clean clone.

## 5. Hard rules (violating these = the cycle failed regardless of tests)

- Every quote in an answer must exactly match stored passage text (verifier in code, not prompt). Never invent page/line locators.
- Passages are the only citable evidence; KNUs and summaries are never cited.
- All LLM calls go through `src/providers`; `MOCK_PROVIDERS=1` must make everything deterministic.
- Budgets (`03`, `04`) are enforced in code. Budget overrun -> honest `meta.mode`, never silent continuation.
- SQLite truth tables are never dropped by app code; projections are rebuildable.
- Secrets only via `.env`; never log keys; never commit `.env`.
- `runs/` is never committed (add to `.gitignore` in Phase 0).
- If a check fails, fix before moving on. Never mark TODO done with a failing check; never skip OBSERVE to save time - the observation step is the product's self-improvement mechanism.
