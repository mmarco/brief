-- 004_content_body_md.sql
--
-- Content bodies become real. Until now every connector except iMessage wrote
-- the source's own preview string into `content.body` (Apple ZSNIPPET capped at
-- 255, Gmail's ~200-char snippet, Apple Mail's `summaries` row which macOS only
-- populates for ~4% of messages), and nothing ever SELECTed `body` back.
--
-- Three columns, one index rebuild:
--
--   body          raw, exactly as the source hands it over (HTML for mail)
--   body_md       turndown output — searchable + renderable, never raw HTML
--   body_md_path  <userData>/content-md/<source>/<id>.md, qmd's input later
--   body_status   why body_md is empty, when it is
--
-- FTS5 moves OFF `body` and ONTO `body_md`. Indexing raw HTML would fill the
-- index with tags and inline CSS, and snippet() would happily highlight a chunk
-- of markup in the results panel.
--
--                 content.body     (raw HTML)      -- not indexed, not rendered
--                 content.body_md  (markdown)  ──▶ content_fts  ──▶ search
--                                              └─▶ detail view
--
-- Superseded for search by 006_drop_content_fts.sql (Increment 14): body_md
-- now reaches search as the content-md files qmd indexes.
--
-- `body_md` deliberately keeps FTS column index 1, the slot `body` held, so
-- `snippet(content_fts, 1, ...)` in src/db/search.ts stays correct.

ALTER TABLE content ADD COLUMN body_md      TEXT;
ALTER TABLE content ADD COLUMN body_md_path TEXT;
ALTER TABLE content ADD COLUMN body_status  TEXT NOT NULL DEFAULT 'ok';

-- Drop the triggers BEFORE the table they write into. These three are the
-- subtle part: an FTS5 external-content table needs its 'delete' command to
-- receive byte-identical values to what was originally indexed. Leaving a
-- trigger writing `old.body` while the table indexes `body_md` does not error,
-- it silently corrupts the index — searches start missing rows that match and
-- returning rows that do not.
DROP TRIGGER IF EXISTS content_ai;
DROP TRIGGER IF EXISTS content_ad;
DROP TRIGGER IF EXISTS content_au;
DROP TABLE IF EXISTS content_fts;

CREATE VIRTUAL TABLE content_fts USING fts5(
  id UNINDEXED,
  body_md, title, preview,
  content='content', content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER content_ai AFTER INSERT ON content BEGIN
  INSERT INTO content_fts(rowid, id, body_md, title, preview)
    VALUES (new.rowid, new.id, new.body_md, new.title, new.preview);
END;
CREATE TRIGGER content_ad AFTER DELETE ON content BEGIN
  INSERT INTO content_fts(content_fts, rowid, id, body_md, title, preview)
    VALUES('delete', old.rowid, old.id, old.body_md, old.title, old.preview);
END;
CREATE TRIGGER content_au AFTER UPDATE ON content BEGIN
  INSERT INTO content_fts(content_fts, rowid, id, body_md, title, preview)
    VALUES('delete', old.rowid, old.id, old.body_md, old.title, old.preview);
  INSERT INTO content_fts(rowid, id, body_md, title, preview)
    VALUES (new.rowid, new.id, new.body_md, new.title, new.preview);
END;

-- Rebuild from whatever is already in `content`. On a pre-existing index every
-- body_md is NULL at this point, so those rows index as empty until a backfill
-- rewrites them.
--
-- "The next backfill rewrites them" is NOT automatic, and assuming it was left
-- rows permanently bodyless: Gmail resumes from a cursor marked complete and
-- iMessage from per-chat tips, so neither re-emits a row it has already seen.
-- `open()` therefore takes an `onMigrated` callback and main clears both
-- cursors when THIS migration applies (src/main/index.ts, bootstrap) — the
-- cursors are files on disk, which a .sql file cannot reach.
--
-- rebuildContentFts() in src/db/search.ts re-runs the rebuild below on demand
-- via Debug → "Rebuild search index", so a bad rebuild is recoverable without
-- a migration (the runner is forward-only, no `down`). Removed in Increment 14
-- along with content_fts; that Debug button now rescans qmd's index.
INSERT INTO content_fts(content_fts) VALUES('rebuild');

INSERT INTO schema_migrations(version, applied_at) VALUES (4, unixepoch() * 1000);
