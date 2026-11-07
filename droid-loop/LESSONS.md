# LESSONS - failure patterns and the rules they produced

> Contract: every failure observed during VERIFY/OBSERVE gets an entry (format below). The same pattern twice -> promote to a RULE in the RULES section and add a check to TODO.md. The ALIGN step re-reads RULES every cycle; violating a known rule = cycle failure. This file is the self-improving memory of the loop.

## RULES (live checklist - read every cycle)

- (none yet - populate as patterns emerge)

## Entries (append-only, newest last)

Format:

```
### YYYY-MM-DD - <short title>
- SYMPTOM: what was observed (test name, screenshot, log line)
- ROOT CAUSE: the actual mechanism
- RULE: imperative, testable one-liner (promoted to RULES if recurring)
- PREVENTION: the check that now catches it (test/assert/lint/e2e)
```

### Example (delete once real entries exist)
- SYMPTOM: citation chip opened a panel showing page 12 but the quote text was on page 14.
- ROOT CAUSE: extractor trusted the LLM's page field instead of re-deriving locators from the stored passage span.
- RULE: Locators displayed in the UI must come from the stored passage row, never from model output.
- PREVENTION: e2e asserts chip locator == passage row locator for every fixture answer.

### 2026-11-07 - cycle 1
- SYMPTOM: Phase 0 first shipped without eslint+prettier while every graded gate was green, costing one full fix cycle
- ROOT CAUSE: The shell's TODO parenthetical compressed docs/09's Phase 0 deliverable list and silently dropped a named item; the implementer correctly treated the item text as scope, so gates and reviewer disagreed
- RULE: When a TODO item's enumeration diverges from its docs/09 phase contents, make the divergence explicit in the item text (or queue the remainder) before grading, so the grader and reviewer enforce the same contract
- PREVENTION: queued by the shell when the same rule appears twice

### 2026-11-07 - cycle 2
- SYMPTOM: chatStream (live) resolves only the first configured provider of the task chain; a Z.AI failure at stream start throws instead of falling back to avalai/llamacpp, unlike chatComplete/chatStructured which walk PROVIDER_CHAINS
- ROOT CAUSE: streamText surfaces errors lazily during consumption, so a pre-first-token fallback would need a probe; the implementer chose single-provider streaming and deferred chain behavior to the Phase 4 synthesis loop
- RULE: docs/01 provider model routing: synthesis is an ordered fallback chain (zai -> avalai -> llamacpp)
- PREVENTION: queued by the shell when the same rule appears twice
- SYMPTOM: mock embed vectors are written to embedding_cache under the same sha256(model|dim|role|text) key the docs mandate for live vectors, so running with MOCK_PROVIDERS=1 against the persistent data/ db would serve mock vectors to a later live mode with runId=null
- ROOT CAUSE: the spec fixes the cache key exactly and the implementation follows it; mock/live separation is by database (tests use tmp dbs), not by key
- RULE: docs/06 cache key sha256(model + dim + role + text); ANCHOR invariant 7
- PREVENTION: queued by the shell when the same rule appears twice
- SYMPTOM: liveEmbed retries deterministic validation failures (returned dim != EMBED_DIM) three times with backoff because isRetryableError treats non-ProviderError errors as retryable
- ROOT CAUSE: dim mismatch is thrown as a plain Error without distinguishing it from transient network errors
- RULE: docs/02: dim change requires a projection rebuild; retry budget belongs to transient failures only
- PREVENTION: queued by the shell when the same rule appears twice

### 2026-11-07 - cycle 3
- SYMPTOM: A source whose ingest job fails permanently (bad URL, unparseable bytes) keeps sources.status pending/indexing while the job row says failed
- ROOT CAUSE: runIngestJob sets failed only for the no-passages branch; AdapterError and fetch errors propagate to failJob without a source status update, so the types.ts contract 'AdapterError maps to sources.status=failed' is not implemented
- RULE: docs/01 sources.status enum; docs/09 assigns full status transitions to Phase 3 - close this gap when that phase lands
- PREVENTION: queued by the shell when the same rule appears twice
- SYMPTOM: Cue timestamps for youtube sources exist only in transient SourceDoc.meta and are never persisted
- ROOT CAUSE: docs/01 pages table has no column for cue metadata, so the captions adapter keeps timestamps out of truth and passages cite cue ordinals only
- RULE: docs/03 stage 2 says 'YouTube: cue timestamps = locators' - persist or derivably map cue ordinals to timestamps before the Phase 4 citation panel needs them
- PREVENTION: queued by the shell when the same rule appears twice
- SYMPTOM: The worker drain is strictly serial; docs/09 Phase 2 and docs/03 specify a p-limit pool (min(cores-2,4)) for parse/embed
- ROOT CAUSE: Phase 2 has no embed/LLM stages, so cross-job parallelism was skipped and every job runs one at a time in a single lane
- RULE: docs/03 job orchestration - add the p-limit pool when Phase 3 embedding lands; keep the extraction lane single
- PREVENTION: queued by the shell when the same rule appears twice

