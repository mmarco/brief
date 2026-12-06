-- add-whatsapp-source: WhatsApp as a ninth source, read through Brief-owned
-- wacli stores (linked devices). Additive only: one source_kinds row and new
-- tables. No precheck, foreign keys stay on, no existing row changes, and no
-- account is enabled: an upgraded profile shows "Add WhatsApp account".
INSERT INTO source_kinds(source) VALUES('whatsapp');

-- One Brief-owned wacli store per WhatsApp account. The account key is the
-- paired number (whatsapp:<E.164>); store_id names the private directory
-- <userData>/whatsapp/stores/<store_id>; store_epoch changes whenever a new
-- store replaces the old one (reconnect after Disconnect), which starts a new
-- walk. A NULL account_id is a store still pairing. Never holds key material.
CREATE TABLE whatsapp_stores (
 store_id TEXT PRIMARY KEY,
 account_id TEXT UNIQUE REFERENCES source_accounts(id) ON DELETE CASCADE,
 store_epoch TEXT NOT NULL,
 own_jid TEXT,
 own_lid TEXT,
 link_state TEXT NOT NULL CHECK(link_state IN ('pairing','linked','logged-out')),
 created_at INTEGER NOT NULL,
 linked_at INTEGER
);

CREATE TABLE whatsapp_chats (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 chat_jid TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('direct','group')),
 name TEXT NOT NULL,
 PRIMARY KEY(account_id,chat_jid)
);
-- Group chat members (or the other party of a direct chat) as last imported.
CREATE TABLE whatsapp_chat_members (
 account_id TEXT NOT NULL, chat_jid TEXT NOT NULL, ordinal INTEGER NOT NULL,
 jid TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('phone','handle')), value TEXT NOT NULL, name TEXT,
 PRIMARY KEY(account_id,chat_jid,ordinal),
 FOREIGN KEY(account_id,chat_jid) REFERENCES whatsapp_chats(account_id,chat_jid) ON DELETE CASCADE
);
CREATE INDEX whatsapp_member_value ON whatsapp_chat_members(value);

CREATE TABLE whatsapp_messages (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 chat_jid TEXT NOT NULL, message_id TEXT NOT NULL, timestamp INTEGER NOT NULL,
 direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing')),
 quoted_message_id TEXT, forwarded INTEGER NOT NULL CHECK(forwarded IN (0,1)), edited_at INTEGER,
 deleted_at INTEGER, deletion_reason TEXT CHECK(deletion_reason IN ('sender-deleted','deleted-for-me','deleted')),
 context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
 title TEXT, body TEXT NOT NULL, body_format TEXT NOT NULL CHECK(body_format IN ('text','html')),
 body_status TEXT NOT NULL CHECK(body_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 preview TEXT, normalized_title TEXT, normalized_body TEXT NOT NULL, normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 CHECK((deleted_at IS NULL) = (deletion_reason IS NULL)),
 UNIQUE(account_id,chat_jid,message_id)
);
CREATE INDEX whatsapp_messages_account_time ON whatsapp_messages(account_id,timestamp DESC,record_id DESC);
CREATE INDEX whatsapp_messages_chat_time ON whatsapp_messages(account_id,chat_jid,timestamp DESC);

-- Sender and recipients of each message; the user is the one is_self row.
CREATE TABLE whatsapp_message_participants (
 record_id TEXT NOT NULL REFERENCES whatsapp_messages(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, role TEXT NOT NULL CHECK(role IN ('sender','to')), is_self INTEGER NOT NULL CHECK(is_self IN (0,1)),
 jid TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('phone','handle')), value TEXT NOT NULL, name TEXT,
 PRIMARY KEY(record_id,ordinal)
);
CREATE INDEX whatsapp_participant_value ON whatsapp_message_participants(value,role);

-- Reactions folded onto the message they react to (a sender's latest wins).
CREATE TABLE whatsapp_reactions (
 record_id TEXT NOT NULL REFERENCES whatsapp_messages(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, emoji TEXT NOT NULL, is_self INTEGER NOT NULL CHECK(is_self IN (0,1)),
 jid TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('phone','handle')), value TEXT NOT NULL, name TEXT,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(record_id,ordinal)
);

CREATE TABLE whatsapp_attachments (
 id TEXT PRIMARY KEY, record_id TEXT NOT NULL REFERENCES whatsapp_messages(record_id) ON DELETE CASCADE,
 attachment_key TEXT NOT NULL, ordinal INTEGER NOT NULL, media_type TEXT NOT NULL, mime_type TEXT, filename TEXT,
 declared_size INTEGER CHECK(declared_size>=0), caption TEXT, downloadable INTEGER NOT NULL CHECK(downloadable IN (0,1)),
 unavailable_at INTEGER, fingerprint TEXT NOT NULL,
 UNIQUE(record_id,attachment_key)
);
CREATE TABLE whatsapp_attachment_downloads (
 attachment_id TEXT PRIMARY KEY REFERENCES whatsapp_attachments(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL, generation INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','on-demand','downloading','downloaded','cancelled','missing','unavailable','failed')),
 phase TEXT NOT NULL DEFAULT 'queued' CHECK(phase IN ('queued','writing','publishing','ready')),
 relative_path TEXT, temp_path TEXT, byte_count INTEGER, digest TEXT,
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, updated_at INTEGER NOT NULL,
 -- When the user last opened the message: requested downloads go first.
 requested_at INTEGER
);
CREATE INDEX whatsapp_download_queue ON whatsapp_attachment_downloads(account_id,state,attachment_id);
-- No source/account FK: cleanup must survive source metadata removal.
CREATE TABLE whatsapp_file_cleanup (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL, relative_path TEXT NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, UNIQUE(account_id,relative_path)
);

-- Older history per chat: whether it reached the window, the phone had
-- nothing older, or requests went unanswered (retried with backoff).
CREATE TABLE whatsapp_chat_coverage (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 chat_jid TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','reached','exhausted','unanswered')),
 oldest_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER, error_code TEXT, updated_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,chat_jid)
);

-- Per-account walk coverage (the older sources call theirs *_cutover_state).
CREATE TABLE whatsapp_account_coverage (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 lower_bound INTEGER, walk_completed_at INTEGER, last_success_at INTEGER
);

INSERT INTO schema_migrations(version, applied_at) VALUES (41, unixepoch() * 1000);
