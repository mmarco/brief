-- Source-owned Apple Notes rows. Additive: no legacy conversion, activation or cursor reset.
CREATE TABLE apple_notes_stores (
  epoch TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  device TEXT NOT NULL,
  inode TEXT NOT NULL,
  active INTEGER NOT NULL CHECK(active IN (0,1))
);
CREATE UNIQUE INDEX apple_notes_active_store ON apple_notes_stores(active) WHERE active=1;
CREATE TABLE apple_notes_accounts (
  account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
  epoch TEXT NOT NULL REFERENCES apple_notes_stores(epoch),
  native_key TEXT NOT NULL,
  UNIQUE(epoch,native_key)
);
CREATE TABLE apple_notes_folders (
  account_id TEXT NOT NULL REFERENCES apple_notes_accounts(account_id) ON DELETE CASCADE,
  folder_key TEXT NOT NULL,
  parent_key TEXT,
  name TEXT NOT NULL,
  PRIMARY KEY(account_id,folder_key)
);
CREATE TABLE apple_notes_notes (
  record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES apple_notes_accounts(account_id) ON DELETE CASCADE,
  native_key TEXT NOT NULL,
  folder_key TEXT,
  created_at INTEGER,
  modified_at INTEGER,
  pinned INTEGER NOT NULL CHECK(pinned IN (0,1)),
  timestamp INTEGER,
  context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
  title TEXT,
  body TEXT NOT NULL,
  body_format TEXT NOT NULL CHECK(body_format IN ('text','html')),
  body_status TEXT NOT NULL CHECK(body_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
  preview TEXT,
  deep_link TEXT,
  provider_revision TEXT,
  normalized_title TEXT,
  normalized_body TEXT NOT NULL,
  normalized_preview TEXT NOT NULL,
  normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
  FOREIGN KEY(account_id,folder_key) REFERENCES apple_notes_folders(account_id,folder_key)
);
CREATE INDEX apple_notes_notes_account_time ON apple_notes_notes(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC);
CREATE INDEX apple_notes_notes_folder ON apple_notes_notes(account_id,folder_key);
CREATE TABLE apple_notes_cutover_state (
  account_id TEXT PRIMARY KEY REFERENCES apple_notes_accounts(account_id) ON DELETE CASCADE,
  phase TEXT NOT NULL CHECK(phase IN ('importing','retiring','complete','error')),
  last_success_at INTEGER,
  cleanup_error TEXT
);
CREATE TABLE apple_notes_control (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  generation INTEGER NOT NULL DEFAULT 0,
  retirement_pending INTEGER NOT NULL DEFAULT 0
);
INSERT INTO apple_notes_control(singleton) VALUES(1);
CREATE TABLE apple_notes_disconnect_pending (singleton INTEGER PRIMARY KEY CHECK(singleton=1));
INSERT INTO schema_migrations(version,applied_at) VALUES(16,unixepoch()*1000);
