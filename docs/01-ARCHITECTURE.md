# 01 - Architecture

## Shape

Single Bun process. Modular monolith. SQLite file as source of truth. Local-first, one user.

```
┌──────────────────────────  Bun process  ──────────────────────────┐
│                                                                    │
│  src/web (React/Vite build, served static by Elysia)               │
│       │  SSE + REST (/api)                                         │
│  src/api (Elysia routes)                                           │
│       │                                                            │
│  ┌────┴─────────┬──────────────┬─────────────┬──────────────┐      │
│  │ src/chat     │ src/ingest   │ src/agent   │ src/memory   │      │
│  │ sessions,    │ source       │ retrieval   │ facts,       │      │
│  │ messages,    │ adapters     │ loop,       │ reflection   │      │
│  │ advisor flow │ (pdf/yt/md/) │ synthesis   │ job          │      │
│  └────┬─────────┴──────┬───────┴─────┬───────┴──────┬───────┘      │
│       │          ┌─────┴─────┐  ┌────┴────┐  ┌──────┴──────┐        │
│       │          │src/chunker│  │src/search│ │src/providers │       │
│       │          │sentences→ │  │FTS5+vec, │ │LLM+embedding │       │
│       │          │passages→  │  │RRF,      │ │adapter only  │        │
│       │          │KNUs       │  │rerank    │ │(llama.cpp/   │       │
│       │          └─────┬─────┘  └────┬────┘  │ z.ai/avalai) │       │
│       │                │             │       └──────┬───────┘       │
│  ┌────┴────────────────┴─────────────┴──────────────┴───────────┐   │
│  │ src/db: bun:sqlite (WAL) + drizzle migrations + FTS5 + vec   │   │
│  │ src/jobs: SQLite-backed job queue, checkpoints, croner        │  │
│  └───────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────┘
```

## Module rules

| Module | Owns | Must not |
| --- | --- | --- |
| `src/providers` | All LLM/embedding HTTP calls, retries, cost logs | Know about passages, prompts logic |
| `src/ingest` | Bytes -> normalized `SourceDoc` (structure tree, pages, locators) | Call LLMs |
| `src/chunker` | `SourceDoc` -> passages -> knowledge units (KNUs) | Serve HTTP |
| `src/search` | Hybrid retrieval, RRF, rerank; pure functions over db | Call LLMs (rerank model excepted) |
| `src/agent` | Retrieval loop, tool calls, sufficiency, synthesis | Touch files or db directly (via search/chunker repos) |
| `src/memory` | Fact extraction ops, memory retrieval, reflection | Do retrieval of source corpus |
| `src/chat` | Sessions, message persistence, advisor orchestration, SSE | Do ingestion |
| `src/jobs` | Queue tables, workers, checkpoints, croner schedules | Contain domain logic |
| `src/db` | Schema, migrations, repositories, rebuild-projections | Contain domain logic |

## Source of truth vs projections

- **Truth (never rebuilt):** `mentors`, `sources`, `pages`, `passages`, `knowledge_units`, `sessions`, `messages`, `memory_facts`, `memory_events`, `themes`, `reflections`, `jobs`, `agent_runs`, `quotes`, `eval_runs`, `discovery_targets`.
- **Projections (droppable, rebuildable):** `passages_fts` (FTS5), `knu_vec`, `passage_vec`, `memory_vec` (sqlite-vec virtual tables), derived search text. FTS5 and `vec0` tables are raw SQL. Drizzle owns the truth tables and must not model `vec0`.
- Rebuild command: `bun run db:rebuild-projections`. Every projection row must be derivable from truth rows.

## Data flow

### Ingestion (per source)

```mermaid
flowchart LR
    A[Bytes/URL] --> B[Adapter: pdf/yt/md/web]
    B --> C[SourceDoc: tree + pages + locators]
    C --> D[Sentence chunker]
    D --> E[Passage builder: 400 tok target]
    E --> F[Embed passages batch]
    F --> G[Agent per passage: sibling search -> fact extraction -> correlate]
    G --> H[Knowledge units + typed edges + locators]
    H --> I[(SQLite truth)]
    E --> J[(FTS5 + vec projections)]
    H --> K[KNUs embedded]
    K --> L[(knu_vec projection)]
```

### Query (advisor)

