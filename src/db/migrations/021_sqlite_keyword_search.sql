-- Derived data only. Never resets source progress or enables acquisition.
CREATE TABLE search_documents (
 id INTEGER PRIMARY KEY, record_id TEXT NOT NULL UNIQUE REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 source TEXT NOT NULL, revision INTEGER NOT NULL, metadata_epoch INTEGER NOT NULL,
 index_generation INTEGER NOT NULL, recipe TEXT NOT NULL,
 timestamp INTEGER, context TEXT NOT NULL, body_status TEXT NOT NULL,
 title TEXT NOT NULL, body TEXT NOT NULL, preview TEXT NOT NULL,
 participants TEXT NOT NULL, metadata TEXT NOT NULL, cjk TEXT NOT NULL
);
CREATE INDEX search_documents_account ON search_documents(account_id,record_id);
CREATE INDEX search_documents_time ON search_documents(timestamp,record_id);
CREATE TABLE search_identifiers (
 record_id TEXT NOT NULL REFERENCES search_documents(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, role TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL,
 PRIMARY KEY(record_id,ordinal)
);
CREATE INDEX search_identifiers_lookup ON search_identifiers(kind,value,role,record_id);
CREATE VIRTUAL TABLE search_fts USING fts5(title,body,preview,participants,metadata,cjk,content='search_documents',content_rowid='id',tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER search_documents_insert AFTER INSERT ON search_documents BEGIN
 INSERT INTO search_fts(rowid,title,body,preview,participants,metadata,cjk) VALUES(new.id,new.title,new.body,new.preview,new.participants,new.metadata,new.cjk);
END;
CREATE TRIGGER search_documents_delete AFTER DELETE ON search_documents BEGIN
 INSERT INTO search_fts(search_fts,rowid,title,body,preview,participants,metadata,cjk) VALUES('delete',old.id,old.title,old.body,old.preview,old.participants,old.metadata,old.cjk);
END;
CREATE TRIGGER search_documents_update AFTER UPDATE ON search_documents BEGIN
 INSERT INTO search_fts(search_fts,rowid,title,body,preview,participants,metadata,cjk) VALUES('delete',old.id,old.title,old.body,old.preview,old.participants,old.metadata,old.cjk);
 INSERT INTO search_fts(rowid,title,body,preview,participants,metadata,cjk) VALUES(new.id,new.title,new.body,new.preview,new.participants,new.metadata,new.cjk);
END;
CREATE TABLE search_account_coverage (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 generation INTEGER NOT NULL, metadata_epoch INTEGER NOT NULL DEFAULT 0,
 after_id TEXT NOT NULL DEFAULT '', enumerated INTEGER NOT NULL DEFAULT 0
);
INSERT INTO search_account_coverage(account_id,generation) SELECT account_id,generation FROM source_connections;
CREATE TRIGGER search_connection_insert AFTER INSERT ON source_connections BEGIN
 INSERT INTO search_account_coverage(account_id,generation) VALUES(new.account_id,new.generation);
END;
CREATE TRIGGER search_connection_generation AFTER UPDATE OF generation ON source_connections WHEN old.generation<>new.generation BEGIN
 UPDATE search_account_coverage SET generation=new.generation,after_id='',enumerated=0 WHERE account_id=new.account_id;
END;
CREATE TRIGGER search_google_calendar_label AFTER UPDATE OF summary ON google_calendar_calendars WHEN old.summary IS NOT new.summary BEGIN
 UPDATE search_account_coverage SET metadata_epoch=metadata_epoch+1,after_id='',enumerated=0 WHERE account_id=new.account_id;
END;
CREATE TRIGGER search_apple_calendar_label AFTER UPDATE OF title ON apple_calendar_calendars WHEN old.title IS NOT new.title BEGIN
 UPDATE search_account_coverage SET metadata_epoch=metadata_epoch+1,after_id='',enumerated=0 WHERE account_id=new.account_id;
END;
CREATE TRIGGER search_notes_folder_label AFTER UPDATE OF name ON apple_notes_folders WHEN old.name IS NOT new.name BEGIN
 UPDATE search_account_coverage SET metadata_epoch=metadata_epoch+1,after_id='',enumerated=0 WHERE account_id=new.account_id;
END;
CREATE TRIGGER search_message_chat_label AFTER UPDATE OF display_name,identifier ON imessage_chats WHEN old.display_name IS NOT new.display_name OR old.identifier IS NOT new.identifier BEGIN
 UPDATE search_account_coverage SET metadata_epoch=metadata_epoch+1,after_id='',enumerated=0 WHERE account_id=new.account_id;
END;
INSERT INTO schema_migrations(version,applied_at) VALUES(21,unixepoch()*1000);
