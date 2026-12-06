-- 006_drop_content_fts.sql
--
-- Increment 14: qmd is Brief's search engine. content_fts, the FTS5 index over
-- body_md / title / preview that migrations 002 and 004 built, has no reader
-- left. src/db/search.ts sends the content leg to qmd, which indexes the
-- markdown corpus in <userData>/content-md into its own index.db.
--
--   before  content.body_md ──▶ content_fts (3 triggers) ──▶ search
--   after   content.body_md ──▶ content-md/<source>/*.md ──▶ qmd ──▶ search
--
-- No FTS5 fallback is kept (docs/designs/qmd-adoption.md §1).
--
-- Triggers go first: each one writes into content_fts, so dropping the table
-- while they exist would leave every INSERT, UPDATE and DELETE on `content`
-- failing with "no such table".

DROP TRIGGER IF EXISTS content_ai;
DROP TRIGGER IF EXISTS content_ad;
DROP TRIGGER IF EXISTS content_au;
DROP TABLE IF EXISTS content_fts;

INSERT INTO schema_migrations(version, applied_at) VALUES (6, unixepoch() * 1000);
