import type { Database } from "bun:sqlite";
import { config } from "../config";
import { tryLoadSqliteVec } from "./vec";

/**
 * Rebuildable projections (docs/01): FTS5 + sqlite-vec, raw SQL only.
 * Drizzle never models these tables; every row is derivable from truth rows.
 */

const FTS_SYNC_TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS passages_fts_insert AFTER INSERT ON passages BEGIN
  INSERT INTO passages_fts(rowid, text) VALUES (new.rowid, new.text);
END;

CREATE TRIGGER IF NOT EXISTS passages_fts_delete AFTER DELETE ON passages BEGIN
  INSERT INTO passages_fts(passages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END;

CREATE TRIGGER IF NOT EXISTS passages_fts_update AFTER UPDATE ON passages BEGIN
  INSERT INTO passages_fts(passages_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO passages_fts(rowid, text) VALUES (new.rowid, new.text);
END;
`;

/**
 * docs/04 hybrid search runs FTS5 over passages AND KNU text, so the KNU
 * projection mirrors the passages one: external content over truth rows,
 * drop-and-rebuild from knowledge_units at any time.
 */
const KNU_FTS_TABLE = `
CREATE VIRTUAL TABLE IF NOT EXISTS knus_fts USING fts5(
  fact,
  keywords,
  entities,
  content = 'knowledge_units',
  content_rowid = 'rowid',
  tokenize = 'unicode61'
);
`;

const KNU_FTS_SYNC_TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS knus_fts_insert AFTER INSERT ON knowledge_units BEGIN
  INSERT INTO knus_fts(rowid, fact, keywords, entities)
  VALUES (new.rowid, new.fact, new.keywords, new.entities);
END;

CREATE TRIGGER IF NOT EXISTS knus_fts_delete AFTER DELETE ON knowledge_units BEGIN
  INSERT INTO knus_fts(knus_fts, rowid, fact, keywords, entities)
  VALUES ('delete', old.rowid, old.fact, old.keywords, old.entities);
END;

CREATE TRIGGER IF NOT EXISTS knus_fts_update AFTER UPDATE ON knowledge_units BEGIN
  INSERT INTO knus_fts(knus_fts, rowid, fact, keywords, entities)
  VALUES ('delete', old.rowid, old.fact, old.keywords, old.entities);
  INSERT INTO knus_fts(rowid, fact, keywords, entities)
  VALUES (new.rowid, new.fact, new.keywords, new.entities);
END;
`;

const VECTOR_FALLBACK_TABLES = `
CREATE TABLE IF NOT EXISTS passage_vec_fallback (
  passage_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  dim INTEGER NOT NULL,
  vector_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS passage_vec_fallback_by_source ON passage_vec_fallback(source_id);

CREATE TABLE IF NOT EXISTS knu_vec_fallback (
  knu_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  dim INTEGER NOT NULL,
  vector_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS knu_vec_fallback_by_source ON knu_vec_fallback(source_id);

CREATE TABLE IF NOT EXISTS memory_vec_fallback (
  memory_fact_id TEXT PRIMARY KEY,
  dim INTEGER NOT NULL,
  vector_json TEXT NOT NULL
);
`;

export interface ProjectionResult {
  /** whether the sqlite-vec extension loaded (false skips vec0 tables) */
  vecLoaded: boolean;
}

export function ensureProjections(sqlite: Database): ProjectionResult {
  sqlite.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS passages_fts USING fts5(
      text,
      content = 'passages',
      content_rowid = 'rowid',
      tokenize = 'unicode61'
    );
  `);
  sqlite.exec(FTS_SYNC_TRIGGERS);
  sqlite.exec(KNU_FTS_TABLE);
  sqlite.exec(KNU_FTS_SYNC_TRIGGERS);

  // The fallback vector store exists on every machine: macOS Bun ships
  // Apple's SQLite which refuses extension loading, and docs/02 documents
  // brute-force cosine in TS as the fallback path (src/chunker/siblings.ts).
  sqlite.exec(VECTOR_FALLBACK_TABLES);

  const vecLoaded = tryLoadSqliteVec(sqlite) !== null;
  if (vecLoaded) {
    const dim = config.embedDim;
    sqlite.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS knu_vec USING vec0(
        knu_id TEXT PRIMARY KEY,
        embedding FLOAT[${dim}],
        +source_id TEXT
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS passage_vec USING vec0(
        passage_id TEXT PRIMARY KEY,
        embedding FLOAT[${dim}],
        +source_id TEXT
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_vec USING vec0(
        memory_fact_id TEXT PRIMARY KEY,
        embedding FLOAT[${dim}]
      );
    `);
  }
  return { vecLoaded };
}

export function rebuildProjections(sqlite: Database): ProjectionResult {
  sqlite.exec(`
    DROP TRIGGER IF EXISTS passages_fts_insert;
    DROP TRIGGER IF EXISTS passages_fts_delete;
    DROP TRIGGER IF EXISTS passages_fts_update;
    DROP TRIGGER IF EXISTS knus_fts_insert;
    DROP TRIGGER IF EXISTS knus_fts_delete;
    DROP TRIGGER IF EXISTS knus_fts_update;
    DROP TABLE IF EXISTS passages_fts;
    DROP TABLE IF EXISTS knus_fts;
    DROP TABLE IF EXISTS knu_vec;
    DROP TABLE IF EXISTS passage_vec;
    DROP TABLE IF EXISTS memory_vec;
    DROP TABLE IF EXISTS passage_vec_fallback;
    DROP TABLE IF EXISTS knu_vec_fallback;
    DROP TABLE IF EXISTS memory_vec_fallback;
  `);
  const result = ensureProjections(sqlite);
  // Repopulate the external-content FTS tables from truth rows. Vector
  // projections stay empty after a rebuild: they are re-derived by
  // re-ingesting sources (unchanged passages skip re-embed via the
  // embedding cache), never from truth rows alone.
  sqlite.exec("INSERT INTO passages_fts(rowid, text) SELECT rowid, text FROM passages;");
  sqlite.exec(
    "INSERT INTO knus_fts(rowid, fact, keywords, entities) SELECT rowid, fact, keywords, entities FROM knowledge_units;",
  );
  return result;
}
