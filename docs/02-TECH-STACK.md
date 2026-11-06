# 02 - Tech Stack

All versions verified against the npm registry mirror on 2026-11-01. Prefer JS/WASM-only packages. No native node-gyp modules. One dependency per concern.

## Runtime and language

| Choice | Version | Why |
| --- | --- | --- |
| Bun | 1.4.x (installed: 1.4.4) | User requirement; `bun:sqlite` built-in; fast cold start |
| TypeScript | type-checked by Bun's native `bun check` | Type checking is Bun-internal: multi-core, tsc-equivalent errors, tsconfig-aware (verified on installed 1.4.4). No `tsc` in CI or pre-commit. The `typescript` npm package is optional; pin `~5.9.3` only if a tool demands a `tsc` binary. Do not adopt the 7.x native-compiler workflows |

## Server, API, validation

| Package | Verified version | Role |
| --- | --- | --- |
| `elysia` | 1.4.30 | HTTP framework, SSE support, static serving |
| `@elysiajs/cors` | 1.4.2 | Dev CORS for Vite |
| `@elysiajs/static` | 1.4.10 | Serve built frontend |
| `@elysiajs/openapi` | 1.4.16 | API docs |
| `zod` | 4.6.7 | All prompt-output and request validation |
| `dotenv` | 18.0.9 | Config (Bun also auto-loads `.env`; keep for clarity) |

## Data and vectors

| Package | Verified version | Role |
| --- | --- | --- |
| `bun:sqlite` | built-in | Source of truth, WAL mode |
| `sqlite-vec` | 0.1.9 | Dense vector KNN via `Database.loadExtension`; use `sqlite-vec`'s exported `loadablePath()`. `vec0` and FTS5 are raw SQL migrations. Drizzle owns truth tables only |
| `drizzle-orm` | 0.45.4 | Typed SQL + migrations (`drizzle-orm/bun-sqlite`) |
| `drizzle-kit` | 0.31.11 | Migration generation |
| FTS5 | built into SQLite | BM25-ish keyword search (`bm25()`, external content tables) |

Notes: skip `better-sqlite3` (native addon, breaks on Bun; `bun:sqlite` covers it). Skip LanceDB/Qdrant (native/heavy; single-user local scale does not need them). sqlite-vec `loadExtension` is OS-sensitive: test first on macOS; if it fails, fallback is brute-force cosine in TS over a single-user-sized table (acceptable below ~100k vectors, see `06-PERFORMANCE.md`).

## LLM and embeddings

| Package | Verified version | Role |
| --- | --- | --- |
| `ai` (Vercel AI SDK) | 7.0.159 | Unified LLM interface, streaming, tool calls |
| `@ai-sdk/openai-compatible` | 3.0.82 | One provider class covering llama.cpp server, Z.AI, AvalAI |

| Provider | Base URL | Models (task class) | Key var |
| --- | --- | --- | --- |
| llama.cpp `llama-server` (LAN host `sixpath`) | `http://192.168.254.13:8080/v1` (chat) / `:8081/v1` (embeddings) | `qwen3.8-9b` extraction/routing/judge; `qwen3-embedding-0.6b` embeddings | none |
| Z.AI | `https://api.z.ai/api/coding/paas/v4` | `glm-5.3-flash` synthesis. Standard-plan keys use `https://api.z.ai/api/paas/v4/` instead. Thinking stays on; read `message.content` and drop `reasoning_content`. Empty content is a failed call, retried once | `ZAI_API_KEY` |
| AvalAI | `https://api.avalai.ir/v1` | DeepSeek latest flash tier, synthesis backup - resolve the exact id at bootstrap: `GET {AVALAI_BASE_URL}/models` | `AVALAI_API_KEY` |

Embeddings: `Qwen3-Embedding-0.6B` (Q8_0 GGUF on sixpath), 1024 dims, multilingual (covers Persian), instruction-aware. Query text is exactly `Instruct: {task}\nQuery:{query}` (no space after `Query:`). Document text is raw. Served by a second `llama-server --embedding --pooling last` instance. `fastembed` 3.0.0 is a fallback only if `sqlite-vec` or the embed server cannot load; do not install it in Phase 1. Embedding model + dim recorded in `sources.policy_version`; mixing dims requires a projection rebuild. Cache key is `sha256(model + dim + role + text)` with role `query` or `document`.

### Local model host (surveyed 2026-11-01 via SSH)