```mermaid
flowchart LR
    Q[User question] --> R[Query rewrite + decompose]
    R --> H[Hybrid: FTS5 BM25 + vec KNN, RRF k=60]
    H --> S[Rerank top 20 optional]
    S --> L[Retrieval agent loop]
    L -->|tools| T[search_knowledge / read_passage / read_page / check_quote]
    L -->|sufficient| M[Per-mentor synthesis]
    M --> V[Quote verification]
    V --> A[Answer JSON + UI message stream]
    MEM[(memory_facts)] -.bounded injection.-> L
    MEM -.-> M
```

## Storage schema (SQLite, summary)

```sql
-- truth
mentors(id TEXT PK, name TEXT, bio TEXT, created_at)
sources(id TEXT PK, mentor_id TEXT FK,
        kind TEXT, -- pdf|youtube|markdown|web_article
        title TEXT, url TEXT,
        content_hash TEXT, version INT,
        status TEXT, -- pending|indexing|ready|partial|failed
        policy_version TEXT, created_at)
pages(id TEXT PK, source_id FK, page_no INT, text TEXT, image_path TEXT)
passages(id TEXT PK, source_id FK, node_path TEXT, -- e.g. "h1[2]/h2[1]/p[7]"
         page_from INT, line_from INT, page_to INT, line_to INT,
         char_start INT, char_end INT, text TEXT, token_count INT,
         policy_version TEXT, lineage_id TEXT, hash TEXT, is_current INT)
knowledge_units(id TEXT PK, source_id FK, passage_ids TEXT, -- json array
                fact TEXT,           -- one complete proposition
                summary TEXT,        -- optional derived summary (never cited)
                keywords TEXT, entities TEXT,
                locators TEXT,       -- json [{page,line_start,line_end,char_range}]
                related TEXT,        -- json [{knu_id, rel, note}]
                model TEXT, prompt_version TEXT, usage TEXT, hash TEXT,
                is_current INT, created_at)
sessions(id TEXT PK, title TEXT, mode TEXT, -- advice|assess|review|discover, default advice
         created_at)
discovery_targets(session_id TEXT PK FK sessions, knu_id TEXT FK knowledge_units,
         status TEXT, -- active|discovered|declined
         formulation_json TEXT, last_move TEXT,
         permission TEXT, -- none|asked|granted
         updated_at TEXT)
messages(id TEXT PK, session_id FK, role TEXT, content TEXT,
         answer_json TEXT, created_at)
agent_runs(id TEXT PK, message_id FK, stage TEXT, model TEXT,
           prompt_version TEXT, usage_in INT, usage_out INT,
           trace_json TEXT, created_at)
memory_facts(id TEXT PK,
             type TEXT, -- identity|preference|relationship|goal|event|coping_pattern|boundary
             subject TEXT, predicate TEXT, content TEXT,
             valid_from TEXT, valid_until TEXT,
             status TEXT, -- active|superseded|expired|flagged
             decay_class TEXT, -- none|slow|temporary
             superseded_by TEXT, last_accessed TEXT,
             confidence REAL, source_message_id FK, hash TEXT, created_at)
memory_events(id TEXT PK, memory_fact_id TEXT FK, op TEXT, -- ADD|UPDATE|SUPERSEDE|DELETE|SKIP
              reason TEXT, payload_json TEXT, ts TEXT)
themes(id TEXT PK, name TEXT, description TEXT, strength REAL, status TEXT)
eval_runs(id TEXT PK, config_hash TEXT, scores_json TEXT, created_at)
reflections(id TEXT PK, period_start TEXT, period_end TEXT, digest TEXT,
            insights TEXT, ops_json TEXT, created_at)
jobs(id TEXT PK, type TEXT, state TEXT, -- queued|running|done|failed|cancelled
     payload_json TEXT, checkpoint_json TEXT, budget_json TEXT,
     error TEXT, attempts INT, created_at, updated_at)
quotes(id TEXT PK, message_id FK, passage_id FK NOT NULL, -- only citable target
       knu_id FK, -- optional provenance, never the citation
       quote TEXT, verified INT, locators_json TEXT)

-- projections (rebuildable)
passages_fts (FTS5: text, tok='unicode61') -- external content -> passages
knu_vec  (vec0 virtual table: knu_id, embedding, source_id)
passage_vec (vec0 virtual table: passage_id, embedding, source_id)
memory_vec (vec0 virtual table: memory_fact_id, embedding)
```

