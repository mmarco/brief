-- Option C: local state only; no source/Ask rewrite or activation. FK stays on.
ALTER TABLE record_read_state ADD COLUMN choice_revision INTEGER NOT NULL DEFAULT 0 CHECK(choice_revision>=0);

CREATE TABLE chat_navigation_state (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 mode TEXT NOT NULL CHECK(mode IN ('chat','brief')),
 sources_json TEXT NOT NULL, accounts_json TEXT NOT NULL
);
CREATE TABLE chat_follow_overrides (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 source TEXT NOT NULL CHECK(source IN ('slack','imessage')),
 conversation_id TEXT NOT NULL, parent_id TEXT NOT NULL,
 followed INTEGER NOT NULL CHECK(followed IN (0,1)), updated_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,conversation_id,parent_id)
);
CREATE TABLE chat_favorites (
 id TEXT PRIMARY KEY, target_key TEXT NOT NULL UNIQUE,
 kind TEXT NOT NULL CHECK(kind IN ('conversation','contact','search')),
 account_id TEXT REFERENCES source_accounts(id) ON DELETE CASCADE,
 source TEXT CHECK(source IN ('slack','whatsapp','imessage')),
 conversation_id TEXT, contact_id TEXT, query TEXT, created_at INTEGER NOT NULL,
 CHECK ((kind='conversation' AND account_id IS NOT NULL AND source IS NOT NULL AND conversation_id IS NOT NULL AND contact_id IS NULL AND query IS NULL)
 OR (kind='contact' AND account_id IS NULL AND source IS NULL AND conversation_id IS NULL AND contact_id IS NOT NULL AND query IS NULL)
 OR (kind='search' AND account_id IS NULL AND source IS NULL AND conversation_id IS NULL AND contact_id IS NULL AND query IS NOT NULL))
);
CREATE TABLE chat_drafts (
 id TEXT PRIMARY KEY,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 source TEXT NOT NULL CHECK(source IN ('slack','whatsapp','imessage')),
 conversation_id TEXT, parent_id TEXT, body TEXT NOT NULL DEFAULT '',
 revision INTEGER NOT NULL CHECK(revision>0), generation INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 CHECK(parent_id IS NULL OR conversation_id IS NOT NULL)
);
CREATE INDEX chat_favorites_account ON chat_favorites(account_id);
CREATE INDEX chat_drafts_account ON chat_drafts(account_id);
CREATE UNIQUE INDEX chat_drafts_target ON chat_drafts(account_id,conversation_id,coalesce(parent_id,'')) WHERE conversation_id IS NOT NULL;
CREATE INDEX chat_drafts_updated ON chat_drafts(updated_at DESC,id DESC);
CREATE TABLE chat_draft_recipients (
 draft_id TEXT NOT NULL REFERENCES chat_drafts(id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, native_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('slack-user','phone','email','handle')),
 label TEXT NOT NULL, contact_id TEXT,
 PRIMARY KEY(draft_id,ordinal), UNIQUE(draft_id,native_id)
);
CREATE TABLE chat_draft_files (
 id TEXT PRIMARY KEY, draft_id TEXT NOT NULL REFERENCES chat_drafts(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 filename TEXT NOT NULL, bytes INTEGER, digest TEXT, relative_path TEXT NOT NULL UNIQUE,
 generation INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','ready','missing','failed')),
 error_code TEXT, expected_device INTEGER, expected_inode INTEGER,
 CHECK(length(id)=64), CHECK(bytes IS NULL OR bytes>=0)
);
CREATE INDEX chat_draft_files_draft ON chat_draft_files(draft_id,id);
CREATE TABLE chat_draft_file_jobs (
 file_id TEXT PRIMARY KEY REFERENCES chat_draft_files(id) ON DELETE CASCADE,
 phase TEXT NOT NULL CHECK(phase IN ('queued','writing','verified','published')),
 temp_relative_path TEXT NOT NULL, digest TEXT, bytes INTEGER,
 expected_device INTEGER, expected_inode INTEGER
);
-- Cleanup must outlive draft/account FK deletion. Never holds an original chooser path.
CREATE TABLE chat_draft_file_cleanup (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL, relative_path TEXT NOT NULL UNIQUE,
 expected_device INTEGER, expected_inode INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
 error_code TEXT
);
CREATE TRIGGER chat_draft_files_cleanup BEFORE DELETE ON chat_draft_files BEGIN
 INSERT OR IGNORE INTO chat_draft_file_cleanup(id,account_id,relative_path,expected_device,expected_inode)
 VALUES(old.id,old.account_id,old.relative_path,old.expected_device,old.expected_inode);
 INSERT OR IGNORE INTO chat_draft_file_cleanup(id,account_id,relative_path,expected_device,expected_inode)
 SELECT old.id||':temp',old.account_id,j.temp_relative_path,j.expected_device,j.expected_inode
 FROM chat_draft_file_jobs j WHERE j.file_id=old.id;
END;
CREATE TABLE chat_mark_read_jobs (
 id TEXT PRIMARY KEY, scope_json TEXT NOT NULL, started_at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('preparing','running','paused','cancelled','complete','failed')),
 total INTEGER NOT NULL DEFAULT 0, processed INTEGER NOT NULL DEFAULT 0,
 skipped INTEGER NOT NULL DEFAULT 0, error_code TEXT
);
CREATE TABLE chat_mark_read_records (
 job_id TEXT NOT NULL REFERENCES chat_mark_read_jobs(id) ON DELETE CASCADE,
 record_id TEXT NOT NULL, account_id TEXT NOT NULL, revision INTEGER NOT NULL,
 choice_revision INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1)),
 PRIMARY KEY(job_id,record_id)
);
CREATE INDEX chat_mark_read_pending ON chat_mark_read_records(job_id,done,record_id);
CREATE INDEX chat_mark_read_account ON chat_mark_read_records(account_id,job_id,done);
CREATE TABLE chat_mark_read_accounts (
 job_id TEXT NOT NULL REFERENCES chat_mark_read_jobs(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 PRIMARY KEY(job_id,account_id)
);
CREATE INDEX chat_mark_read_accounts_account ON chat_mark_read_accounts(account_id,job_id);
CREATE INDEX imessage_chat_history ON imessage_messages(account_id,chat_guid,timestamp DESC,record_id DESC);
CREATE INDEX imessage_reply_guid ON imessage_messages(account_id,chat_guid,reply_to_guid,guid);
CREATE INDEX imessage_thread_guid ON imessage_messages(account_id,chat_guid,thread_originator_guid,timestamp DESC,record_id DESC);
CREATE INDEX imessage_native_guid ON imessage_messages(account_id,chat_guid,guid);
CREATE INDEX whatsapp_chat_history ON whatsapp_messages(account_id,chat_jid,timestamp DESC,record_id DESC);
CREATE INDEX slack_chat_history ON slack_messages(account_id,conversation_id,ts DESC,record_id DESC);
-- Exact recipient witnesses and self exclusions used by the bounded save transaction.
CREATE INDEX imessage_chat_member_native ON imessage_chat_members(account_id,value,kind);
CREATE INDEX whatsapp_chat_member_native ON whatsapp_chat_members(account_id,jid,kind);
CREATE INDEX imessage_participant_self ON imessage_message_participants(value,is_self,record_id);
CREATE INDEX whatsapp_participant_native ON whatsapp_message_participants(jid,is_self,record_id);
INSERT INTO schema_migrations(version,applied_at) VALUES(62,unixepoch()*1000);
