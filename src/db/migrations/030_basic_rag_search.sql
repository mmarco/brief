-- basic-rag-search: the sqlite-rag-mcp port replaces the keyword projection
-- (021, 027, 028) and the semantic projection (022, 029). Everything dropped
-- here is derived search state; no source record, account, checkpoint, file,
-- Contact association or chat row is touched. The vec0 tables
-- semantic_vec_768/_4096 need the sqlite-vec extension, which only the
-- retrieval worker loads, so that worker drops them (src/db/rag/schema.ts).

-- 1. Triggers on source tables that write into the old search state.
DROP TRIGGER IF EXISTS search_connection_insert;
DROP TRIGGER IF EXISTS search_connection_generation;
DROP TRIGGER IF EXISTS search_google_calendar_label;
DROP TRIGGER IF EXISTS search_apple_calendar_label;
DROP TRIGGER IF EXISTS search_notes_folder_label;
DROP TRIGGER IF EXISTS search_message_chat_label;
DROP TRIGGER IF EXISTS semantic_connection_insert;
DROP TRIGGER IF EXISTS semantic_connection_generation;
DROP TRIGGER IF EXISTS semantic_metadata_epoch;
DROP TRIGGER IF EXISTS semantic_chunk_cleanup;
DROP TRIGGER IF EXISTS search_documents_insert;
DROP TRIGGER IF EXISTS search_documents_delete;
DROP TRIGGER IF EXISTS search_documents_update;

-- 2. The old derived tables. semantic_state survives as the model record.
DROP TABLE IF EXISTS search_fts;
DROP TABLE IF EXISTS search_identifiers;
DROP TABLE IF EXISTS search_account_self;
DROP TABLE IF EXISTS search_documents;
DROP TABLE IF EXISTS search_account_coverage;
DROP TABLE IF EXISTS semantic_identifiers;
DROP TABLE IF EXISTS semantic_chunks;
DROP TABLE IF EXISTS semantic_records;
DROP TABLE IF EXISTS semantic_chunk_policies;
DROP TABLE IF EXISTS semantic_staging;
DROP TABLE IF EXISTS semantic_account_coverage;
DROP TABLE IF EXISTS semantic_vec_cleanup;
DROP TABLE IF EXISTS semantic_vec_state;

ALTER TABLE semantic_state RENAME TO rag_model_state;
-- Qwen3-Embedding 8B is no longer supported: the engine is Nomic (768) only.
UPDATE rag_model_state SET active_model=NULL,artifact_digest=NULL,enabled=0,generation=generation+1
 WHERE active_model IS NOT NULL AND active_model<>'nomic-embed-text-v1.5';
-- The artifact the vectors in rag_vec were computed with. The worker clears
-- rag_vec when the active artifact differs, and keeps it across disable.
ALTER TABLE rag_model_state ADD COLUMN vector_digest TEXT;

-- 3. The old projection targets and their queued work.
DELETE FROM source_projection_work WHERE target_id IN ('sqlite-retrieval','sqlite-semantic');
DELETE FROM source_projection_targets WHERE id IN ('sqlite-retrieval','sqlite-semantic');

