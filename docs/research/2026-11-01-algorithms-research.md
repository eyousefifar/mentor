# Research Appendix: RAG / Memory Algorithms (2026-11-01)

> Status: research snapshot, kept for traceability. Not an implementation contract. Where this file disagrees with `docs/01`–`docs/11` or `droid-loop/ANCHOR.md`, those win. In particular, a quote is accepted only as a normalized exact substring (overlap ≥ 0.85 is a retry signal), the Z.AI base URL for a Coding Plan key is `https://api.z.ai/api/coding/paas/v4`, and the chat stream is the AI SDK 7 UI-message stream.

Full research report from the algorithms subagent. Training-knowledge based (airgapped); uncertain claims marked [knowledge, unverified]. The operative decisions distilled from this report live in `03`-`06`; this file preserves the full comparison detail.

## 1. Chunking algorithms

**Sentence-window chunking.** Split into sentences, group 2-4 sentences (~150-300 tok), store neighbor pointers; retrieval matches small chunk, answer expands to the window. Trivial, precise, zero model calls; boundaries ignore topic shifts.

**Semantic chunking.** Embed sentences; breakpoint where consecutive cosine distance exceeds a percentile (commonly 90-95th [unverified]); merge spans between breakpoints. Aligns with topics; noisy on transcripts/dialogue; corpus-dependent threshold.

**Proposition extraction (Dense X Retrieval, Chen et al. 2023).** LLM rewrites each passage into atomic self-contained propositions; retrieval matches at proposition granularity, returns original text. Strong precision; dedup/merge-friendly (the KNU shape); loses discourse context; 1 call per chunk.

**Contextual retrieval (Anthropic, 2024).** Per chunk, one LLM call writes 1-2 situating sentences from the full document, prepended before indexing; hybrid search + rerank; ~49% fewer retrieval failures (~67% with rerank) [knowledge, unverified]. Prompt caching makes per-chunk cost tractable; rescues ambiguous chunks and untitled transcript chunks.

**RAPTOR (Sarthi et al., 2024).** Recursive cluster->summarize tree; multi-granularity; summary hallucination contaminates upper levels; poor citation precision - skip when every claim must cite page/line (our case).

**Late chunking (Jina AI, 2024).** One long-context embedding pass over the doc; mean-pool tokens per chunk - each chunk embedding has seen the whole document. Cheap; requires long-context embedders not standard in Ollama [unverified]; BM25 channel unaffected.

**Layout/structure-aware chunking.** Parse PDF structure (headings, blocks, page/line boxes), transcript cue timestamps; chunk on structural boundaries; attach locators. Citations resolve; scanned PDFs need OCR (out of v1).

**Recommended hybrid (implemented as our agentic chunker, see 03):** structure-aware base chunks; sibling KNN correlation within the same doc; small local model extraction with cloud escalation (~80/20); Anthropic-style contextualization with cached doc-outline prefix; hash dedup + cosine>=0.92 merge with locator accumulation.

## 2. Retrieval for agentic Q&A

- **Hybrid**: FTS5 BM25 lexical + dense cosine; fuse with RRF `Σ 1/(60+rank)`; 50 per channel, fused top 25.
- **Rerank (local)**: bge-reranker-v2-m3 (~568M [unverified]) or mxbai-rerank are quality tier; Ollama rerank endpoints spotty [unverified]; practical options: Python sidecar CrossEncoder / llama.cpp GGUF rerank [unverified] / listwise LLM rerank with the local 7B over 20 chunks (~1-3s, zero new deps). Cap at 20 candidates.
- **Query rewriting/decomposition**: advice questions are multi-facet (conflict type, emotional state, stakeholders, goal); rewrite to 2-4 sub-queries + filters; cache by normalized hash.
- **HyDE**: embed a hypothetical ideal answer. Helps abstract situational questions with no lexical overlap; hurts when the local model invents domain vocabulary or the query is keyword-like. Use conditionally when dense-only pass looks thin - never by default.
- **Agentic loop**: REWRITE -> (RETRIEVE -> JUDGE)+ -> PAGE_FETCH? -> SYNTHESIZE; budgets {hops 3, page_fetches 2, research 6000 tok, total 9000 tok}; loop detection via repeated locator sets; refined sub-queries from gaps.
- **Sufficiency rubric** per facet (0-2): coverage, specificity, source fit, citation integrity, disagreement flagged. Sufficient iff every facet >=1, mean >=1.5, spend < budget.

## 3. Durable memory + reflection

Pattern basis: MemGPT/Letta (tiered self-editing memory), Zep/Graphiti (bi-temporal knowledge graph), flattened to SQLite.

