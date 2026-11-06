# 03 - Agentic Chunker (Ingestion Pipeline)

The core IP. Turns a source into citable passages plus optimized knowledge units (KNUs) with direct page/line/timestamp links, so query-time agents can search distilled facts and decide whether to read full pages.

## Model of the data (three levels, one direction of derivation)

| Level | What | Citable? | Example |
| --- | --- | --- | --- |
| `pages` | Raw per-page/per-cue text + locators from the adapter | no (internal) | PDF page 14 text items |
| `passages` | Deterministic structural spans, 400 tok target (250-600 range, 800 hard) | **yes, only this** | "h2 Attacking by Fire / p 3-7" |
| `knowledge_units` | LLM-extracted atomic propositions + correlations, linked to passages | no (derived) | "Attend to the balance of costs (19.2.9): never launch a long war for profit..." -> p.21 L4-9 |

Rule (mirrors memory-nexus ADR-0012): a KNU is never cited. Every quote resolves to its passage. Policy change -> rebuild KNUs; passage lineage survives reindex via `lineage_id`.

## Pipeline stages

```
stage 1 parse        adapter -> SourceDoc {structure tree, pages[], cues[], locators}
stage 2 chunk        sentence split -> passage build (deterministic, no LLM)
stage 3 embed        batch-embed passages -> passage_vec projection
stage 4 correlate    per passage: sibling KNN search within SAME source (k=8)
stage 5 contextualize+extract (agent, batched 8-12 passages per call):
                       a) situating context (Anthropic-style, 1-2 sentences)
                       b) atomic propositions/facts with locators
                       c) topics, entities, tone, confidence
                       d) relations to sibling content
stage 6 merge/dedup  hash dedup; cosine>=0.92 merge -> append locator, not new row
stage 7 project      KNU embeddings -> knu_vec; FTS index update
stage 8 finalize     source.status=ready, coverage report, checkpoint cleared
```

Pseudocode:

```ts
ingest(source):
  doc = adapter.parse(bytes)                    // unpdf / youtube-transcript / readability / mdast
  passages = buildPassages(doc, CHUNK_POLICY)   // sbd + structural boundaries + token packing
  embedBatch(passages)                          // 32-64 per call, keep_alive warm
  for batch in batches(passages, 12):
    for p in batch:
      p.siblings = knn(passage_vec, p, k=8, filter: source_id)   // same-source only
    out = llm(contextualize_extract, batch, doc.outline, cache_prefix=doc.outline+policy)
    for unit in out.propositions:
      if unit.confidence < 0.55 or !schemaValid(unit):          // escalation rubric
        out = llm(same prompt, model=CLOUD)                     // hard case -> Z.AI/AvalAI
    writeKNUs(mergeDedup(out, priorKNUs(source)))
  checkpoint(stage)                                             // after every batch
```

## Stage contracts

### Stage 2 - chunking (deterministic)

- Split with `sbd` + own post-fix list (abbreviations, decimals, quotes). Unit-test against a fixture corpus, including a multi-sentence Persian passage. If `sbd` returns a single span for that fixture, fall back to `Intl.Segmenter` sentence granularity. Locators still come from the adapter, not the splitter.
- Boundaries first: heading/section/scene; then pack sentences to token target; overlap 15% only on forced splits.
- Keep for every passage: `node_path`, `page_from/line_from/page_to/line_to`, `char_start/char_end`, token count, policy version, lineage id, content hash.
- PDF line derivation: pdf.js text items carry transform coordinates -> group items into lines by y; store line numbers per page. YouTube: cue timestamps = locators. Markdown: AST positions.
- Skip re-embedding when `content_hash` unchanged (incremental reindex).

### Stage 3 - embedding

- Default: `Qwen3-Embedding-0.6B` (Q8_0 GGUF, on sixpath) via `LLAMACPP_EMBED_URL` (`llama-server --embedding --pooling last`). 1024 dims, multilingual (covers Persian sources), 32k context. Query input is `Instruct: Given a mentor passage, retrieve the passages that bear on the situation\nQuery:{query}`. Documents are embedded raw. Record model+dim in `sources.policy_version`.
- Batch 32-64; the llama.cpp server keeps weights resident (no cold start between batches).

### Stage 4 - sibling correlation (no LLM)

- `knn(passage_vec, p, k=8, WHERE source_id = p.source_id)` - strictly same source version.
- Purpose: give the extraction agent the neighborhood so facts get related, not orphaned.

### Stage 5 - the agent (budgeted)

Batch 8-12 passages of one document per extraction call; document outline + policy as a cached prefix (llama.cpp reuses the slot's prompt cache across calls; cloud uses prompt caching).

Output schema (zod-validated):

```jsonc
{
  "contexts":  [{"passage_id":"p_..", "context":"1-2 sentences situating it"}],
  "propositions": [{
     "passage_id":"p_..", "fact":"one complete, self-contained proposition",
     "topics":[".."], "entities":[".."], "tone":"directive|cautionary|principle|story",
     "locators":[{"page":14,"line_start":3,"line_end":9}],
     "related":[{"passage_id":"p_..","rel":"supports|contradicts|extends"}],
     "confidence": 0.0
  }],
  "usage": {"in": 0, "out": 0}
}
```

Escalation to cloud model when: `confidence < 0.55`, zod validation fails twice, transcript/dialogue-heavy passage (heuristic: high quote density), or low local-model throughput. Expect ~80% local / 20% cloud.

### Hard budgets (per source, enforced in `src/jobs`)

| Budget | Value | On breach |
| --- | --- | --- |
| Sibling searches | 8 per passage | stop searching, proceed with what exists |
| Extraction rounds per batch | 3 (1 local + 2 retry/escalate) | mark batch `partial` |
| Input tokens per agent run | 60,000 | split batch |
| Output tokens per agent run | 8,000 | split batch |
| Wall time per source | 30 min | checkpoint + `partial`, resumable |
| Cloud spend per source | config `MAX_CLOUD_COST_USD` | finish with local only, flag |

### Stage 6 - merge/dedup

1. Exact dedup: sha256 of normalized fact text.
2. Near-dup: cosine >= 0.92 against same-source KNUs -> do NOT create a row; append new locator + passage link to the existing KNU (KNUs accumulate evidence).
3. Relations: dedupe edges; `contradicts` edges survive dedup and are surfaced at query time.

### Checkpointing (resume, not restart)

`jobs.checkpoint_json` = `{stage, next_batch_index, stats}`. Crash -> reload checkpoint -> continue at `next_batch_index`. Every batch commit updates it. `partial` sources show coverage ("612/640 passages indexed") in the UI.

## Job orchestration

- Queue: SQLite `jobs` table; worker loop with `p-limit(concurrency = min(cores-2, 4))` for parse/embed; **single lane** for LLM extraction (llama-server `--parallel 1` avoids KV thrash).
- Ingest one source per job; one source = one transaction boundary per batch (truth rows + projection events).
- Cancellation: job state -> `cancelled`; partial KNU set stays but `sources.status=partial` so search knows coverage.

## Reindex policy

- Same content hash + same policy -> no-op.
- Changed content -> new source version; passages keep `lineage_id` when cited region unchanged; changed passages get new ids; KNUs for retired passages marked `is_current=0`.
- Embedding model change -> rebuild projections only (`bun run db:rebuild-projections`), never truth.
