-- 002_search_fts.sql
-- FTS5 contentless-external table mirrors the searchable text columns of
-- `content` (body, title, preview). Sync triggers keep it in lockstep.
-- Tokenizer uses unicode61 with diacritics removed; bm25() ranks results
-- in src/db/search.ts.

CREATE VIRTUAL TABLE content_fts USING fts5(
  id UNINDEXED,
  body, title, preview,
  content='content', content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

-- Sync triggers: keep content_fts in lockstep with content.
CREATE TRIGGER content_ai AFTER INSERT ON content BEGIN
  INSERT INTO content_fts(rowid, id, body, title, preview)
    VALUES (new.rowid, new.id, new.body, new.title, new.preview);
END;
CREATE TRIGGER content_ad AFTER DELETE ON content BEGIN
  INSERT INTO content_fts(content_fts, rowid, id, body, title, preview)
    VALUES('delete', old.rowid, old.id, old.body, old.title, old.preview);
END;
CREATE TRIGGER content_au AFTER UPDATE ON content BEGIN
  INSERT INTO content_fts(content_fts, rowid, id, body, title, preview)
    VALUES('delete', old.rowid, old.id, old.body, old.title, old.preview);
  INSERT INTO content_fts(rowid, id, body, title, preview)
    VALUES (new.rowid, new.id, new.body, new.title, new.preview);
END;

-- Backfill from existing rows: idempotent on a fresh DB (zero rows);
-- on existing dev DBs that already hold seed content, this populates
-- content_fts to match.
INSERT INTO content_fts(rowid, id, body, title, preview)
  SELECT rowid, id, body, title, preview FROM content;

INSERT INTO schema_migrations(version, applied_at) VALUES (2, unixepoch() * 1000);
