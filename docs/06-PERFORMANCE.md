# 06 - Performance (Local-First Speed)

Targets (models live on the LAN host): first token < 2.5s (adds one LAN hop), full answer < 15s, ingestion of a 300-page book < 40 min with budgets intact.

## Model choices (surveyed on `sixpath@192.168.254.13`, 2026-11-01)

- Runtime: llama.cpp `llama-server` on the RTX 3080 Laptop (8 GB VRAM), CUDA offload (`-ngl 99`), flash attention (`-fa`), KV cache quantized (`--cache-type-k v2?q8_0 --cache-type-v q8_0` style flags [verify flag names against the pinned llama.cpp version]).
- Chat: `Qwen3.8-9B-Q4_K_M.gguf` (~5.5-6 GB weights). At 8 GB VRAM use practical context 8k-16k, not 32k [measure KV usage].
- Embeddings: `Qwen3-Embedding-0.6B-Q8_0.gguf` in a second llama-server instance with `--embedding --pooling last` (port 8081); small footprint, co-resident is fine.
- Weights stay resident once the servers run (systemd service, `Restart=always`): no cold start in the query path. One generation lane (`--parallel 1`) avoids KV thrash; embed/search work is cheap and separate.

## Embeddings

- Default `Qwen3-Embedding-0.6B` (1024d, multilingual, covers Persian sources, 32k ctx). Query input is `Instruct: {task}\nQuery:{query}`. Document input is raw.
- Batch 32-64 texts per call. Cache key is `sha256(model + dim + role + text)` where role is `query` or `document` (LRU + SQLite table). A model or dim change misses the cache. Repeat queries and reindexing of unchanged text stay near-free.
- ~5-20ms per short text on the 3080 host [unverified, measure].

## SQLite

```sql
PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
PRAGMA mmap_size=268435456; PRAGMA temp_store=MEMORY;
PRAGMA cache_size=-64000; PRAGMA busy_timeout=5000;
```

- FTS5 external-content table over passages; tokenizer `unicode61`. FTS5 BM25 is fully adequate single-user; never stand up an external BM25 server.
- sqlite-vec brute-force scan is fine to ~1M vectors [unverified]; single user with 20 books is ~2 orders below that. Keep `src/search` store interface swappable (LanceDB is the documented next step if it ever matters).

## Caches (all in-process + SQLite-backed)

| Cache | Key | TTL |
| --- | --- | --- |
| Query rewrite | normalized query hash | 7d |
| Embeddings | sha256(model + dim + role + text) | forever for that key |
| Page fetch | (source_id, page_no) | forever (content-addressed) |
| Rerank scores | (query_hash, chunk_id) | session |

## Ingestion throughput

- Worker pool `min(cores-2, 4)` for parse/embed (CPU+embedding); single lane for extraction LLM.
- Batch 8-12 passages per extraction call; cached outline prefix amortizes per-chunk cost.
- Incremental reindex: content-hash per passage - only changed passages re-embed and re-extract; unchanged keep lineage. Projection rebuilds never touch truth rows.
- Checkpoint every batch (resume, not restart).

## Query-path latency budget

| Stage | Budget | Notes |
| --- | --- | --- |
| Memory injection assembly | <20ms | precomputed relevance |
| Rewrite | 0-300ms | skip on cache hit |
| Hybrid retrieval + RRF | 20-80ms | FTS5 + sqlite-vec |
| Rerank top-20 (optional) | 0-150ms | skip when few candidates |
| Judge hop 1 (local qwen3.8-9b) | 600-1200ms | non-stream JSON |
| **First token total** | **~1.5-2s** | stream immediately if hop 1 passes the rubric |
| Page fetch + hop 2 | 1-2.5s | only when judge demands |
| Synthesis stream (cloud or local) | 4-8s | local `qwen3.8-9b` on the 3080 [unverified, measure] |
| Quote verification | <100ms | in-process, sync before `citation` events |

**Enforcement**: past 6k research tokens or 3 hops, synthesize anyway and reflect the gaps in `meta.mode` (`grounded|partial|outside`). Budget overrun degrades honesty markers, never silently continues.

## Streaming

- Elysia returns the AI SDK 7 UI-message stream (`createUIMessageStreamResponse` + `toUIMessageStream`). Text deltas are text parts. Verified quotes arrive as `citation` data parts after the quote verifier runs. `stage` data parts carry the retrieval status. Heartbeat about every 15s so proxies do not kill the connection.
- UI renders prose from text parts as they arrive. Citation chips render only from verified `citation` parts.

## Measurement discipline

- Log per-stage durations into `agent_runs.trace_json`; a `bun run perf:report` prints the p50/p95 table above.
- Before optimizing anything, measure. The table is the contract; regressions in CI fail on p95, not vibes.
