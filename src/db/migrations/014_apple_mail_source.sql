-- Apple Mail-owned source data. Additive: no activation, legacy translation or cursor reset.
CREATE TABLE apple_mail_messages (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 message_id TEXT NOT NULL, thread_id TEXT, sent_at INTEGER, received_at INTEGER, timestamp INTEGER,
 context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
 title TEXT, body TEXT NOT NULL, body_format TEXT NOT NULL CHECK(body_format IN ('text','html')),
 body_status TEXT NOT NULL CHECK(body_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 preview TEXT, deep_link TEXT, provider_revision TEXT,
 mailbox_key TEXT NOT NULL,store_key TEXT NOT NULL,rfc_message_id TEXT,source_message_id TEXT,flags INTEGER NOT NULL,read INTEGER NOT NULL,flagged INTEGER NOT NULL,attachment_coverage TEXT NOT NULL,
 normalized_title TEXT, normalized_body TEXT NOT NULL, normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed'))
);
CREATE INDEX apple_mail_messages_account_time ON apple_mail_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC);
CREATE TABLE apple_mail_message_headers (
 record_id TEXT NOT NULL REFERENCES apple_mail_messages(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(record_id,ordinal)
);
CREATE TABLE apple_mail_message_participants (
 record_id TEXT NOT NULL REFERENCES apple_mail_messages(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, role TEXT NOT NULL CHECK(role IN ('sender','to','cc','bcc')),
 kind TEXT NOT NULL CHECK(kind IN ('email','phone','handle')), value TEXT NOT NULL, name TEXT,
 PRIMARY KEY(record_id,ordinal)
);
CREATE INDEX apple_mail_participant_address ON apple_mail_message_participants(value,role);
CREATE TABLE apple_mail_attachments (
 id TEXT PRIMARY KEY, record_id TEXT NOT NULL REFERENCES apple_mail_messages(record_id) ON DELETE CASCADE,
 part_key TEXT NOT NULL, locator_json TEXT, filename TEXT NOT NULL, mime_type TEXT NOT NULL,
 disposition TEXT, content_id TEXT, declared_size INTEGER CHECK(declared_size>=0),
 body_format TEXT CHECK(body_format IN ('text','html')), charset TEXT,
 fingerprint TEXT NOT NULL, UNIQUE(record_id,part_key)
);
CREATE TABLE apple_mail_attachment_downloads (
 attachment_id TEXT PRIMARY KEY REFERENCES apple_mail_attachments(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL, generation INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','downloading','downloaded','cancelled','missing','failed','not-downloaded')),
 phase TEXT NOT NULL DEFAULT 'queued' CHECK(phase IN ('queued','writing','publishing','ready')),
 relative_path TEXT, temp_path TEXT, byte_count INTEGER, digest TEXT,
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, updated_at INTEGER NOT NULL
);
CREATE INDEX apple_mail_download_queue ON apple_mail_attachment_downloads(account_id,state,attachment_id);
-- No source/account FK: cleanup must survive source metadata removal.
CREATE TABLE apple_mail_file_cleanup (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL, relative_path TEXT NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, UNIQUE(account_id,relative_path)
);
CREATE TABLE apple_mail_cutover_state (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 phase TEXT NOT NULL CHECK(phase IN ('importing','retiring','complete','error')),
 legacy_account_key TEXT, last_success_at INTEGER, lower_bound INTEGER,
 cleanup_error TEXT
);
CREATE TABLE apple_mail_disconnect_pending (singleton INTEGER PRIMARY KEY CHECK(singleton=1));
INSERT INTO schema_migrations(version,applied_at) VALUES(14,unixepoch()*1000);

CREATE TABLE apple_mail_stores(epoch TEXT PRIMARY KEY,path TEXT NOT NULL,device TEXT NOT NULL,inode TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1);
CREATE UNIQUE INDEX apple_mail_active_store ON apple_mail_stores(active) WHERE active=1;
CREATE TABLE apple_mail_accounts(account_id TEXT PRIMARY KEY REFERENCES source_accounts(id),epoch TEXT NOT NULL REFERENCES apple_mail_stores(epoch),authority TEXT NOT NULL);
CREATE TABLE apple_mail_control(singleton INTEGER PRIMARY KEY CHECK(singleton=1),generation INTEGER NOT NULL DEFAULT 0,retirement_pending INTEGER NOT NULL DEFAULT 0);
INSERT INTO apple_mail_control(singleton) VALUES(1);
