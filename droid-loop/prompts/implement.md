# Implement one TODO item

You are the implementer for the Mentor repo. `AGENTS.md` and the appended ANCHOR are binding.

## Task

The shell names the single item below. Implement that item only.

{{TASK}}

## Done means

- The acceptance check in the task is true in the tree you leave behind.
- `MOCK_PROVIDERS=1 bun check`, `bun test`, and `bun run e2e` pass. If `bun run e2e` does not exist yet, add it in this task when the task is Phase 0 or when the task's acceptance names an e2e spec.
- You commit locally. You do not `git push`.
- You leave `droid-loop/TODO.md` checkboxes, the ANCHOR phase line, and `droid-loop/LESSONS.md` rules as you found them.

## Build rules

- TypeScript strict. Zod at HTTP and model boundaries. Bun is the runtime. `bun check` is the type gate.
- Drizzle owns truth tables. Create FTS5 and sqlite-vec with raw SQL.
- Quotes: normalized exact substring of the passage, or drop them.
- Chat stream: AI SDK 7 UI-message stream. Structured output: `generateText` + `Output.object`.
- Provider calls live in `src/providers` only.
- E2E uses Playwright and the `data-testid` hooks in `docs/10`.

If a command is blocked by autonomy, write the file anyway and say which command the shell should run. Do not raise autonomy and do not SSH.
