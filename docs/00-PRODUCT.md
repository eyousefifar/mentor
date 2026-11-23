# 00 - Product

## Vision

One private app where your mentors (dead authors, living speakers, your own notes) advise you on your actual situations with receipts (citations you can open), not vibes.

## What it does (one journey)

1. You add mentors and their sources: PDF books, YouTube speeches, markdown notes, web articles.
2. The system indexes sources into citable passages plus derived "knowledge units" (extracted, correlated facts with page/line locators).
3. You describe a situation: "My manager dismissed my plan in front of the team."
4. The system researches your corpus, then answers with per-mentor perspectives, exact quotes, citations, disagreement between mentors, and a short Socratic path to your own decision.
5. Over time it builds durable memory about you (role, relationships, past advice, what worked), refreshed by a periodic reflection job.

## Users

Single user (you), local-first. No multi-tenancy. No accounts. Runs on your machine.

## Core jobs-to-be-done

| # | Job | Success signal |
| --- | --- | --- |
| J1 | Ingest a mentor source | `bun run ingest <file>` produces passages + knowledge units with valid locators; resumable on crash |
| J2 | Ask a situational question | Answer contains >=2 mentor perspectives with exact, verified quotes and openable citations |
| J3 | Calm down and assess | Answer includes an assessment step and at most 2 clarifying questions, not a lecture |
| J4 | Decide | Answer ends with options + tradeoffs + "what your mentors would ask you", leaving the decision to you |
| J7 | Discover a thinking | You pick one knowledge-unit fact, the agent opens the conversation, and you can say the idea in your own words or leave it |
| J5 | Be known | Memory recalls your role, relationships, and past advice without re-explaining |
| J6 | Trust | Every claim traces to a passage; every memory fact traces to a message |

## Functional requirements

### F1. Source ingestion

- Kinds: `pdf`, `youtube`, `markdown`, `web_article` (per user decision).
- Each source belongs to one mentor; a mentor can have many sources.
- Ingestion is a job: resumable, budgeted, idempotent (same content hash -> skip or resume).
- Extracts structure (headings, pages, positions) before any LLM work.

### F2. Agentic chunker

- Deterministic sentence chunking -> vectorization -> agent correlation search within the same source -> fact extraction with metadata -> optimized knowledge units with direct page/line links.
- Spec: `03-AGENTIC-CHUNKER.md`.

### F3. Advisor chat

- Web UI chat with streaming responses (SSE).
- Citation chips in the UI: click -> opens the exact passage (text + page + lines) in a side panel.
- Modes: `advice` (default), `assess` (Socratic, no answers until you self-assess), `review` (past situation debrief).
- Spec: `04-RETRIEVAL-AND-ADVISOR.md`.

### F3b. Discover

- A sidebar item, separate from advice. You choose one current knowledge unit (a thinking). The fact stays visible, because you picked it by reading it.
- Mentor opens. You do not type a fake first line. An analyzer/planner picks one move. A conversationist says only that move. Code downgrades the move when it would lecture, quote too early, or continue after you leave.
- Success is you saying the thinking in your own words, or leaving it. The decision stays yours.
- Spec: `04-RETRIEVAL-AND-ADVISOR.md` (Discover).

### F4. Memory

- Durable facts about you with temporal validity (job, relationships, preferences, ongoing situations).
- Periodic reflection job: session digests, pattern detection, contradiction resolution, decay of stale facts.
- Spec: `05-MEMORY.md`.

### F5. Providers

- LLM + embeddings must work with: local llama.cpp server on the LAN (`sixpath`) and cloud OpenAI-compatible endpoints (Z.AI `glm-5.3-flash`, AvalAI DeepSeek). Switchable per task class via config (extraction model vs synthesis model can differ).

## Non-goals (v1)

- Multi-user, auth, cloud sync, mobile.
- Voice I/O.
- Training/fine-tuning any model.
- Generic "any RAG" app: this is opinionated for mentor advice.

## Design principles

1. **Receipts over vibes**: unverifiable quotes are worse than no quotes.
2. **Calm, not commanding**: the bot coaches thinking; it does not issue orders. It says "consider", not "do".
3. **Mentors disagree**: surfacing disagreement is a feature; forced consensus is a bug.
4. **Local-first, cloud-optional**: everything works on the local llama.cpp models; cloud models are upgrades for hard steps.
5. **Deterministic where possible**: chunking, IDs, budgets, ops are code. Models only judge.
