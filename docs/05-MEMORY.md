# 05 - Durable Memory and Reflection

The bot must know you over time: role, relationships, ongoing situations, past advice, what worked. Two clocks (bi-temporal, Graphiti-style): when it was true in your life (`valid_from/until`) and when the system learned it (`created_at`). Tiered-memory ideas (MemGPT/Letta) flattened to SQLite for one user.

## Pipeline: Extract -> Decide -> Ops (LLM proposes, code decides how it executes)

Runs after each exchange (batched) and again at session close.

```
extract(candidates) -> decide(ops vs existing memories) -> apply(ops, transactional) -> memory_events(audit)
```

- **Extract** (local small model, free-form bullet output - pattern proven in memory-nexus fact-write lab): durable facts only - identity, preferences, relationships, job, plans, boundaries, coping patterns. No chit-chat, no transient states, no inventing subjects ("my manager" stays "manager", not "user").
- **Decide** (local small model): per candidate, one op: `ADD | UPDATE <id> | SUPERSEDE <id> | DELETE <id> | SKIP`. Same subject+scope required for UPDATE; permanent replacements SUPERSEDE with stated dates; time-bounded states (travel, short project) are ADD with expiry, never UPDATE of an enduring fact.
- **Ops** (deterministic code, transactional): SUPERSEDE sets old `valid_until=now`, `superseded_by=new_id`, keeps history. Every op -> `memory_events` (op, reason, payload, ts). Confidence < 0.6 -> `status='flagged'`, shown in UI for one-click keep/discard.

## Types and decay

| Type | Examples | Decay |
| --- | --- | --- |
| `identity` | role, values, family | none |
| `preference` | "prefers direct feedback" | slow |
| `relationship` | manager, partner, friends | none (until superseded) |
| `goal` | "get promoted this year" | until date or superseded |
| `event` | "conflict with Ali on 2026-10-12" | becomes context, kept |
| `coping_pattern` | "avoids confrontation" | slow; reflection may challenge |
| `boundary` | "never advice about X" | none; hard filter |

Temporary facts carry `decay_class='temporary'` + TTL; the reflection job archives past-TTL facts (soft: `status='expired'`).

## Dedup and merge

- Embed fact content (embedding cache applies). Merge when cosine >= 0.90 **and** same subject; keep higher confidence, union source ids. Thresholds tunable in config.

## Injection into advisor prompts (hard budget ~600 tokens)

1. Core identity set: type=`identity`+`boundary`, top confidence, <=5 facts, ~150 tok - always.
2. Relevant memories: top-k by cosine to current query, recency boost, gate relevance >= 0.35 (tunable) - drop lowest first.
3. One line of theme context (from last reflection).
- Rendered as terse bullets with validity: `- (2024-11->) conflict style: avoids confronting manager (conf 0.8)`.
- Never inject raw transcripts. Boundaries act as hard filters on retrieval and synthesis, not just prompt text.

## Reflection job (croner, weekly by default; `POST /reflect` manual)

1. **Digest**: summarize recent sessions + new memories -> `reflections.digest`.
2. **Pattern detection**: cluster new facts; repeated subject+predicate combos -> LLM names recurring themes, links member ids; promote stable patterns to `themes` (re-embed).
3. **Consolidation**: run merge pass; resolve contradictions left flagged; promote high-confidence patterns into advisor-ready "you tend to..." bullets.
4. **Decay**: archive temporary facts past TTL; list long-unaccessed facts for pruning suggestion (never auto-delete without user confirm in UI).
5. Output: `insights` JSON; the next session's injection includes the newest theme line.

Schemas for `memory_events` and `themes` live in `01-ARCHITECTURE.md` (truth tables).

## Tests (see 08)

Scripted multi-session fixtures must assert: expected fact extracted; UPDATE supersedes correctly (`valid_until` + `superseded_by`); contradictions resolved not duplicated; >=0.90 variants merged; reflection promotes an expected theme; temporary fact decays after TTL.