- **Extract -> Decide -> deterministic ops**: candidates {type, subject, predicate, object, confidence, valid_from}; ops ADD / UPDATE / SUPERSEDE (old gets `valid_until=now`, `superseded_by`) / DELETE; code executes transactionally; every op audited in `memory_events`.
- **Bi-temporal**: event time (true in life) vs ingestion time (learned); temporary facts get `decay_class='temporary'` + TTL.
- **Dedup**: cosine >= 0.90 + same subject -> merge; keep higher confidence; union sources [threshold unverified].
- **Reflection job**: digest; pattern detection (cluster new facts, repeated subject+predicate -> themes); consolidation (merge, promote, re-embed); decay past TTL; pruning suggestions never auto-delete.
- **Injection**: identity+boundary set always (<=5 facts ~150 tok); relevant memories cosine top-k with recency boost, gate >= 0.35 [tunable]; theme line; hard budget ~600 tok; terse bullets with validity; never raw transcripts.
- Schema: `memories(id, type, subject, predicate, object, content, embedding, confidence, valid_from, valid_until, superseded_by, theme_id, decay_class, source_session, created_at, updated_at, last_accessed)`, `memory_events`, `themes`.

## 4. Mentor-advice generation quality

- **Per-mentor retrieval** with mentor frame maps so one corpus cannot crowd out another; fuse per-mentor top-5.
- **Situation translation step**: small-model call maps the user's modern situation into each mentor's frame before retrieval and synthesis; the mapping itself is citable.
- **Perspective cards**: {mentor, situation_frame, stance, passages[{quote, locator}], principles, caveats, confidence}.
- **Disagreement surfacing**: compare stance summaries; name tensions explicitly ("Peterson: confront. Sun Tzu: avoid strength, strike weakness. Tension: timing."); never blend into fabricated consensus.
- **Socratic protocol state machine**: assess (distress -> hard-coded non-LLM safety path, advice suppressed) -> de-escalate -> options (each tied to cited passages, with tradeoffs) -> user decides via one guiding question; never commands.
- **Anti-sycophancy**: no praise openers; do not approve by default; corpus contradiction stated first; challenge >=1 assumption; state confidence.
- **Uncertainty modes**: grounded / partial / outside; never silently pad.
- **Quote verification**: superseded. The contract in `04` and ANCHOR accepts only a normalized exact substring. Token overlap >= 0.85 is a retry signal in the old notes and is not an accept rule.
- **Answer JSON schema**: see `04-RETRIEVAL-AND-ADVISOR.md`.

## 5. Performance playbook

- **Quantization**: GGUF Q4_K_M default for 7-8B [unverified]; Q5_K_M if RAM allows; embeddings at Q8/F16 (quantized embedders lose recall [unverified]). 7-8B Q4 fits 8GB+ Apple Silicon with full Metal offload.
- **Embedding models**: nomic-embed-text 768d fast (needs task prefixes [verify locally]); bge-m3 1024d multilingual 8k ctx - best with Persian sources; snowflake-arctic-embed strong but 512-token ctx [unverified]; mxbai-embed-large 1024d. Default bge-m3; batch 32-128; keep model warm (`keep_alive`). ~5-20ms per short text on M-series [unverified].
- **SQLite pragmas**: WAL, synchronous=NORMAL, mmap 256MB, temp_store=MEMORY, cache_size=-64000, busy_timeout=5000. FTS5 BM25 adequate; no external BM25 server.
- **Vector store**: sqlite-vec brute-force fine to ~1M vectors [unverified]; LanceDB at 10M+ scale - overkill; Qdrant - skip (ops burden). Keep the store interface swappable.
- **Streaming**: Bun ReadableStream + text/event-stream; heartbeat ~15s.
- **Caches**: query-rewrite (normalized hash, TTL 7d), embedding (sha256), page-fetch (locator), rerank scores ((query_hash, chunk_id)).
- **Ingestion parallelism**: pool min(cores-2, 4) for parse/embed; single lane for generation (`num_parallel=1`) to avoid KV thrash; per-stage checkpoints; incremental reindex via per-chunk content hash.
- **Latency budget table**: see `06-PERFORMANCE.md` (first token < 2s; full answer 4-8s stream; enforcement: past 6k research tokens / 3 hops -> synthesize with honest `meta.mode`).

## 6. Evaluation

- Retrieval hit-rate@k (hit@5 + MRR) on 30-100 hand-labeled pairs; re-run on any index/embedding change.
- Citation validity rate >= 0.95 via the production validator code path; CI gate.
- Advice rubric via LLM-as-judge (separate judge session to limit self-preference); groundedness, actionability, tone, non-sycophancy, uncertainty honesty.
- Memory correctness fixtures (supersede, merge, decay, theme promotion).
- Regression fixtures assert structure (schema shape, source ids, rubric floors), not byte-diffs; pin judge model tags.

Named sources: Dense X Retrieval, RAPTOR, RRF (Cormack et al. 2009), Anthropic Contextual Retrieval, ColPali, MemGPT/Letta, Zep/Graphiti, HyDE, SimHash/MinHash, Jina late chunking.