-- 4. The engine: one document per source record, one chunk set shared by FTS5
-- and vec0 (rowid = rag_chunks.id). AUTOINCREMENT so a deleted chunk's id is
-- never reused while its vector awaits cleanup.
CREATE TABLE rag_documents (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 kind TEXT NOT NULL, revision INTEGER NOT NULL, title TEXT NOT NULL,
 text_hash TEXT NOT NULL, timestamp INTEGER, context TEXT NOT NULL,
 body_status TEXT NOT NULL, indexed_at INTEGER NOT NULL
);
CREATE INDEX rag_documents_account ON rag_documents(account_id,record_id);
CREATE TABLE rag_chunks (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 record_id TEXT NOT NULL REFERENCES rag_documents(record_id) ON DELETE CASCADE,
 seq INTEGER NOT NULL, text TEXT NOT NULL,
 embedded INTEGER NOT NULL DEFAULT 0 CHECK(embedded IN (0,1)),
 UNIQUE(record_id,seq)
);
CREATE INDEX rag_chunks_unembedded ON rag_chunks(id) WHERE embedded=0;
-- upstream: db.py fts_chunks
CREATE VIRTUAL TABLE rag_fts USING fts5(text,content='rag_chunks',content_rowid='id',tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER rag_chunks_insert AFTER INSERT ON rag_chunks BEGIN
 INSERT INTO rag_fts(rowid,text) VALUES(new.id,new.text);
END;
CREATE TRIGGER rag_chunks_delete AFTER DELETE ON rag_chunks BEGIN
 INSERT INTO rag_fts(rag_fts,rowid,text) VALUES('delete',old.id,old.text);
END;
CREATE TRIGGER rag_chunks_update AFTER UPDATE OF text ON rag_chunks BEGIN
 INSERT INTO rag_fts(rag_fts,rowid,text) VALUES('delete',old.id,old.text);
 INSERT INTO rag_fts(rowid,text) VALUES(new.id,new.text);
END;
-- A cascade cannot reach a virtual table: deleted chunks are journaled and the
-- worker removes their vectors. The query join drops them before that.
CREATE TABLE rag_vec_cleanup (chunk_id INTEGER PRIMARY KEY);
CREATE TRIGGER rag_chunks_vec_cleanup AFTER DELETE ON rag_chunks WHEN old.embedded=1 BEGIN
 INSERT OR IGNORE INTO rag_vec_cleanup(chunk_id) VALUES(old.id);
END;

-- Per-account enumeration: a new or reconnected account, or a label change
-- that alters every record's text (calendar, folder, chat names), re-walks
-- the account; the text-hash skip keeps unchanged records untouched.
CREATE TABLE rag_account_state (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 generation INTEGER NOT NULL, metadata_epoch INTEGER NOT NULL DEFAULT 0,
 after_id TEXT NOT NULL DEFAULT '', enumerated INTEGER NOT NULL DEFAULT 0
);
INSERT INTO rag_account_state(account_id,generation) SELECT account_id,generation FROM source_connections;
CREATE TRIGGER rag_connection_insert AFTER INSERT ON source_connections BEGIN
 INSERT OR IGNORE INTO rag_account_state(account_id,generation) VALUES(new.account_id,new.generation);
END;
CREATE TRIGGER rag_connection_generation AFTER UPDATE OF generation ON source_connections WHEN old.generation<>new.generation BEGIN
 UPDATE rag_account_state SET generation=new.generation,after_id='',enumerated=0 WHERE account_id=new.account_id;
END;
CREATE TRIGGER rag_google_calendar_label AFTER UPDATE OF summary ON google_calendar_calendars WHEN old.summary IS NOT new.summary BEGIN
 UPDATE rag_account_state SET metadata_epoch=metadata_epoch+1,after_id='',enumerated=0 WHERE account_id=new.account_id;
END;
CREATE TRIGGER rag_apple_calendar_label AFTER UPDATE OF title ON apple_calendar_calendars WHEN old.title IS NOT new.title BEGIN
 UPDATE rag_account_state SET metadata_epoch=metadata_epoch+1,after_id='',enumerated=0 WHERE account_id=new.account_id;
END;
CREATE TRIGGER rag_notes_folder_label AFTER UPDATE OF name ON apple_notes_folders WHEN old.name IS NOT new.name BEGIN
 UPDATE rag_account_state SET metadata_epoch=metadata_epoch+1,after_id='',enumerated=0 WHERE account_id=new.account_id;
END;
CREATE TRIGGER rag_message_chat_label AFTER UPDATE OF display_name,identifier ON imessage_chats WHEN old.display_name IS NOT new.display_name OR old.identifier IS NOT new.identifier BEGIN
 UPDATE rag_account_state SET metadata_epoch=metadata_epoch+1,after_id='',enumerated=0 WHERE account_id=new.account_id;
END;

-- The `rag` projection target is created by the retrieval worker at start
-- (stepRagIndex), as the keyword target was; rag_account_state starts every
-- account unenumerated, so records written before then are enumerated.

INSERT INTO schema_migrations(version,applied_at) VALUES(30,unixepoch()*1000);
