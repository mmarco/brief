-- 005_content_body_md_path_index.sql
--
-- Index `content.body_md_path`.
--
-- Two readers need it:
--
--   qmd search hit "qmd://briefContent/gmail/re-q3-launch-1a07da6ba329e96e.md"
--        strip "qmd://briefContent/"
--             ─▶ SELECT … FROM content WHERE body_md_path IN (…up to 50 paths…)
--
--   boot: listBodyMdPaths(db) ─▶ contentBodyStore.pruneOrphans(referenced)
--
-- Without an index the first is a full scan of `content` per submitted search
-- (9,062 rows, each carrying a whole message body), and the second already
-- scans the column at every launch. The column is RELATIVE to the store root
-- and byte-identical to the path qmd reports, so the join needs no function
-- on the column and a plain b-tree index serves `IN (…)` as a series of seeks.
--
-- NULL paths (rows written before migration 004, or rows whose markdown file
-- could not be written) are indexed too; the prune query filters them out.
--
-- See docs/designs/qmd-adoption.md §2, "The joins".

CREATE INDEX IF NOT EXISTS idx_content_body_md_path ON content(body_md_path);

INSERT INTO schema_migrations(version, applied_at) VALUES (5, unixepoch() * 1000);
