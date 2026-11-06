# 04 - Retrieval and Advisor (Query-Time)

The research-then-advise flow: search KNUs and passages, let the agent judge sufficiency and decide whether to read full pages, then synthesize per-mentor advice with verified quotes and a Socratic path to the user's own decision.

## State machine

```
REWRITE -> (RETRIEVE -> JUDGE)+ -> PAGE_FETCH? -> SYNTHESIZE -> VERIFY -> STREAM
```

Budgets: `hops<=3`, `page_fetches<=2`, research tokens<=6000, total tokens<=9000.

```ts
advise(query, session):
  mem      = memory.inject(query)                       // <=600 tokens, relevance-gated (05)
  q        = rewrite(query, mem.core)                   // facets + 2-4 sub-queries; cached
  for hop in 1..3:
    hits    = rrf(fts5(q.subqueries, top=50), vec(q.subqueries, top=50), k=60)
    if hop==1 and denseOnlyThin(hits): q.vec += hyde(q)  // conditional, never default
    cands   = rerank?(hits)[:20]
    verdict = judge(q.facets, cands)                     // local model, JSON
    if verdict.sufficient: break
    if verdict.page_reads.length and fetches_left: readPages(verdict.page_reads)
    if sameLocators(hop, hop-1): break                   // loop detection
    q.subqueries = refine(q.subqueries, verdict.gaps)
  cards = synthesize(q, verdict.passages, mem, mode=session.mode)
  cards = verifyQuotes(cards)                            // drop/flag bad quotes, 1 strict retry
  stream(cards)                                          // SSE
  memory.proposeWrites(cards.memory_writes, session)     // Extract->Decide->Ops (05)
```

## Stage contracts

### Rewrite

- Small local model. Output: `{facets: [conflict_type, emotional_state, stakeholders, user_goal], subqueries: [2-4], filters: {mentor?, kind?}}`. `kind` is `pdf|youtube|markdown|web_article` or null.
- Cache key: normalized query hash, TTL 7d. Cache hits skip the model.

### Hybrid search

- FTS5 `bm25()` over passages + KNU text; sqlite-vec cosine over `knu_vec` (primary) and `passage_vec`.
- RRF: `score(d) = Σ 1/(60 + rank_i(d))`. 50 candidates per channel, fused top 25, rerank top 20 when reranker enabled.
- Per-mentor retrieval: run per mentor top-5, then fuse, so one huge corpus cannot crowd out the other. Mentor frames come from `mentors.bio` + a per-mentor frame map (topics the mentor talks in).

### Judge (sufficiency rubric, local model, JSON out)

Per facet, 0-2 each:

| Criterion | 2 | 1 | 0 |
| --- | --- | --- | --- |
| coverage | every facet has >=1 direct passage | partial | gaps |
| specificity | actionable principles, not platitudes | mixed | platitudes only |
| source fit | right mentor, right modality | adjacent | wrong |
| citation integrity | locators resolve, quote candidates substring-match | fuzzy | broken |
| disagreement | conflicts flagged | — | conflicts hidden |

Sufficient iff: every facet >=1, mean >=1.5, spend < budget. Otherwise output `gaps[]` and optional `page_reads[]` (locators where KNU context is not enough - the "decide to read pages" step).

### Page fetch (the read-decision)

- `read_page(source_id, page_no)` returns full page text from `pages` (cheap, local, exact).
- Only allowed when the judge names the locator; max 2 per question; each fetch logged in `agent_runs.trace_json`.

### Synthesis (per-mentor perspective cards)

One cloud-grade call (Z.AI GLM or AvalAI DeepSeek), streams. First a situation translation: map the user's modern situation into each mentor's frame before writing stances ("dismissed by manager in meeting" -> Sun Tzu frame: "facing a stronger opponent on open ground; assess terrain first").

```jsonc
{
  "protocol_state": "assess|de-escalate|options|decide",
  "emotional_read": "...",
  "situation_map":   {"Sun Tzu": "..."},
  "perspectives": [{
    "mentor": "...", "stance": "2-3 sentences", "confidence": 0.8,
    "quotes":  [{"text":"exact substring","source_id":"..","page":14,"line":3}],
    "principles":["..."], "caveats":["..."]
  }],
  "disagreements":  ["named tensions between mentors, never blended into consensus"],
  "options":        [{"label":"..","basis":[{"mentor":"..","locator":".."}],"tradeoffs":".."}],
  "socratic_question": "one question that hands the decision back",
  "memory_writes":  [{"type":"identity|preference|relationship|goal|event","content":".."}],
  "meta": {"mode":"grounded|partial|outside", "confidence": 0.0}
}
```

### Modes (user-selectable)

- `advice` (default): full flow above.
- `assess`: Socratic only - no options until the user self-assesses; max 2 questions; the model asks, quotes may be shown as mirrors.
- `review`: debrief of a past situation; retrieves memory + past sessions first.

### Socratic / calm protocol (hard rules in the synthesis prompt)

1. Assess emotional state and stakes. High-distress language triggers the non-LLM safety path (hard-coded check before the model runs): acknowledge, provide resources, suppress advice output.
2. De-escalate first: brief validation + one regulating prompt. No advice yet.
3. Then options (2-3), each tied to cited mentor passages with tradeoffs.
4. End with one guiding question. The user decides. Never "you must".

### Anti-sycophancy (hard rules)

- No praise openers. Do not approve the user's view by default.
- If the corpus contradicts the user's plan, say so first.
- Challenge >=1 assumption when sources support it.
- State confidence and mode; `outside` mode says the corpus does not cover it and asks for context - never silently pad.

### Quote verification (trust boundary)

- Accept only an exact substring of the stored passage after this normalization: Unicode casefold, collapse whitespace, map curly quotes to straight quotes. Punctuation inside words stays. The locator on the chip is copied from the passage row.
- Token overlap >= 0.85 is a near-miss signal only. It may trigger one strict retry that asks for a shorter exact span. It never marks a quote verified.
- Still failing -> drop the quote, mark the card "paraphrase, unverified".
- UI renders citation chips only from `quotes.verified = 1`. Clicking opens passage text + page + lines. The panel highlight must equal the stored quote.

## Streaming protocol

The API returns the AI SDK UI-message stream (consumed by the frontend's `useChat`, see `10`), with custom data parts: `stage` (rewriting|researching|reading_page X|synthesizing), `citation` (verified quote + passage id + locators), and `error`. Text deltas stream as native text parts. Heartbeat ~15s. The UI renders prose from text parts and chips from `citation` parts; the full answer JSON is persisted on the `messages` row.
