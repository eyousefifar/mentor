# Mentor agent rules

Read `droid-loop/ANCHOR.md` before editing. The spec in `docs/` is the contract. `docs/research/` is background and does not override `docs/` or ANCHOR.

## Checks

- `bun check` must pass.
- `bun test` and `bun run e2e` run with `MOCK_PROVIDERS=1`. They must not call Z.AI, AvalAI, YouTube, or the LAN.
- Playwright hooks are the `data-testid` values in `docs/10`. Citation chips also set `data-passage-id`.

## Invariants

- A quote is kept only when the normalized text is a substring of the stored passage. Normalization is casefold, collapsed whitespace, and straight quotes. Locators come from the passage row.
- Passages are the only citable evidence.
- LLM and embedding calls go through `src/providers`. Read `message.content`. Drop `reasoning_content`.
- Structured model output uses `generateText` and `Output.object`. The chat HTTP response uses `createUIMessageStreamResponse` and `toUIMessageStream`.
- SQLite truth tables stay. FTS5 and sqlite-vec are raw SQL projections.
- Query embeddings use `Instruct: {task}\nQuery:{query}`. Documents are embedded raw.

## Do not

- Do not mark an item in `droid-loop/TODO.md` as `[done]`. The shell does that after the grader is green.
- Do not change the phase line in `droid-loop/ANCHOR.md`.
- Do not add rules to `droid-loop/LESSONS.md`.
- Do not SSH, `git push`, or commit `.env`, `data/`, or `runs/`.
- Do not print API keys or authorization headers.
- Do not install `fastembed` or `@ax-llm/ax` unless the current TODO item says so.
