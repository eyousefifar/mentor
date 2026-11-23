import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Truth tables (docs/01-ARCHITECTURE, storage schema). Drizzle owns these.
 * Rebuildable projections (passages_fts, knu_vec, passage_vec, memory_vec)
 * are raw SQL and live in src/db/projections.ts, never here.
 */

const isoNow = () => new Date().toISOString();
const createdAt = () => text("created_at").notNull().$defaultFn(isoNow);

export const mentors = sqliteTable("mentors", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  bio: text("bio"),
  createdAt: createdAt(),
});

export const sources = sqliteTable("sources", {
  id: text("id").primaryKey(),
  mentorId: text("mentor_id")
    .notNull()
    .references(() => mentors.id),
  /** pdf | youtube | markdown | web_article */
  kind: text("kind").notNull(),
  title: text("title"),
  url: text("url"),
  contentHash: text("content_hash"),
  version: integer("version").notNull().default(1),
  /** pending | indexing | ready | partial | failed */
  status: text("status").notNull().default("pending"),
  policyVersion: text("policy_version"),
  createdAt: createdAt(),
});

export const pages = sqliteTable("pages", {
  id: text("id").primaryKey(),
  sourceId: text("source_id")
    .notNull()
    .references(() => sources.id),
  pageNo: integer("page_no").notNull(),
  text: text("text").notNull(),
  imagePath: text("image_path"),
});

export const passages = sqliteTable("passages", {
  id: text("id").primaryKey(),
  sourceId: text("source_id")
    .notNull()
    .references(() => sources.id),
  /** e.g. "h1[2]/h2[1]/p[7]" */
  nodePath: text("node_path"),
  pageFrom: integer("page_from"),
  lineFrom: integer("line_from"),
  pageTo: integer("page_to"),
  lineTo: integer("line_to"),
  charStart: integer("char_start"),
  charEnd: integer("char_end"),
  text: text("text").notNull(),
  tokenCount: integer("token_count"),
  policyVersion: text("policy_version"),
  lineageId: text("lineage_id"),
  hash: text("hash"),
  isCurrent: integer("is_current").notNull().default(1),
});

export const knowledgeUnits = sqliteTable("knowledge_units", {
  id: text("id").primaryKey(),
  sourceId: text("source_id")
    .notNull()
    .references(() => sources.id),
  /** json array of passage ids */
  passageIds: text("passage_ids"),
  /** one complete proposition; the only field ever quotable-adjacent */
  fact: text("fact").notNull(),
  /** optional derived summary (never cited) */
  summary: text("summary"),
  keywords: text("keywords"),
  entities: text("entities"),
  /** json [{page, line_start, line_end, char_range}] */
  locators: text("locators"),
  /** json [{knu_id, rel, note}] */
  related: text("related"),
  model: text("model"),
  promptVersion: text("prompt_version"),
  usage: text("usage"),
  hash: text("hash"),
  isCurrent: integer("is_current").notNull().default(1),
  createdAt: createdAt(),
});

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  title: text("title"),
  /** advice | assess | review | discover */
  mode: text("mode").notNull().default("advice"),
  createdAt: createdAt(),
});

/**
 * One chosen thinking for a discover session. The knowledge unit is the
 * target. Status and permission are code-owned; the model cannot clear a
 * decline or grant itself a quote.
 */
export const discoveryTargets = sqliteTable("discovery_targets", {
  sessionId: text("session_id")
    .primaryKey()
    .references(() => sessions.id),
  knuId: text("knu_id")
    .notNull()
    .references(() => knowledgeUnits.id),
  /** active | discovered | declined */
  status: text("status").notNull().default("active"),
  formulationJson: text("formulation_json"),
  lastMove: text("last_move"),
  /** none | asked | granted */
  permission: text("permission").notNull().default("none"),
  updatedAt: text("updated_at").notNull().$defaultFn(isoNow),
});

export const messages = sqliteTable("messages", {
  id: text("id").primaryKey(),
  sessionId: text("session_id")
    .notNull()
    .references(() => sessions.id),
  role: text("role").notNull(),
  content: text("content").notNull(),
  answerJson: text("answer_json"),
  createdAt: createdAt(),
});

