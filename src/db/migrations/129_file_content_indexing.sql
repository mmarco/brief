-- Local projections. A page belongs to a single revision of a single occurrence.
CREATE TABLE file_index_files (
 id TEXT PRIMARY KEY, revision TEXT NOT NULL, source TEXT NOT NULL,
 account_id TEXT, record_id TEXT REFERENCES source_records(id) ON DELETE CASCADE, attachment_id TEXT,
 added_id TEXT REFERENCES knowledge_added_files(id) ON DELETE CASCADE,
 record_revision INTEGER, generation INTEGER, digest TEXT NOT NULL, title TEXT NOT NULL, mime TEXT NOT NULL,
 stamp INTEGER, page_count INTEGER NOT NULL DEFAULT 1, next_page INTEGER NOT NULL DEFAULT 1,
 state TEXT NOT NULL DEFAULT 'pending', reason TEXT, attempt TEXT, updated INTEGER NOT NULL DEFAULT 0,
 CHECK ((record_id IS NULL)<>(added_id IS NULL))
);
CREATE INDEX file_index_owner ON file_index_files(record_id,attachment_id);
CREATE INDEX file_index_queue ON file_index_files(state,stamp DESC);
CREATE INDEX file_index_digest ON file_index_files(source,account_id,digest);
CREATE TABLE file_index_pages (
 id INTEGER PRIMARY KEY AUTOINCREMENT, file_id TEXT NOT NULL REFERENCES file_index_files(id) ON DELETE CASCADE,
 page INTEGER NOT NULL, native TEXT NOT NULL, ocr TEXT NOT NULL, description TEXT NOT NULL,
 model TEXT NOT NULL, status TEXT NOT NULL, indexed_at INTEGER NOT NULL,
 vision BLOB, vision_recipe TEXT, UNIQUE(file_id,page)
);
CREATE TABLE file_index_chunks (
 id INTEGER PRIMARY KEY AUTOINCREMENT, page_id INTEGER NOT NULL REFERENCES file_index_pages(id) ON DELETE CASCADE,
 field TEXT NOT NULL, text TEXT NOT NULL, vector BLOB, digest TEXT
);
CREATE INDEX file_index_page ON file_index_chunks(page_id);
CREATE INDEX file_index_pending ON file_index_chunks(id) WHERE vector IS NULL;
CREATE VIRTUAL TABLE file_index_fts USING fts5(text,content='file_index_chunks',content_rowid='id',tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER file_chunk_insert AFTER INSERT ON file_index_chunks BEGIN
 INSERT INTO file_index_fts(rowid,text) VALUES(new.id,new.text);
END;
CREATE TRIGGER file_chunk_delete AFTER DELETE ON file_index_chunks BEGIN
 INSERT INTO file_index_fts(file_index_fts,rowid,text) VALUES('delete',old.id,old.text);
END;
CREATE TABLE file_index_usage(month TEXT PRIMARY KEY, requests INTEGER NOT NULL);
CREATE TABLE file_index_config(singleton INTEGER PRIMARY KEY CHECK(singleton=1), policy TEXT NOT NULL,windows TEXT NOT NULL,recipe TEXT NOT NULL);
CREATE TABLE ask_file_evidence (
 id TEXT PRIMARY KEY, tool_call_id TEXT NOT NULL REFERENCES chat_tool_calls(id) ON DELETE CASCADE,
 file_id TEXT NOT NULL, revision TEXT NOT NULL, page INTEGER NOT NULL, record_id TEXT, account_id TEXT,
 source_version_id TEXT REFERENCES source_record_versions(id) ON DELETE CASCADE,
 source TEXT NOT NULL, title TEXT NOT NULL, snippet TEXT NOT NULL, native_text TEXT NOT NULL,
 ocr TEXT NOT NULL, description TEXT NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL, sent_at INTEGER NOT NULL,
 sent_text TEXT NOT NULL,
 UNIQUE(tool_call_id,file_id,revision,page)
);
CREATE INDEX ask_file_evidence_revision ON ask_file_evidence(file_id,revision,page);
CREATE INDEX ask_file_evidence_record ON ask_file_evidence(record_id);
CREATE TRIGGER ask_file_evidence_source_remove AFTER DELETE ON source_records BEGIN
 DELETE FROM ask_file_evidence WHERE record_id=old.id;
END;
CREATE TRIGGER file_index_remove_added AFTER DELETE ON knowledge_added_files BEGIN
 DELETE FROM ask_file_evidence WHERE file_id='added:'||old.id;
END;
CREATE TRIGGER file_index_removing_added AFTER UPDATE OF state ON knowledge_added_files WHEN new.state='removing' BEGIN
 DELETE FROM file_index_files WHERE added_id=new.id;
 DELETE FROM ask_file_evidence WHERE file_id='added:'||new.id;
END;
CREATE TRIGGER file_index_purge_insert AFTER INSERT ON source_record_lifecycle WHEN new.state='deleted-from-brief' BEGIN
 DELETE FROM ask_file_evidence WHERE record_id=new.record_id;
 DELETE FROM file_index_files WHERE record_id=new.record_id;
END;
CREATE TRIGGER file_index_purge_update AFTER UPDATE ON source_record_lifecycle WHEN new.state='deleted-from-brief' BEGIN
 DELETE FROM ask_file_evidence WHERE record_id=new.record_id;
 DELETE FROM file_index_files WHERE record_id=new.record_id;
END;
CREATE TRIGGER file_index_gmail_remove AFTER DELETE ON gmail_attachment_downloads BEGIN
 DELETE FROM file_index_files WHERE attachment_id=old.attachment_id AND source='gmail';
END;
CREATE TRIGGER file_index_gmail_change AFTER UPDATE OF digest,state ON gmail_attachment_downloads
WHEN old.digest IS NOT new.digest OR old.state IS NOT new.state BEGIN
 DELETE FROM file_index_files WHERE attachment_id=old.attachment_id AND source='gmail';
END;
CREATE TRIGGER file_index_apple_mail_remove AFTER DELETE ON apple_mail_attachment_downloads BEGIN
 DELETE FROM file_index_files WHERE attachment_id=old.attachment_id AND source='apple-mail';
END;
CREATE TRIGGER file_index_apple_mail_change AFTER UPDATE OF digest,state ON apple_mail_attachment_downloads
WHEN old.digest IS NOT new.digest OR old.state IS NOT new.state BEGIN
 DELETE FROM file_index_files WHERE attachment_id=old.attachment_id AND source='apple-mail';
END;
CREATE TRIGGER file_index_outlook_mail_remove AFTER DELETE ON outlook_mail_attachment_downloads BEGIN
 DELETE FROM file_index_files WHERE attachment_id=old.attachment_id AND source='outlook-mail';
END;
CREATE TRIGGER file_index_outlook_mail_change AFTER UPDATE OF digest,state ON outlook_mail_attachment_downloads
WHEN old.digest IS NOT new.digest OR old.state IS NOT new.state BEGIN
 DELETE FROM file_index_files WHERE attachment_id=old.attachment_id AND source='outlook-mail';
END;
CREATE TRIGGER file_index_whatsapp_remove AFTER DELETE ON whatsapp_attachment_downloads BEGIN
 DELETE FROM file_index_files WHERE attachment_id=old.attachment_id AND source='whatsapp';
END;
CREATE TRIGGER file_index_whatsapp_change AFTER UPDATE OF digest,state ON whatsapp_attachment_downloads
WHEN old.digest IS NOT new.digest OR old.state IS NOT new.state BEGIN
 DELETE FROM file_index_files WHERE attachment_id=old.attachment_id AND source='whatsapp';
END;
CREATE TRIGGER file_index_slack_remove AFTER DELETE ON slack_attachment_downloads BEGIN
 DELETE FROM file_index_files WHERE attachment_id=old.attachment_id AND source='slack';
END;
CREATE TRIGGER file_index_slack_change AFTER UPDATE OF digest,state ON slack_attachment_downloads
WHEN old.digest IS NOT new.digest OR old.state IS NOT new.state BEGIN
 DELETE FROM file_index_files WHERE attachment_id=old.attachment_id AND source='slack';
END;
CREATE TRIGGER file_index_imessage_remove AFTER DELETE ON imessage_attachment_copies BEGIN
 DELETE FROM file_index_files WHERE attachment_id=old.attachment_id AND source='imessage';
END;
CREATE TRIGGER file_index_imessage_change AFTER UPDATE OF digest,state ON imessage_attachment_copies
WHEN old.digest IS NOT new.digest OR old.state IS NOT new.state BEGIN
 DELETE FROM file_index_files WHERE attachment_id=old.attachment_id AND source='imessage';
END;
INSERT INTO schema_migrations(version,applied_at) VALUES(129,unixepoch()*1000);
