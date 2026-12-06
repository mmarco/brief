-- broaden-ask-tools: each rag document carries its thread, a mail thread
-- (Gmail, Apple Mail) or a chat (iMessage, WhatsApp), so Ask can scope, list
-- and count threads from the index alone (src/db/threads.ts owns the key).
-- Derived columns only: no precheck, foreign keys on. Existing documents are
-- filled by re-enumerating the rag target the way rebuildRagIndex does,
-- without deleting anything: every record replays through the projector,
-- whose unchanged-text path only updates columns, so nothing is re-chunked
-- and no vector is recomputed. Until the replay ends Brief reports indexing.
ALTER TABLE rag_documents ADD COLUMN thread_key TEXT;
ALTER TABLE rag_documents ADD COLUMN thread_name TEXT;
CREATE INDEX rag_documents_thread ON rag_documents(thread_key, timestamp DESC, record_id) WHERE thread_key IS NOT NULL;
UPDATE rag_account_state SET after_id='', enumerated=0;
UPDATE source_projection_targets SET phase='enumerating', next_eligible_at=0 WHERE id='rag';
INSERT INTO schema_migrations(version, applied_at) VALUES (54, unixepoch() * 1000);