export const agentRuns = sqliteTable("agent_runs", {
  id: text("id").primaryKey(),
  messageId: text("message_id").references(() => messages.id),
  stage: text("stage"),
  model: text("model"),
  promptVersion: text("prompt_version"),
  usageIn: integer("usage_in"),
  usageOut: integer("usage_out"),
  traceJson: text("trace_json"),
  createdAt: createdAt(),
});

export const memoryFacts = sqliteTable("memory_facts", {
  id: text("id").primaryKey(),
  /** identity | preference | relationship | goal | event | coping_pattern | boundary */
  type: text("type"),
  subject: text("subject"),
  predicate: text("predicate"),
  content: text("content").notNull(),
  validFrom: text("valid_from"),
  validUntil: text("valid_until"),
  /** active | superseded | expired | flagged */
  status: text("status").notNull().default("active"),
  /** none | slow | temporary */
  decayClass: text("decay_class"),
  supersededBy: text("superseded_by"),
  lastAccessed: text("last_accessed"),
  confidence: real("confidence"),
  sourceMessageId: text("source_message_id").references(() => messages.id),
  hash: text("hash"),
  createdAt: createdAt(),
});

export const memoryEvents = sqliteTable("memory_events", {
  id: text("id").primaryKey(),
  memoryFactId: text("memory_fact_id")
    .notNull()
    .references(() => memoryFacts.id),
  /** ADD | UPDATE | SUPERSEDE | DELETE | SKIP */
  op: text("op").notNull(),
  reason: text("reason"),
  payloadJson: text("payload_json"),
  ts: text("ts"),
});

export const themes = sqliteTable("themes", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  strength: real("strength"),
  status: text("status"),
});

export const evalRuns = sqliteTable("eval_runs", {
  id: text("id").primaryKey(),
  configHash: text("config_hash"),
  scoresJson: text("scores_json"),
  createdAt: createdAt(),
});

export const reflections = sqliteTable("reflections", {
  id: text("id").primaryKey(),
  periodStart: text("period_start"),
  periodEnd: text("period_end"),
  digest: text("digest"),
  insights: text("insights"),
  opsJson: text("ops_json"),
  createdAt: createdAt(),
});

export const jobs = sqliteTable("jobs", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  /** queued | running | done | failed | cancelled */
  state: text("state").notNull().default("queued"),
  payloadJson: text("payload_json"),
  checkpointJson: text("checkpoint_json"),
  budgetJson: text("budget_json"),
  error: text("error"),
  attempts: integer("attempts").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: text("updated_at").notNull().$defaultFn(isoNow),
});

export const quotes = sqliteTable("quotes", {
  id: text("id").primaryKey(),
  messageId: text("message_id").references(() => messages.id),
  /** only citable evidence target */
  passageId: text("passage_id")
    .notNull()
    .references(() => passages.id),
  /** optional provenance, never the citation */
  knuId: text("knu_id").references(() => knowledgeUnits.id),
  quote: text("quote").notNull(),
  verified: integer("verified").notNull().default(0),
  locatorsJson: text("locators_json"),
});

/**
 * Query-rewrite cache (docs/04 rewrite stage): key is the normalized query
 * hash, entries live 7 days, and a hit skips the rewrite model call. Like
 * embedding_cache this is a content-addressed cache, safe to truncate.
 */
export const rewriteCache = sqliteTable("rewrite_cache", {
  key: text("key").primaryKey(),
  /** json facets object (conflict_type/emotional_state/stakeholders/user_goal) */
  facetsJson: text("facets_json").notNull(),
  /** json string[] of 2-4 subqueries */
  subqueriesJson: text("subqueries_json").notNull(),
  /** json {mentor: string|null, kind: string|null} */
  filtersJson: text("filters_json").notNull(),
  createdAt: createdAt(),
});

/**
 * Embedding cache (docs/06): key is sha256(model + dim + role + text), where
 * role is "query" or "document" and text is the exact string sent to the
 * embedder (query inputs already carry the Instruct/Query prefix). Not a
 * projection over truth rows - it is a content-addressed cache, safe to
 * truncate but never rebuilt from truth.
 */
export const embeddingCache = sqliteTable("embedding_cache", {
  key: text("key").primaryKey(),
  model: text("model").notNull(),
  dim: integer("dim").notNull(),
  /** query | document */
  role: text("role").notNull(),
  vectorJson: text("vector_json").notNull(),
  createdAt: createdAt(),
});
