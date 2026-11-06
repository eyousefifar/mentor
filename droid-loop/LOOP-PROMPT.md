# Droid cycle

The shell runs this. A human does not paste it into one long session.

`droid-loop/run-loop.sh` calls `droid-loop/run-cycle.sh` until the queue is empty or a stop condition fires. Each cycle is a new `droid exec` on `custom:glm-5.3-flash` with `-r high`.

## Roles

- **Implementer** (`--auto medium`): one TODO item. Writes code and tests. Commits locally. Does not mark TODO done, does not edit ANCHOR's phase line, does not edit LESSONS rules, does not SSH, does not `git push`, does not print secrets.
- **Grader** (the shell): `bun check`, `bun test`, `bun run e2e` with `MOCK_PROVIDERS=1`. Writes `runs/<timestamp>/`.
- **Reviewer** (no `--auto`): reads the diff and the run artifacts. Prints a JSON verdict. Does not edit the tree.

On a red grader or `"ok": false`, the shell resumes the implementer session at most 3 times. Then it stops that item and records the failure in STATE.

## What every implementer reads first

1. `AGENTS.md`
2. `droid-loop/ANCHOR.md` (appended to the system prompt by the shell)
3. `droid-loop/LESSONS.md` rules
4. The single `[in_progress]` item in `droid-loop/TODO.md`
5. The `docs/09` section for that phase, then the docs that section points at

`docs/` win over `docs/research/`. ANCHOR wins over both.

## Network

`bun install` against the registry mirror is allowed. Tests do not call Z.AI, AvalAI, YouTube, or the LAN. Product behavior comes from `docs/`. Do not browse for a new design.

## Definition of done

The shell exits the loop only when all of these hold:

1. TODO items 1–9 are `[done]` and their `docs/09` checks passed on a real grader run.
2. `bun check`, `bun test`, and `bun run e2e` were green on the last two cycles.
3. Citation validity on the fixture set is >= 0.95 and hit@5 is recorded in `eval_runs`.
4. Screenshots in the latest `runs/` cover the states in `docs/10`.
5. README quickstart commands exist and the mock path runs.

Live p95 on sixpath is recorded when the host is up. A down host does not fail the mock gate. It is written under Deferred in STATE.
