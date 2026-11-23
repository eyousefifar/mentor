# Mentor

A personal advisor chatbot. You feed it your mentors' sources (books, speeches, notes, articles). When you face a situation (work, dating, management), it researches what your mentors actually said, cites them with page/line precision, helps you calm down, assess, and decide for yourself.

**Status:** implemented and acceptance-gated through the phase plan in `docs/09` (the `bun check` / `bun test` / `bun run e2e` gates run on every cycle). The docs in `docs/` remain the contract; `droid-loop/STATE.md` tracks where the build stands.

## The stack in one line

Bun + TypeScript (type-checked by Bun's native `bun check`) + Elysia + SQLite (FTS5 + sqlite-vec) + local models via llama.cpp on the LAN (Qwen3.8-9B chat, Qwen3-Embedding on `sixpath@192.168.254.13`) + OpenAI-compatible cloud (Z.AI `glm-5.3-flash`, AvalAI DeepSeek) + React/Vite web UI.

## Doc map (read in order)

| Doc | What it owns |
| --- | --- |
| `docs/00-PRODUCT.md` | Vision, users, journeys, functional requirements |
| `docs/01-ARCHITECTURE.md` | Components, data flow, module layout, storage schema, API surface |
| `docs/02-TECH-STACK.md` | Pinned libraries, versions, provider config, rationale |
| `docs/03-AGENTIC-CHUNKER.md` | The ingestion pipeline: sentence chunk -> embed -> agent correlate -> fact extract -> knowledge units |
| `docs/04-RETRIEVAL-AND-ADVISOR.md` | Query-time: hybrid search, agentic retrieval loop, decide-to-read-pages, mentor synthesis, Socratic protocol |
| `docs/05-MEMORY.md` | Durable personal memory: Extract->Decide->Ops, temporal facts, reflection job |
| `docs/06-PERFORMANCE.md` | Latency budgets, caching, model routing, ingestion parallelism |
| `docs/07-PROMPTS.md` | Every prompt template, versioned |
| `docs/08-BEST-PRACTICES.md` | Eval harness, citation integrity, testing, security |
| `docs/09-IMPLEMENTATION-PLAN.md` | Phased build plan with acceptance criteria |
| `docs/10-UI.md` | Chat UI/UX spec: layout, stack, citation interaction, e2e test hooks |
| `docs/11-AGENT-CODE.md` | Agent libraries: AI SDK runtime loops + Ax prompt optimization |
| `docs/research/` | Raw research appendices (package verification, algorithm survey), dated |
| `droid-loop/` | Cycle scripts, prompts, ANCHOR/STATE/TODO/LESSONS. The shell owns the queue |
| `AGENTS.md` | Rules every Droid session reads |

## Non-negotiables for implementing agents

1. Every quote in an answer must exactly match stored passage text. No paraphrased quotes. If verification fails, drop the quote and say so.
2. Never invent page/line locators. Locators come from the extractor, never from the generator.
3. Passages are the only citable evidence. Optimized knowledge units are derived search input.
4. All LLM calls go through the provider adapter (`src/providers`). No direct `fetch` to a provider from other modules.
5. Extraction and indexing run under hard budgets (searches, tokens, wall time). Budgets live in `docs/03-AGENTIC-CHUNKER.md`.
6. SQLite is the single source of truth. Rebuildable projections (FTS, vectors) may be dropped and rebuilt at any time.
7. Jobs are checkpointed. A crash must resume, not restart a source from zero.
8. Secrets only via `.env`. Never log keys, never commit them.

## Dev quickstart

Live demo on this Mac: chat is Z.AI `glm-5.3-flash` (coding-plan OpenAI base). Embeddings are local MLX, Qwen3-Embedding-0.6B, 1024 dimensions, on `127.0.0.1:8081`. Tests stay on the mock and do not call either.

```bash
bun install
bun run embed             # first start downloads the MLX model; leave it running
# .env: ZAI_API_KEY set, MOCK_PROVIDERS unset, MENTOR_DB_PATH=data/demo.sqlite
#       LLAMACPP_EMBED_URL=http://127.0.0.1:8081/v1
bun run dev:api           # Elysia API on :3000, serves built frontend
bun run dev:web           # Vite dev server on :5173 (proxies /api to :3000)
bun run ingest ./fixtures/phase2/notes.md --mentor "Sun Tzu"
bun run reflect           # run the reflection job manually
bun test                  # MOCK_PROVIDERS=1, offline
bun run e2e               # MOCK_PROVIDERS=1, offline
```

Implementation agents run through `droid-loop/run-loop.sh` (one fresh Droid exec per task, GLM-5.3-Flash, shell grader). See `AGENTS.md`.
