-- Keep the latest successful wording for each record and Assistant model.
-- A source version changes on metadata edits; the bounded body digest permits safe reuse.
-- The record foreign key handles physical removal. Local tombstone owners delete the row first.
CREATE TABLE inbox_priority_row_summaries (
 record_id TEXT NOT NULL REFERENCES source_records(id) ON DELETE CASCADE,
 model_key TEXT NOT NULL,
 source_version TEXT NOT NULL,
 source_revision INTEGER NOT NULL,
 body_digest TEXT NOT NULL,
 summary TEXT NOT NULL,
 compact TEXT,
 PRIMARY KEY(record_id,model_key)
) WITHOUT ROWID;
INSERT INTO schema_migrations(version,applied_at) VALUES(106,unixepoch()*1000);
