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

### Discover (a separate menu path)

Discover is not a fourth advice mode. The user picks one current knowledge unit. That fact is a private lens for the session, not a destination the next question has to reach. The pinned card names the mentor and the source. The fact text is not on screen while talking. Advice retrieval and the synthesize prompt do not run.

Two model calls, then code:

1. `prompt@discover-formulate:v6` sees the fact, its passages, memory, the stored model, the transcript, and the conversation language. It proposes a phase (`join`, `map`, `assemble`, `landed`), a private model (what is known, three to five ingredients, a falsifier), one move, one question, and an anchor. The thinking is a lens. The question comes from their last turn, uses none of the thinking's words, and does not copy a memory sentence. An open ingredient is not a reason to aim the question. An empty transcript is an arrival: they have not spoken, they do not know which fact was picked, and a hot label is ignored.
2. Code settles the phase. Join while there is no concrete episode, and until they have answered one follow-up about that episode. One answer does not promote the phase. Assemble waits until two ingredients are filled with a span they actually said. Landed only when their sentence paraphrases the fact. `constrainMove()` still owns the move. A move that aims at the thinking waits until one ingredient is filled with their words. A decline sticks. A flooded or attacking turn can only regulate or repair. A quote is released when they ask to see the passage, or when they say yes after the assistant actually offered one. Yes to any other question does not release it. Permission is marked asked only when the spoken line offers a passage. The passage is not the opening. At most one quote, and only a span that passes the substring check against a passage linked from the chosen unit. Code never pastes a memory line into the question. An anchor is kept only when it is a verbatim span of their last turn. A question that shares no content word with that turn is dropped. A pattern question is dropped before assemble. With no clean question, the opening asks about the day in the active language. After they have spoken, a dropped question becomes the stay line.
3. `prompt@discover-speak:v6` sees the phase, the language, the anchor when one was kept, the one question code kept, and a short transcript. It writes one guess in their words, then that question, only in that language. On join and map it does not see the fact, the ingredients, or a passage. On an empty transcript it asks that question and does not say a turn already landed. On assemble it may summarize only spans they said, then ask what they make of those spans. It does not supply the pattern. A released span is the mentor's words and is never introduced as something they said. A fact-bearing intent is replaced before the call. A question that names the claim or points at the card is dropped. The job line is a constraint, not a script.
4. `gateUtterance()` replaces the line when it commands, diagnoses, asks two questions, points at the card ("where does this meet"), leaves their topic on join or map, drops the anchor, attributes words they did not say ("you said" plus a span that is not theirs, including the source), previews the claim ("mentor claim", "the thinking", "this idea", or two distinctive fact words), or states the fact on a move that may not carry it. A subject change, a false attribution, or a dropped anchor becomes the stay question. Other replacements use the question code kept for this phase. With no safe question yet, the opening says "How's your day going?" in English, or "امروز روزت چطور می‌گذرد؟" in Persian. After they have spoken, that fallback is "What part of that is taking the most room?" or "کدام بخشش بیشتر جا گرفته؟".

The working model, including the conversation language, is stored on `discovery_targets.formulation_json`. No separate language column. The Discover screen has an English | فارسی control. It changes the speak prompt for the next turn, and the opening when it is set before the first line. Advice, Assess, and Review stay English. The pinned card shows the mentor and the source. The fact text stays off the thread until they ask for the passage or say the idea in their own words.

The opening turn is `POST /discover/sessions/:id/open`. No synthetic user message. Later turns reuse `POST /chat` and branch before research. Distress still takes the hard-coded safety path before either model call. Both calls log `agent_runs`. A `discover_policy` row records the proposed move, the move that was spoken, and whether code downgraded it.

Outer `protocol_state` stays `assess`, `de-escalate`, or `decide`. Discover does not emit advice options.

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
