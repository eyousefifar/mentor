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
