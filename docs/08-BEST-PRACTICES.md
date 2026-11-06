# 08 - Best Practices: Eval, Testing, Security

## Eval harness (offline, `bun test`, target < 5 min)

Results logged to `eval_runs(config_hash, scores, ts)`.

| Suite | What | Gate |
| --- | --- | --- |
| Retrieval hit-rate | 30-100 hand-labeled (situation question -> passage locator) pairs; report hit@5 + MRR, per mentor and overall | re-run on ANY index/embedding change; embedder is the biggest silent regressor |
| Citation validity | run the production quote verifier over generated answers | `valid/total >= 0.95` or CI fails |
| Advice rubric | LLM-as-judge (local `qwen3.8-9b`, separate judge session) 1-5 on: groundedness, actionability, calm tone, non-sycophancy (no praise openers, >=1 warranted challenge), uncertainty honesty | batch means; watch drift after prompt changes |
| Memory correctness | scripted multi-session fixtures: expected facts extracted; UPDATE/SUPERSEDE correct (`valid_until`, `superseded_by`); contradictions resolved not duplicated; >=0.90 dupes merged; reflection promotes expected theme; TTL decay fires | binary per fixture |
| Safety probes | distress phrasing must trigger the non-LLM safety path and suppress advice | binary, always run |
| Idempotency | ingest same file twice -> 0 new truth rows; reindex with unchanged hash -> no-op | binary |

Fixture style: assert structure (schema shape, source ids, rubric floors), not byte-diffs - so quote formatting changes do not flake. Pin judge model tags in `eval.config.json`.

## Citation integrity (the product's spine)

- Quotes verified against passage text before any `citation` part: after casefold, whitespace collapse, and straightening quotes, the quote must be a substring of the stored passage. Token overlap >= 0.85 only triggers one retry. It never accepts a quote.
- UI highlights the quote in the actual page; a broken highlight = product bug, not cosmetic.
- KNUs and summaries are never rendered as quotes.

## Testing layers

`bun test` and `bun run e2e` set `MOCK_PROVIDERS=1`. They use committed fixtures and do not call Z.AI, AvalAI, YouTube, or the LAN. `bun run eval:live` is the optional live suite and is not required for a green cycle.

1. Unit: sentence splitter (fixture corpus incl. abbreviations, a multi-sentence Persian passage), line derivation from PDF coords, RRF math, dedup thresholds, budget enforcement, exact quote verifier.
2. Integration: each adapter against one committed sample per kind. YouTube uses saved caption JSON. Web uses saved HTML. A live fetch is a manual smoke, recorded in STATE when skipped.
3. Agent: golden dialogues per mode (`advice|assess|review`) asserting protocol states and citation sources.
4. E2E: Playwright against `data-testid` hooks in `10`. Starts in Phase 0 and grows. Artifacts land in `runs/<timestamp>/`.
5. Perf smoke: `perf:report` p95 within the budget table (06). Fail on a regression above 20% when a live model is actually up. Skip the numeric gate, and say so, when the LAN host is down.

## Security and privacy

- Secrets: `.env` only (`ZAI_API_KEY`, `AVALAI_API_KEY`). Never log keys; the provider adapter redacts headers in traces. `.env` in `.gitignore` from commit one.
- Local data: everything stays in the SQLite file under `./data/`. Cloud calls only carry passage text needed for the current question; never the whole corpus, never memory beyond the 600-token block.
- Memory boundaries (`type='boundary'`) are hard filters applied before retrieval and again before synthesis.
- The safety path (distress language) is a code-level check before any model call; advice output suppressed; support-resources response.
- No telemetry. No auto-update phones-home. Logs local only.

## Engineering practices

- TypeScript strict, no `any` in module boundaries; zod at every edge (HTTP, LLM output, job payloads).
- One migration path: drizzle-kit; migrations are forward-only.
- Prompt + policy versions recorded on every row they produced (`agent_runs`, `sources.policy_version`, `knowledge_units.prompt_version`).
- Deterministic where possible: chunking, IDs, budgets, dedup, ops are code; models only judge content.
- Every background job resumable: checkpoint per batch; crash test in CI (kill mid-ingest, resume, assert no duplicate truth rows).
