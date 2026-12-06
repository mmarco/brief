-- Gmail-owned source data. Additive: no activation, legacy translation or cursor reset.
CREATE TABLE gmail_messages (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 message_id TEXT NOT NULL, thread_id TEXT, sent_at INTEGER, received_at INTEGER, timestamp INTEGER,
 context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
 title TEXT, body TEXT NOT NULL, body_format TEXT NOT NULL CHECK(body_format IN ('text','html')),
 body_status TEXT NOT NULL CHECK(body_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 preview TEXT, deep_link TEXT, provider_revision TEXT,
 normalized_title TEXT, normalized_body TEXT NOT NULL, normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed'))
);
CREATE INDEX gmail_messages_account_time ON gmail_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC);
CREATE TABLE gmail_message_headers (
 record_id TEXT NOT NULL REFERENCES gmail_messages(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(record_id,ordinal)
);
CREATE TABLE gmail_message_participants (
 record_id TEXT NOT NULL REFERENCES gmail_messages(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, role TEXT NOT NULL CHECK(role IN ('sender','to','cc','bcc')),
 kind TEXT NOT NULL CHECK(kind IN ('email','phone','handle')), value TEXT NOT NULL, name TEXT,
 PRIMARY KEY(record_id,ordinal)
);
CREATE INDEX gmail_participant_address ON gmail_message_participants(value,role);
CREATE TABLE gmail_message_labels (
 record_id TEXT NOT NULL REFERENCES gmail_messages(record_id) ON DELETE CASCADE,
 label TEXT NOT NULL, PRIMARY KEY(record_id,label)
);
CREATE TABLE gmail_attachments (
 id TEXT PRIMARY KEY, record_id TEXT NOT NULL REFERENCES gmail_messages(record_id) ON DELETE CASCADE,
 part_key TEXT NOT NULL, provider_id TEXT, filename TEXT NOT NULL, mime_type TEXT NOT NULL,
 disposition TEXT, content_id TEXT, declared_size INTEGER CHECK(declared_size>=0),
 body_format TEXT CHECK(body_format IN ('text','html')), charset TEXT, inline_data TEXT,
 fingerprint TEXT NOT NULL, UNIQUE(record_id,part_key)
);
CREATE TABLE gmail_attachment_downloads (
 attachment_id TEXT PRIMARY KEY REFERENCES gmail_attachments(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL, generation INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','downloading','downloaded','cancelled','missing','failed')),
 phase TEXT NOT NULL DEFAULT 'queued' CHECK(phase IN ('queued','writing','publishing','ready')),
 relative_path TEXT, temp_path TEXT, byte_count INTEGER, digest TEXT,
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, updated_at INTEGER NOT NULL
);
CREATE INDEX gmail_download_queue ON gmail_attachment_downloads(account_id,state,attachment_id);
-- No source/account FK: cleanup must survive source metadata removal.
CREATE TABLE gmail_file_cleanup (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL, relative_path TEXT NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, UNIQUE(account_id,relative_path)
);
CREATE TABLE gmail_cutover_state (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 phase TEXT NOT NULL CHECK(phase IN ('importing','retiring','complete','error')),
 legacy_account_key TEXT, last_success_at INTEGER, lower_bound INTEGER,
 cleanup_error TEXT
);
CREATE TABLE gmail_disconnect_pending (singleton INTEGER PRIMARY KEY CHECK(singleton=1));
INSERT INTO schema_migrations(version,applied_at) VALUES(13,unixepoch()*1000);
