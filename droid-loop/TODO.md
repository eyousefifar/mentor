# TODO - the single work queue

> Contract: exactly one item `[in_progress]` at any time. Items map to `docs/09` phases; each carries its acceptance check. Add improvements discovered during OBSERVE as new items at the right priority, never silently dropped.

1. [pending] Phase 0: scaffold (bun init, TS strict, elysia+zod+drizzle+bun:sqlite, vite+react+tailwind app shell, `.env.example`, gitignore `data/ runs/ .env`, migrations for all truth tables incl. memory_events/themes/eval_runs). Accept: `/api/health` serves; `bun run db:migrate` idempotent; `bun check` green.
2. [pending] Phase 1: providers + storage spine (adapter over ai+@ai-sdk/openai-compatible, llamacpp/z.ai/avalai configs, MOCK_PROVIDERS scripted provider, usage logging to agent_runs, embedding cache, SQLite pragmas, llama-server systemd units on sixpath). Accept: one chat completion + one embedding against all three provider configs; mock mode deterministic; usage rows recorded.
3. [pending] Phase 2: deterministic ingestion (adapters pdf/md/yt/web -> SourceDoc with locators; sbd sentence chunker + passage builder; SQLite job queue with checkpoints; /sources endpoints). Accept: fixture PDF/md/YT/URL ingest with spot-checked page/line locators; kill -9 resume; re-ingest no-op.
4. [pending] Phase 3: agentic chunker (embed stage 3, sibling search 4, contextualize+extract 5 with zod + cloud escalation, merge/dedup 6, projections 7, budgets + coverage). Accept: >=90% KNU locators resolve on a real book chapter (30-sample); dedup merges; budget unit tests; escalation triggers.
5. [pending] Phase 4: retrieval + advisor core (hybrid search RRF k=60, per-mentor retrieval, judge rubric, page-fetch tool, loop w/ loop-detection, synthesis prompt, quote verifier, SSE UI-message stream, safety path, /chat). Accept: scripted question yields >=2 perspectives + >=2 verified quotes; assess mode asks <=2 questions and no options; thin-corpus -> mode=outside; fake quote dropped.
6. [pending] Phase 5: memory (extract->decide->ops, temporal fields, dedup, flagged low-confidence, 600-token injection, boundary filters, reflection job, /memory endpoints). Accept: memory fixture suite green; supersede audit rows; injection block visible in debug route.
7. [pending] Phase 6: web UI (chat with useChat streaming, mode switcher, citation chips + side panel, sources/mentors manager, memory view with keep/discard, jobs view; all data-testid hooks from docs/10). Accept: full product journey manual pass (ingest 2 sources, ask, open citations, memory grows).
8. [pending] Phase 7: eval + perf (suites from docs/08 into bun test + eval_runs; perf:report; label 30-100 retrieval pairs). Accept: citation validity >=0.95; hit@5 baseline recorded; p95 first token <2.5s.
9. [pending] Phase 8: hardening (crash/kill, cloud outage -> local degraded mode, reindex lineage, Persian smoke). Accept: chaos suite green; clean-clone quickstart works.
10. [pending] Continuous improvement mode: run the OBSERVE->LEARN->IMPROVE cycle weekly-equivalent (every N loops), one queued improvement at a time, driving LESSONS rules to zero violations.

## Improvement backlog (from OBSERVE cycles; pop when phases allow)

- (empty - the loop populates this)