### 2026-11-07 - cycle 4
- SYMPTOM: Mid-reindex extraction can surface prior-version passages as stage-4 siblings: listSourceVectors and the sibling text map filter only by source_id, and retired rows keep their vectors until the stage-7 prune at finalize.
- ROOT CAUSE: docs/03 stage 4 says sibling KNN is 'strictly same source version', but version purity was read as the source_id filter plus version-stamped ids; the projection lifecycle (flag-don't-delete passages, prune at finalize) leaves a transient window on reindex where old-version vectors are still candidates. First-version ingests (the acceptance path) are pure, so no test caught it.
- RULE: When a later cycle touches the chunker or retrieval, filter sibling/vector candidate sets to is_current rows (or prune stale projections before the extract stage) and add a reindex test asserting no sibling hit references a non-current passage.
- PREVENTION: queued by the shell when the same rule appears twice
- SYMPTOM: The phase-3 feat commit modified droid-loop/STATE.md (Working set section); prior feat commits did not, and the implement prompt only protects TODO.md checkboxes, the ANCHOR phase line, and LESSONS.md.
- ROOT CAUSE: Ownership of STATE.md sections is unstated: the shell rewrites the 'Current task' line, but nothing tells implementers whether the Working set is theirs to update, so each implementer improvises.
- RULE: The shell should state in the implement prompt exactly which STATE.md section (if any) implementers may write; until then, treat Working-set updates as informational only and never as a substitute for the shell-owned fields.
- PREVENTION: queued by the shell when the same rule appears twice

### 2026-11-07 - cycle 5
- SYMPTOM: Review of the cycle had to decide whether App.tsx's hand-rolled SSE parsing contradicts docs/10's useChat stack decision
- ROOT CAUSE: The interim chat client predates the UI phase, and the deviation is only discoverable by cross-referencing TODO item 7 (Phase 6: 'useChat + message.parts'), which explicitly owns the switch
- RULE: When scaffolding ahead of a spec phase, leave a comment or traceable TODO link at the deviation site so reviewers can distinguish planned interim code from a docs contradiction
- PREVENTION: queued by the shell when the same rule appears twice

### 2026-11-07 - cycle 7
- SYMPTOM: runs/20261107T012229Z/shots/ is empty even though the grader's e2e run wrote all nine journey PNGs to runs/journey-2026-11-07T01-56-00-632Z and the copy step landed in run-cycle.sh during this cycle
- ROOT CAUSE: the runner process started at cycle begin; bash had already read past the appended copy step, so a script edit made mid-cycle never executes in the running instance
- RULE: runner improvements are next-cycle only; if a cycle dir must be self-contained, copy runs/journey-* into the previous cycle's shots/ as a shell housekeeping step
- PREVENTION: queued by the shell when the same rule appears twice
- SYMPTOM: switching to docs/10 markdown rendering forced an edit to e2e/advice.spec.ts, whose assertions matched raw model text ("### Sun Tzu") instead of rendered output
- ROOT CAUSE: the Phase 4 spec asserted on the literal answer string, coupling the test to the presentation choice; it now asserts rendered h3 headings, which survives the markdown swap while still proving two mentor sections plus options
- RULE: e2e should assert on rendered DOM structure (headings, chips, counts), never on raw model-source text, so presentation changes do not require spec edits
- PREVENTION: queued by the shell when the same rule appears twice
- SYMPTOM: assistant prose streamed as multiple text parts and joining them with "" glued sentences to headings ("...committing.### Seneca"), so markdown headings never parsed
- ROOT CAUSE: the client joined text parts differently than the server persists them in messages.content (blank line)
- RULE: client rendering must mirror the server's persisted join for multi-part text; keep the join logic in one shared helper or a test that pins both sides
- PREVENTION: queued by the shell when the same rule appears twice
- SYMPTOM: adding the journey corpus made advice.spec intermittently fail because Playwright ran spec files in parallel against one shared sqlite db and seeded corpora concurrently
- ROOT CAUSE: all e2e specs share one server and one global corpus, so per-spec corpus assumptions race under parallel workers
- RULE: pin playwright workers:1 whenever every spec shares one sqlite db/server, and note the ordering assumption in the config comment
- PREVENTION: queued by the shell when the same rule appears twice

### 2026-11-07 - cycle 8
- SYMPTOM: Offline retrieval baseline records hit@5=1.000/MRR=0.901 under MOCK_PROVIDERS, where the vector channel uses deterministic hash embeddings with no semantic signal
- ROOT CAUSE: docs/08 mandates offline suites, so the hybrid score is effectively carried by the FTS5/BM25 channel; the pairs share lexical overlap with their target passages
- RULE: Treat the committed hit@5 baseline as a lexical-channel regression gate only; embedder regressions are detectable solely by re-running retrieval against the live Qwen3 embedder (docs/08 're-run on ANY index/embedding change') — a live eval run should re-baseline before trusting index/embedding changes
- PREVENTION: queued by the shell when the same rule appears twice

### 2026-11-07 - cycle 9
- SYMPTOM: Bun API server died mid-response during the degraded-provider chaos test (client saw TypeError: terminated)
- ROOT CAUSE: an abandoned streamText handle's finished promise rejected with no observer, and Bun treats unhandled rejections as fatal
- RULE: attach an observer (void handle.finished.catch(() => {})) to every streaming handle before abandoning it, and drain stream.finished on committed mid-stream failures (src/providers/chat.ts, src/agent/synthesize.ts)
- PREVENTION: queued by the shell when the same rule appears twice
- SYMPTOM: reindex lineage test failed on a total === current passage assertion
- ROOT CAUSE: wrong expectation: after a reindex, retired v1 rows deliberately stay in the truth table, so the invariant is total - current === retired-v1 count, not total === current
- RULE: assert the actual storage invariant (retired rows retained, lineage_id carried by hash, identical bytes noop) rather than first-ingest coincidences (e2e/chaos.spec.ts)
- PREVENTION: queued by the shell when the same rule appears twice
- SYMPTOM: kill -9 resume test restarted from zero instead of resuming
- ROOT CAUSE: the spawnServer helper deleted the db files on every spawn, including the intentional restart, wiping the checkpoint state under test
- RULE: crash-resume tests must restart over the same db (fresh: false); only clean on fresh spawns (e2e/chaos.spec.ts)
- PREVENTION: queued by the shell when the same rule appears twice
