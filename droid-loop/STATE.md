# STATE - the shell updates this after every graded cycle

> A human reading only this file should know where the build stands. Implementers may write the "Working set" for the task they are in. They do not change the snapshot checkboxes.

## Snapshot

- Phase: 0 - scaffold (not started)
- Current task: done item 7
- Branch: `main`
- Last verified commit: `55550f0` docs import, before the contract repair
- Checks at last verify: n/a (`bun check` / `bun test` / e2e never run yet)

## Working set

- Phase 3 agentic chunker (TODO item 4): stage 3 embed (always-on fallback vector tables + best-effort vec0 mirror; unchanged passages skip re-embed), stage 4 same-source sibling KNN (k=8), stage 5 contextualize+extract agent (`prompt@contextualize-extract:v1`, `chatStructured`/`Output.object`, escalation to the zai->avalai chain on injected low confidence / schema-invalid output, quote-density pre-escalation), stage 6 merge/dedup (normalized-fact hash exact dedup + cosine >=0.92 near-dup evidence append; passage-level relations resolved to KNU ids at finalize), stage 7 projections (knu_vec; passages_fts stays trigger-maintained). Budgets in `src/jobs/budget.ts` with fake-clock unit tests (wall/rounds/cloud-USD/input-split/sibling-k). Checkpoint stages: passages|embed|extract|project; wall breach suspends partial + requeues (resumable). `sources.policy_version` is now a composite (chunk|embed_model@model:dim|prompt) used by the noop/reindex checks. Coverage API adds knus + vector counts. Gates: `bun check`, `bun test` (123 green), `bun run e2e`, eslint green. Fixture KNU locator resolution 100% (>=90% gate); dedup, escalation, locator-clamp, relation, and wall-breach coverage in `src/chunker/extraction.test.ts`.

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
