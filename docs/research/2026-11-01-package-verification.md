# Research Appendix: npm Package Verification (2026-11-01)

Verified via `npm view` against the registry mirror. All checks succeeded; no web fetches. Existence/versions verified live; Bun compatibility notes are training knowledge, marked [knowledge, unverified].

## Package table

| Package | exists | latest version | gist |
|---|---|---|---|
| **A - Web/API** | | | |
| elysia | y | 1.4.30 | Ergonomic Framework for Humans (Bun-native) |
| @elysiajs/cors | y | 1.4.2 | CORS plugin |
| @elysiajs/static | y | 1.4.10 | Static file plugin |
| @elysiajs/openapi | y | 1.4.16 | OpenAPI docs plugin |
| **B - DB / vectors** | | | |
| sqlite-vec | y | 0.1.9 | Vector search SQLite extension |
| @lancedb/lancedb | y | 0.41.0 | Serverless low-latency vector database |
| @qdrant/js-client-rest | y | 1.20.0 | Qdrant REST client |
| drizzle-orm | y | 0.45.4 | SQL ORM for TypeScript |
| drizzle-kit | y | 0.31.11 | Drizzle CLI migrator |
| better-sqlite3 | y | 13.0.3 | Fast Node.js SQLite binding (native) |
| **C - LLM clients** | | | |
| openai | y | 7.47.0 | Official OpenAI TypeScript SDK |
| ai | y | 7.0.159 | Vercel AI SDK, unified LLM apps |
| @ai-sdk/openai-compatible | y | 3.0.82 | AI SDK provider for OpenAI-compatible APIs |
| ollama | y | 0.6.4 | Ollama JavaScript client |
| **D - embeddings/rerankers** | | | |
| fastembed | y | 3.0.0 | NodeJS implementation of Qdrant fastembed |
| @huggingface/transformers | y | 4.3.2 | Transformers.js v4, ML in JS |
| @xenova/transformers | y | 2.17.2 | Transformers.js v2 (legacy) |
| **E - PDF** | | | |
| unpdf | y | 2.1.0 | PDF extraction across all JS runtimes |
| pdf-parse | y | 2.4.5 | Pure TypeScript PDF text/images/tables |
| pdfjs-dist | y | 6.4.299 | Mozilla PDF.js generic build |
| mupdf | y | 1.28.1 | MuPDF.js (WASM-based) |
| pdf-lib | y | 1.17.1 | Create/modify PDFs in JS |
| **F - sentence split / tokenization** | | | |
| sbd | y | 1.0.19 | Sentence boundary detection splitter |
| compromise | y | 14.19.0 | Modest NLP toolkit |
| wink-nlp | y | 2.4.0 | Developer-friendly NLP |
| sentence-splitter | y | 5.0.1 | Split English/Japanese sentences |
| gpt-tokenizer | y | 4.1.0 | Pure-JS BPE tokenizer + model metadata |
| js-tiktoken | y | 1.0.21 | JavaScript port of tiktoken |
| @dqbd/tiktoken | y | 1.0.22 | JS/WASM tiktoken bindings |
| **G - YouTube** | | | |
| youtube-transcript | y | 1.3.1 | Fetch YouTube video transcripts |
| youtubei.js | y | 18.3.0 | YouTube InnerTube private API client |
| youtube-caption-extractor | y | 1.10.3 | Extract timestamped YouTube captions |
| **H - web article extraction** | | | |
| @mozilla/readability | y | 0.6.0 | Firefox Reader View extraction |
| linkedom | y | 0.18.15 | Fast lightweight DOM |
| jsdom | y | 30.1.3 | Full JS DOM/Web-standards |
| cheerio | y | 1.2.0 | Fast HTML/XML parsing |
| turndown | y | 7.2.4 | HTML to Markdown converter |
| **I - Markdown** | | | |
| marked | y | 18.1.2 | Fast markdown parser |
| unified | y | 11.0.5 | Content syntax-tree pipeline |
| remark-parse | y | 11.0.0 | Remark markdown parser plugin |
| mdast-util-from-markdown | y | 2.1.0 | Parse markdown to mdast |
| **J - validation/config** | | | |
| zod | y | 4.6.7 | TypeScript-first schema validation |
| @dotenvx/dotenvx | y | 2.38.2 | Secure dotenv (scoped; bare `dotenvx` does NOT exist) |
| dotenv | y | 18.0.9 | Load env vars from .env |
| **K - scheduling** | | | |
| croner | y | 11.0.0 | Cron expressions, zero deps |
| **L - frontend** | | | |
| react / react-dom | y | 19.3.1 / 19.3.1 | UI library / DOM renderer |
| vite | y | 8.3.5 | Native-ESM build tool |
| @vitejs/plugin-react | y | 6.1.2 | Default Vite React plugin |
| typescript | y | 7.0.2 | Mirror shows TS 7 (Go-based compiler line) - pin 5.x deliberately |
| tailwindcss | y | 4.3.3 | Utility-first CSS framework |
| **M - utilities** | | | |
| p-limit | y | 7.3.3 | Async concurrency limiter |
| p-queue | y | 10.0.0 | Promise queue with concurrency |
| nanoid | y | 6.0.2 | Tiny secure ID generator |
| dayjs | y | 1.11.23 | 2KB immutable date library |
| undici | y | 8.12.3 | Node.js HTTP/1.1 client |

## Bun compatibility notes [knowledge, unverified]

- **elysia**: Bun-first; keep plugin versions aligned with the elysia major.
- **better-sqlite3**: native node-gyp addon; historically breaks on Bun. Skip - `bun:sqlite` covers it.
- **sqlite-vec**: ships a loadable extension; Bun supports `Database.loadExtension` on recent versions, but extension loading is OS-specific - test on target OS. Use its exported `loadablePath()`.
- **@lancedb/lancedb**: native Rust napi bindings; heavy dep; version bumps can lag Bun support.
- **pdfjs-dist**: legacy build needs a worker; under Bun you must set `GlobalWorkerOptions.workerSrc` or run worker-free. `unpdf` exists precisely to bundle a serverless (worker-free) pdf.js - safer under Bun.
- **@huggingface/transformers**: onnxruntime-node (native) by default in Node; the onnxruntime-web/WASM path works under Bun with config (`env.backends.onnx.wasm`). Watch memory. fastembed wraps onnxruntime similarly.
- **jsdom**: pure JS but very heavy; linkedom is far lighter for Readability use.
- **@dqbd/tiktoken**: WASM bindings; pure-JS `gpt-tokenizer`/`js-tiktoken` avoid WASM loading edge cases.
- **undici**: redundant under Bun (built-in fetch) except for ProxyAgent/diagnostics.
- **typescript 7.0.2**: the new native Go port line; if the toolchain expects 5.x behavior, pin explicitly.

## Could not verify

- Runtime behavior under Bun (install success, native module loading, WASM backends) - only registry existence/versions were verified.
- `@qdrant/js-client-rest` returned no description string (exists, v1.20.0).
- Whether the mirror's `typescript@7.0.2` is intended vs the 5.x line - check before pinning.
