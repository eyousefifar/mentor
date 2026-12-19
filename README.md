<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/light.svg">
    <img alt="Mentor — Advice grounded in your mentors' own words, cited to the page and line." src="docs/assets/readme/dark.svg" width="100%">
  </picture>
</p>

**A personal advisor that answers from your mentors' actual words.** Feed it books, talks, speeches, notes, and articles. When you face a situation — work, dating, management — it researches what your mentors said, cites it to the page and line, and helps you calm down, assess, and decide for yourself.

Not a generic chatbot wearing a persona. A retrieval and reasoning system whose every quote is checked against the source text before you see it.

## Why you can trust the citations

1. **Every quote must exactly match stored passage text.** No paraphrased quotes. If verification fails, the quote is dropped and the answer says so.
2. **Locators come from the extractor, never from the generator.** Page and line references are never invented.
3. **Passages are the only citable evidence.** Knowledge units are derived search input, not sources.
4. **One provider adapter.** All LLM calls go through `src/providers` — no stray `fetch` calls.
5. **Hard budgets.** Extraction and indexing run under token, search, and wall-time budgets.
6. **SQLite is the single source of truth.** FTS and vector projections are rebuildable at any time.
7. **Checkpointed jobs.** A crash resumes; it never restarts a source from zero.
8. **Secrets only via `.env`.** Never logged, never committed.

## How it works

```
Sources (books, talks, notes, articles)
   │
   ▼  Ingestion: sentence chunk → embed → agent coreference → fact extract → knowledge units
SQLite  ──  passages + FTS5 + sqlite-vec projections + temporal memory
   │
   ▼  Ask: hybrid search → agentic retrieval loop → decide which pages to read
Answer  ──  mentor synthesis (Socratic) + verified quotes + page/line citations
```

- **Ingestion pipeline:** [`docs/03-AGENTIC-CHUNKER.md`](docs/03-AGENTIC-CHUNKER.md)
- **Retrieval and advisor:** [`docs/04-RETRIEVAL-AND-ADVISOR.md`](docs/04-RETRIEVAL-AND-ADVISOR.md)
- **Durable personal memory:** [`docs/05-MEMORY.md`](docs/05-MEMORY.md)
- **Prompts and evals:** [`docs/07-PROMPTS.md`](docs/07-PROMPTS.md), [`docs/08-BEST-PRACTICES.md`](docs/08-BEST-PRACTICES.md)

## Stack

Bun + TypeScript (type-checked by `bun check`) · Elysia · SQLite (FTS5 + sqlite-vec) · local models via llama.cpp (chat and Qwen3-Embedding) · any OpenAI-compatible provider through the adapter · React + Vite web UI.

## Quickstart

```bash
bun install
cp .env.example .env          # set a chat provider key; leave MOCK_PROVIDERS unset for live use

bun run embed                 # optional local embeddings (first run downloads the model); keep it running
bun run dev:api               # Elysia API on :3000, serves the built frontend
bun run dev:web               # Vite dev server on :5173 (proxies /api to :3000)

bun run ingest ./fixtures/phase2/notes.md --mentor "Sun Tzu"
bun run reflect               # run the memory reflection job manually
```

Tests stay offline and never call a provider or the network:

```bash
bun run check                 # typecheck
bun test                      # MOCK_PROVIDERS=1, offline
bun run e2e                   # MOCK_PROVIDERS=1, offline
```

## Status

Implemented and acceptance-gated through the phase plan in [`docs/09-IMPLEMENTATION-PLAN.md`](docs/09-IMPLEMENTATION-PLAN.md). `bun check`, `bun test`, and `bun run e2e` run on every cycle; the docs in `docs/` remain the contract, and `droid-loop/STATE.md` tracks where the build stands.

## Documentation map

| Doc | What it owns |
| --- | --- |
| [`docs/00-PRODUCT.md`](docs/00-PRODUCT.md) | Vision, users, journeys, functional requirements |
| [`docs/01-ARCHITECTURE.md`](docs/01-ARCHITECTURE.md) | Components, data flow, module layout, storage schema, API |
| [`docs/02-TECH-STACK.md`](docs/02-TECH-STACK.md) | Pinned libraries, versions, provider config, rationale |
| [`docs/03-AGENTIC-CHUNKER.md`](docs/03-AGENTIC-CHUNKER.md) | The ingestion pipeline |
| [`docs/04-RETRIEVAL-AND-ADVISOR.md`](docs/04-RETRIEVAL-AND-ADVISOR.md) | Hybrid search, agentic retrieval, mentor synthesis |
| [`docs/05-MEMORY.md`](docs/05-MEMORY.md) | Durable personal memory: facts, reflection, temporal queries |
| [`docs/06-PERFORMANCE.md`](docs/06-PERFORMANCE.md) | Latency budgets, caching, model routing, ingest parallelism |
| [`docs/07-PROMPTS.md`](docs/07-PROMPTS.md) | Versioned prompt templates |
| [`docs/08-BEST-PRACTICES.md`](docs/08-BEST-PRACTICES.md) | Eval harness, citation integrity, testing, security |
| [`docs/09-IMPLEMENTATION-PLAN.md`](docs/09-IMPLEMENTATION-PLAN.md) | Phased build plan with acceptance criteria |
| [`docs/10-UI.md`](docs/10-UI.md) | Chat UI/UX spec and citation interaction |
| [`docs/11-AGENT-CODE.md`](docs/11-AGENT-CODE.md) | Agent runtime loops and prompt optimization |

## License

MIT. See [`LICENSE`](LICENSE).
