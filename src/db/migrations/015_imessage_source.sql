-- iMessage-owned source data, plus the shared journal for deleting a source's
-- legacy Content copies. Additive: no activation, legacy translation or cursor reset.
CREATE TABLE imessage_chats (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 chat_guid TEXT NOT NULL, row_id INTEGER NOT NULL, identifier TEXT NOT NULL, display_name TEXT NOT NULL,
 is_group INTEGER NOT NULL CHECK(is_group IN (0,1)), service TEXT NOT NULL,
 PRIMARY KEY(account_id,chat_guid)
);
CREATE TABLE imessage_chat_members (
 account_id TEXT NOT NULL, chat_guid TEXT NOT NULL, ordinal INTEGER NOT NULL,
 handle TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('email','phone','handle')), value TEXT NOT NULL,
 PRIMARY KEY(account_id,chat_guid,ordinal),
 FOREIGN KEY(account_id,chat_guid) REFERENCES imessage_chats(account_id,chat_guid) ON DELETE CASCADE
);
CREATE INDEX imessage_member_value ON imessage_chat_members(value);
-- The repository keeps chat_guid consistent with imessage_chats in the caller's
-- transaction; no FK, so a whole-account cascade never depends on delete order.
CREATE TABLE imessage_messages (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 guid TEXT NOT NULL, row_id INTEGER NOT NULL, chat_guid TEXT NOT NULL, timestamp INTEGER NOT NULL,
 direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing')), service TEXT NOT NULL, receiving_handle TEXT,
 reply_to_guid TEXT, thread_originator_guid TEXT,
 context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
 title TEXT, body TEXT NOT NULL, body_format TEXT NOT NULL CHECK(body_format IN ('text','html')),
 body_status TEXT NOT NULL CHECK(body_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 preview TEXT, normalized_title TEXT, normalized_body TEXT NOT NULL, normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed'))
);
CREATE INDEX imessage_messages_account_time ON imessage_messages(account_id,timestamp DESC,record_id DESC);
CREATE INDEX imessage_messages_chat_time ON imessage_messages(account_id,chat_guid,timestamp DESC);
-- Sender and recipients of each message, like mail participants. The user is the
-- one is_self row (handle null when the helper reported no receiving handle).
-- Recipients are the chat's members as reported at import: Messages keeps no
-- per-message recipient list.
CREATE TABLE imessage_message_participants (
 record_id TEXT NOT NULL REFERENCES imessage_messages(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, role TEXT NOT NULL CHECK(role IN ('sender','to')), is_self INTEGER NOT NULL CHECK(is_self IN (0,1)),
 handle TEXT, kind TEXT CHECK(kind IN ('email','phone','handle')), value TEXT,
 CHECK(is_self=1 OR (handle IS NOT NULL AND kind IS NOT NULL AND value IS NOT NULL)),
 PRIMARY KEY(record_id,ordinal)
);
CREATE INDEX imessage_participant_value ON imessage_message_participants(value,role);
CREATE TABLE imessage_reactions (
 record_id TEXT NOT NULL REFERENCES imessage_messages(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, row_id INTEGER NOT NULL, type TEXT NOT NULL, emoji TEXT NOT NULL,
 sender_handle TEXT, sender_kind TEXT CHECK(sender_kind IN ('email','phone','handle')), sender_value TEXT,
 direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing')), created_at INTEGER NOT NULL,
 PRIMARY KEY(record_id,ordinal)
);
CREATE TABLE imessage_attachments (
 id TEXT PRIMARY KEY, record_id TEXT NOT NULL REFERENCES imessage_messages(record_id) ON DELETE CASCADE,
 attachment_key TEXT NOT NULL, ordinal INTEGER NOT NULL, filename TEXT NOT NULL, transfer_name TEXT NOT NULL,
 uti TEXT, mime_type TEXT, declared_size INTEGER CHECK(declared_size>=0), is_sticker INTEGER NOT NULL CHECK(is_sticker IN (0,1)),
 original_path TEXT, original_missing INTEGER NOT NULL CHECK(original_missing IN (0,1)), fingerprint TEXT NOT NULL,
 UNIQUE(record_id,attachment_key)
);
CREATE TABLE imessage_attachment_copies (
 attachment_id TEXT PRIMARY KEY REFERENCES imessage_attachments(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL, generation INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','copying','copied','cancelled','missing','unavailable','failed')),
 phase TEXT NOT NULL DEFAULT 'queued' CHECK(phase IN ('queued','writing','publishing','ready')),
 relative_path TEXT, temp_path TEXT, byte_count INTEGER, digest TEXT,
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, updated_at INTEGER NOT NULL
);
CREATE INDEX imessage_copy_queue ON imessage_attachment_copies(account_id,state,attachment_id);
-- No source/account FK: cleanup must survive source metadata removal.
CREATE TABLE imessage_file_cleanup (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL, relative_path TEXT NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, UNIQUE(account_id,relative_path)
);
CREATE TABLE imessage_cutover_state (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 phase TEXT NOT NULL CHECK(phase IN ('importing','retiring','complete','error')),
 legacy_verified INTEGER NOT NULL DEFAULT 0 CHECK(legacy_verified IN (0,1)),
 lower_bound INTEGER, walk_completed_at INTEGER, last_success_at INTEGER, cleanup_error TEXT
);
-- One row per source whose legacy Content copies a confirmed deletion must
-- still remove. Replaces the Gmail-only gmail_disconnect_pending singleton,
-- which stays in place unused so a downgraded build's queries do not fail.
CREATE TABLE source_legacy_cleanup (
 source TEXT PRIMARY KEY CHECK(source IN ('gmail','apple-mail','imessage','apple-notes','apple-calendar','apple-contacts')),
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, created_at INTEGER NOT NULL
);
INSERT INTO source_legacy_cleanup(source,created_at) SELECT 'gmail',unixepoch()*1000 FROM gmail_disconnect_pending;
DELETE FROM gmail_disconnect_pending;
INSERT INTO schema_migrations(version,applied_at) VALUES(15,unixepoch()*1000);