| Fact | Value |
| --- | --- |
| Host | `sixpath@192.168.254.13` (pop-os, Linux x86_64) |
| GPU | NVIDIA GeForce RTX 3080 Laptop, 8192 MiB, driver 595.104.02 |
| Chat model on disk | `~/Apps/empero-ai-qwen3.8/models/Qwen3.8-9B-Q4_K_M.gguf` |
| Embedding model on disk | `~/Apps/empero-ai-qwen3-embedding-0.6b/models/Qwen3-Embedding-0.6B-Q8_0.gguf` |
| Also on disk (unrelated) | `sung-taste-q4km.gguf` (fine-tune), `tdt-0.6b-v2-q8_0.gguf` (speech recognition) |
| Server state at survey | llama.cpp not running, no Ollama installed. Unit files live in `scripts/sixpath/`. A human installs them. Agents never SSH |

Reranking (optional, phase 2): local cross-encoder via `@huggingface/transformers` 4.3.2 (WASM backend) with `bge-reranker-base` [knowledge, unverified under Bun]; v1 ships RRF-only.

## Ingestion

| Concern | Package | Verified version | Notes |
| --- | --- | --- | --- |
| PDF text + positions | `unpdf` | 2.1.0 | Worker-free pdf.js wrapper; gives text items with transform coords -> derive page/line locators |
| PDF hard cases | `mupdf` | 1.28.1 | WASM fallback if unpdf yields garbage (scans -> OCR is out of v1 scope; mark `partial`) |
| Sentence splitting | `sbd` | 1.0.19 | Tiny deterministic splitter; wrap with custom abbreviation post-fixes + tests |
| Token counting | `gpt-tokenizer` | 4.1.0 | Pure-JS BPE; counts for budgets (not for billing exactness) |
| YouTube captions | `youtube-transcript` | 1.3.1 | Caption tracks; fallback `youtubei.js` 18.3.0 only if captions blocked |
| Web article | `@mozilla/readability` + `linkedom` | 0.6.0 / 0.18.15 | Reader-mode extraction without jsdom |
| HTML -> markdown | `turndown` | 7.2.4 | For web sources |
| Markdown parsing | `mdast-util-from-markdown` | 2.1.0 | Structure-aware AST -> headings/lines (no remark pipeline needed) |
| Markdown render (UI) | `marked` | 18.1.2 | Render assistant answers |

## Jobs and scheduling

| Package | Verified version | Role |
| --- | --- | --- |
| (none) | - | Job queue is a SQLite table + in-process worker loop (`src/jobs`); see `03-AGENTIC-CHUNKER.md` |
| `croner` | 11.0.0 | Cron schedule for reflection job |
| `p-limit` | 7.3.3 | Worker-pool concurrency |

## Frontend

| Package | Verified version | Role |
| --- | --- | --- |
| `react` / `react-dom` | 19.3.1 | UI |
| `vite` | 8.3.5 | Build; dev proxy `/api` -> :3000 |
| `@vitejs/plugin-react` | 6.1.2 | React plugin |
| `tailwindcss` | 4.3.3 | Styling. CSS entry is `@import "tailwindcss"` |
| `@tailwindcss/vite` | 4.3.x (match `tailwindcss`) | Vite plugin. Required. No PostCSS config |
| `@playwright/test` | pin at install | E2E. `bun run e2e` with `MOCK_PROVIDERS=1` |
| `dompurify` | pin at install | Client-only HTML sanitize for `marked` output. Do not import it from Bun |

## Utilities

`nanoid` 6.0.2 (IDs), `dayjs` 1.11.23 (dates). Do not add `undici` (Bun fetch is built-in), `jsdom`, `p-queue`, `lodash`.

## Locked stack decisions (and why)

1. **`ai` + `@ai-sdk/openai-compatible` over raw SDKs**: one abstraction covers three providers and tool-calling; swap models via config, not code.
2. **SQLite-only over Postgres+pgvector**: single user, local-first, zero ops; FTS5 + sqlite-vec cover hybrid search at this scale. Postgres/Qdrant remains the documented scale-up path (mirrors memory-nexus ADR-0004).
3. **Deterministic jobs over external queue**: a SQLite `jobs` table with checkpoints survives restarts and keeps the process count at one.
4. **sbd + own post-processing over heavy NLP**: sentence boundaries are core IP for locators; keep the dependency tiny and the post-processing tested.
