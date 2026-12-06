-- 007_contacts_doc_path.sql
--
-- Increment 14, Stage 2: every contact gets a search document that qmd indexes
-- in the briefContacts collection (<userData>/contact-md/<slug>-<hash16>.md),
-- and a qmd hit joins back to its contact on this column, the way a content hit
-- joins on content.body_md_path (005).
--
--   qmd hit "qmd://briefContacts/<doc_path>"  ──▶ contacts.doc_path   [this index]
--
-- The path is a pure function of the contact id. It is stored rather than
-- recomputed because the join runs the other way, from a path to the row.

ALTER TABLE contacts ADD COLUMN doc_path TEXT;
CREATE INDEX IF NOT EXISTS idx_contacts_doc_path ON contacts(doc_path);

INSERT INTO schema_migrations(version, applied_at) VALUES (7, unixepoch() * 1000);