## API surface (Elysia, `/api`)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/mentors` | Create mentor |
| POST | `/sources` | Register source (multipart upload or URL) -> enqueue ingest job |
| GET | `/sources/:id` | Status, coverage, counts |
| POST | `/sources/:id/reindex` | Re-run ingestion |
| POST | `/sessions` | New chat session (`advice`, `assess`, or `review`) |
| GET | `/discover/thinkings` | Current knowledge units to pick (`q` filters fact, mentor, title) |
| POST | `/discover/sessions` | `{knuId}` -> discover session bound to that thinking |
| POST | `/discover/sessions/:id/open` | Agent opens the conversation (UI-message stream, no user row) |
| POST | `/discover/sessions/:id/show` | Grant one passage. The next turn may cite it |
| POST | `/discover/sessions/:id/found` | Mark the thinking discovered |
| POST | `/discover/sessions/:id/leave` | Decline sticks for this session |
| POST | `/chat` | `{sessionId, content, mode}` -> SSE stream. `discover` sessions stay on the discover runner |
| GET | `/messages/:sessionId` | History |
| GET | `/passages/:id` | Passage text + locators (for citation panel) |
| GET | `/memory` | List durable facts |
| PATCH | `/memory/:id` | Keep or discard a flagged fact, or edit status |
| DELETE | `/memory/:id` | Delete one fact (audit row required) |
| POST | `/reflect` | Trigger reflection job manually |
| GET | `/jobs` | Job list/state |

Streaming protocol: `POST /chat` returns an AI SDK 7 UI-message stream (`createUIMessageStreamResponse` + `toUIMessageStream`). Text deltas are text parts. Custom data parts are `stage` (`rewriting` / `researching` / `reading_page` / `synthesizing`) and `citation` (verified quote, passage id, locators copied from the passage row). Stream errors use the SDK error part. The full answer JSON is stored on `messages.answer_json`. Heartbeat about every 15s. Do not invent a parallel `token` / `done` event protocol.

## Provider model routing (config-driven)

| Task class | Default provider/model | Notes |
| --- | --- | --- |
| `extraction` | llama.cpp `qwen3.8-9b` (sixpath) | High volume, cheap, structured output |
| `correlation_search` | none (deterministic search) + Qwen3-Embedding | No LLM needed for retrieval |
| `retrieval_decisions` | llama.cpp `qwen3.8-9b` | Tool-call loop, low latency matters |
| `synthesis` | Z.AI `glm-5.3-flash` -> AvalAI DeepSeek flash -> local `qwen3.8-9b` | Cloud first, ordered fallback chain |
| `memory_extract` | llama.cpp `qwen3.8-9b` | Per exchange |
| `reflection` | cloud `glm-5.3-flash` (weekly, cost insensitive) | Deep digest |

Config in `.env`: `LLAMACPP_CHAT_URL=http://192.168.254.13:8080/v1`, `LLAMACPP_EMBED_URL=http://192.168.254.13:8081/v1`, `ZAI_BASE_URL=https://api.z.ai/api/coding/paas/v4` (Coding Plan; a standard-plan key uses `https://api.z.ai/api/paas/v4/` instead), `AVALAI_BASE_URL=https://api.avalai.ir/v1`, plus `MODEL_EXTRACTION=qwen3.8-9b`, `MODEL_SYNTHESIS=glm-5.3-flash`, `MODEL_EMBED=qwen3-embedding-0.6b`, `EMBED_DIM=1024`. Qwen3-Embedding-0.6B is 1024-d; still record the dim the server returns. All providers are OpenAI-compatible; one adapter serves all. The adapter reads `message.content` only and discards `reasoning_content`. Empty content is a failed call.

## Cross-cutting contracts

- **IDs:** nanoid, prefixed (`p_` passage, `k_` KNU, `f_` fact, `m_` message, `j_` job).
- **Policies versioned:** `chunk_policy@1`, `embed_model@<name>:<dim>`, `prompt@<name>:<v>`. Changing a policy creates new derived rows; truth rows keep lineage via `lineage_id`.
- **Idempotency:** ingest checks `sources.content_hash`; same hash with status `ready` -> no-op; `partial` -> resume from checkpoint.
- **Budgets:** every job and agent run carries a `budget_json` (max searches, max passages read, tokens in/out, wall time). Exceeding budget -> graceful stop, `partial` state, resumable.
