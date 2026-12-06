-- add-google-drive-search: opt-in metadata only. No existing account is enabled.
INSERT INTO source_kinds(source) VALUES('google-drive');

CREATE TABLE google_drive_files (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 native_key TEXT NOT NULL,
 file_id TEXT NOT NULL,
 title TEXT NOT NULL,
 mime_type TEXT NOT NULL,
 description TEXT,
 owner_names_json TEXT NOT NULL,
 owner_emails_json TEXT NOT NULL,
 parent_ids_json TEXT NOT NULL,
 parent_names_json TEXT NOT NULL,
 created_at INTEGER,
 modified_at INTEGER,
 size INTEGER CHECK(size IS NULL OR size >= 0),
 web_view_link TEXT,
 provider_revision TEXT,
 context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
 timestamp INTEGER,
 normalized_title TEXT,
 normalized_body TEXT NOT NULL,
 normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL CHECK(normalized_status='not-downloaded'),
 UNIQUE(account_id,native_key),
 CHECK(native_key=file_id),
 CHECK(normalized_body='')
);
CREATE INDEX google_drive_files_account_time ON google_drive_files(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC);
CREATE INDEX google_drive_files_account_file ON google_drive_files(account_id,file_id);

-- Round-robin scheduling prevents a large user corpus from starving shared drives.
CREATE TABLE google_drive_account_state (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 next_corpus_index INTEGER NOT NULL DEFAULT 0 CHECK(next_corpus_index>=0),
 last_success_at INTEGER,
 last_error TEXT
);

INSERT INTO schema_migrations(version, applied_at) VALUES(51, unixepoch() * 1000);
