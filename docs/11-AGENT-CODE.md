# 11 - Agent Code Layer (libraries and patterns)

## Decision: two tools, two jobs

| Job | Library | Verified version | Why |
| --- | --- | --- | --- |
| Runtime agent loops (query-time tools, extraction, memory) | Vercel AI SDK `ai` | 7.0.159 | Typed tools (zod), `generateText` with `Output.object` for judge/extract, `streamText` for synthesis, provider-agnostic via `@ai-sdk/openai-compatible`. Already the provider adapter substrate (02). Do not call `generateObject` |
| Offline prompt optimization (self-improving loop) | Ax `@ax-llm/ax` | 25.4.7 | DSPy-for-TypeScript: defines prompts as typed programs (AxGen signatures) and optimizes them against scored examples (AxOpto-style). Perfect for improving `judge`, `contextualize-extract`, `memory-decide` prompts against the eval fixtures in `08` |

Rejected for runtime: LangGraph.js (graph machinery we do not need; our loop is a small explicit state machine in `04`), Mastra/agent frameworks (lock-in, duplicated provider layer), raw `ax` at runtime (its value is optimization, not streaming tool loops; keep the runtime path short and auditable).

Note: plain `ax` 0.10.3 also exists on the mirror but is the old unscoped line - use `@ax-llm/ax`.

## Runtime patterns (AI SDK)

- **Retrieval loop**: `generateText` with tools `search_knowledge`, `read_passage`, `read_page`, `check_quote` (zod-typed, thin wrappers over `src/search`). The stop condition is the judge rubric (`04`), enforced in code with the AI SDK 7 step limit (confirm the symbol against the installed `ai@7` types) plus explicit hop/token counters. Every step logged to `agent_runs.trace_json`.
- **Judge/extract/decide**: `generateText({ output: Output.object({ schema }) })` with the zod schemas from `03`/`04`/`05`. Do not call `generateObject` or `streamObject`. Schema violation = retry once = escalate (chunker) or fail closed (advisor).
- **Synthesis**: `streamText`, returned with `createUIMessageStreamResponse({ stream: toUIMessageStream({ stream: result.stream }) })`. Custom data parts are `stage` and `citation`. Do not call `toUIMessageStreamResponse()`. The frontend `useChat` from `@ai-sdk/react` uses `DefaultChatTransport`, sends with `sendMessage({ text })`, and renders `message.parts` (10). `convertToModelMessages` is async.
- **Mock mode**: `MOCK_PROVIDERS=1` swaps all models for a deterministic scripted provider (same interface). Required for e2e and `bun test`. No cloud or LAN calls in those suites.
- **Z.AI thinking**: GLM-5.3-Flash always thinks. The adapter keeps `message.content` and drops `reasoning_content`. Empty content fails the call.

## Optimization loop (Ax, offline only)

- Inputs: eval fixtures from `08` (situation -> passage pairs, judge transcripts, extraction examples).
- Job: optimize prompt-instruction variables for one program at a time; score = the same rubric the production validator uses (citation validity, hit@k, judge accuracy).
- Output: optimized instructions land in `src/prompts/` as a **new prompt version** (`prompt@judge:v2`); eval suite must beat the previous version's scores before it becomes default (08 gates). Old versions stay for rollback.
- Frequency: on demand (`bun run optimize --program judge`); never inside the request path; never auto-applied. Phases 0–6 do not install or run Ax. Phase 7 may ship `bun run optimize` as a stub that refuses to run until fixtures exist.

## Trace discipline (feeds the self-improving loop)

Every agent call writes `agent_runs`: stage, model, prompt version, usage in/out, trace JSON (tool calls, hops, budgets spent). The Droid loop reads these rows after e2e runs to find wasted hops, budget overruns, and low-confidence extractions - findings go to `droid-loop/LESSONS.md`.
