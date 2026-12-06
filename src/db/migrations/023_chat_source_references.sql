-- Additive chat cutover. Old snapshots keep their citation/content IDs and text.
-- The personal flag must be computed over every item, including excluded items
-- and abandoned branches; the chat's ranked routing_context is lossy.
ALTER TABLE chats ADD COLUMN contains_personal INTEGER NOT NULL DEFAULT 0 CHECK(contains_personal IN (0,1));
UPDATE chats SET contains_personal=1 WHERE EXISTS (
  SELECT 1 FROM chat_context_items i WHERE i.chat_id=chats.id AND i.context='personal'
);

ALTER TABLE chat_context_items ADD COLUMN reference_kind TEXT NOT NULL DEFAULT 'legacy-snapshot'
  CHECK(reference_kind IN ('source','legacy-snapshot'));
ALTER TABLE chat_context_items ADD COLUMN source_account_id TEXT;
ALTER TABLE chat_context_items ADD COLUMN source_record_id TEXT;
ALTER TABLE chat_context_items ADD COLUMN source_revision INTEGER;
CREATE INDEX chat_context_source_reference
  ON chat_context_items(source_account_id,source_record_id)
  WHERE reference_kind='source';

INSERT INTO schema_migrations(version,applied_at) VALUES(23,unixepoch()*1000);
