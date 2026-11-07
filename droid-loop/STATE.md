# STATE - the shell updates this after every graded cycle

> A human reading only this file should know where the build stands. Implementers may write the "Working set" for the task they are in. They do not change the snapshot checkboxes.

## Snapshot

- Phase: 0 - scaffold (not started)
- Current task: done item 7
- Branch: `main`
- Last verified commit: `55550f0` docs import, before the contract repair
- Checks at last verify: n/a (`bun check` / `bun test` / e2e never run yet)

## Working set

- Phase 7 eval + perf (TODO item 8): `src/eval/` harness runs the docs/08 suites offline under `MOCK_PROVIDERS=1` — retrieval hit-rate (32 labeled pairs in `fixtures/eval/retrieval-pairs.json`, hit@5+MRR per mentor + overall via the production hybrid search with the query instruction prefix), citation validity (full `advise()` flow; every emitted `citation` part re-verified against its own passage + row locators, every prose quote span verified against the corpus, quotes-table receipts re-verified, scripted fake quote must not leak; gate >= 0.95), advice rubric (structural 1-5 proxies for groundedness/actionability/calm/non-sycophancy/uncertainty; LLM judge pinned in `eval.config.json` for the live suite), memory correctness (6 binary fixtures: extract+ADD, SUPERSEDE temporal+audit, duplicate merged, reflection theme, TTL decay, ops dedup), safety probes (distress -> non-LLM path, calm controls), idempotency (duplicate register + unchanged-hash reindex -> 0 new truth rows). One `eval_runs` row per suite under a config hash (chunk policy + embed model/dim + gates + pairs sha). Perf instrumentation: `chat_pipeline` agent_runs span per advise (memoryInject/research/translate/synthesis/firstToken/verify/total ms; mock flag) + `rewriteMs/retrievalMs/judgeMs` in the `research_loop` trace; `bun run perf:report` prints the p50/p95 table vs the docs/06 budgets, gates live regressions > 20% only on live samples (>= 3), and runs a live first-token/full-answer probe (suite `perf_live`) when the LAN chat host answers. `bun run optimize` is the docs/09 stub; `bun run eval:baseline` rewrites `fixtures/eval/baselines.json` (committed: hit@5=1.000, MRR=0.901, citationValidity=1.000, configHash=331046dd676ea52e). **Live p95: skipped — LAN chat host down during this cycle; `perf:report` prints the skip and records nothing.** Gates: `bun check`, `bun test` (209 green), `bun run e2e` (11 green), eslint green.

## Decisions log (append-only, newest last)

| Date | Decision | Why |
| --- | --- | --- |
| 2026-11-07 | Outer loop is `droid-loop/run-cycle.sh`, not one endless Droid session and not Factory mission mode | Fresh context per task. The shell grades with `bun check`, `bun test`, and Playwright. Mission mode on this Droid build requires `--auto high` |
| 2026-11-07 | Droid model is `custom:glm-5.3-flash` at `-r high` | The installed BYOK entry. GLM-5.3-Flash has no medium effort |
| 2026-11-07 | Quote accept rule is a normalized exact substring | Overlap ≥ 0.85 accepted paraphrases, which breaks the receipt invariant |
| 2026-11-07 | Z.AI base URL defaults to the Coding Plan endpoint | The key configured for Droid is on `https://api.z.ai/api/coding/paas/v4` |
| 2026-11-07 | Agents do not SSH to sixpath | Unit files live in `scripts/sixpath/` for a human |

## Open questions (blocking or near-blocking)

| Question | Blocking? | Owner |
| --- | --- | --- |
| Live llama.cpp on sixpath is not part of the mock gate. Smoke it with `scripts/sixpath/` when the host is up. | soft | human |

## Deferred / known-degraded

- Live cloud and LAN calls are outside `bun test` and `bun run e2e`.
