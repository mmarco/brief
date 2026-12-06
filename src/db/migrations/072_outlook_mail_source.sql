-- add-microsoft-outlook-mail: Microsoft accounts and Outlook Mail as a thirteenth source. One source_kinds row and new
-- tables. Additive: no existing row changes and no account is enabled; an upgraded profile shows "Not connected".
INSERT INTO source_kinds(source) VALUES('outlook-mail');

CREATE TABLE microsoft_accounts (
 account_key TEXT PRIMARY KEY,
 address TEXT NOT NULL,
 tenant_id TEXT NOT NULL,
 account_type TEXT NOT NULL CHECK(account_type IN ('personal','work')),
 tenant_domain TEXT,
 home_account_id TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 verified_at INTEGER NOT NULL
);
CREATE TABLE microsoft_account_addresses (
 account_key TEXT NOT NULL REFERENCES microsoft_accounts(account_key) ON DELETE CASCADE,
 address TEXT NOT NULL,
 PRIMARY KEY(account_key,address)
) WITHOUT ROWID;
CREATE INDEX microsoft_account_addresses_address ON microsoft_account_addresses(address);
CREATE TABLE microsoft_source_consent (
 account_key TEXT NOT NULL REFERENCES microsoft_accounts(account_key) ON DELETE CASCADE,
 source TEXT NOT NULL REFERENCES source_kinds(source),
 state TEXT NOT NULL CHECK(state IN ('granted','admin-approval-needed','reconnect-needed','permission-missing')),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(account_key,source)
) WITHOUT ROWID;

CREATE TABLE outlook_mail_account_state (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 phase TEXT NOT NULL CHECK(phase IN ('importing','complete')),
 lower_bound INTEGER, last_success_at INTEGER
);
CREATE TABLE outlook_mail_folders (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 folder_id TEXT NOT NULL, parent_id TEXT, name TEXT NOT NULL,
 role TEXT CHECK(role IN ('inbox','sentitems','drafts','archive','junkemail','deleteditems','outbox','syncissues')),
 held INTEGER NOT NULL CHECK(held IN (0,1)), delta_link TEXT,
 PRIMARY KEY(account_id,folder_id)
);
CREATE TABLE outlook_mail_messages (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 message_id TEXT NOT NULL, thread_id TEXT, internet_message_id TEXT,
 folder_id TEXT NOT NULL, folder_role TEXT, folder_name TEXT NOT NULL,
 held INTEGER NOT NULL CHECK(held IN (0,1)),
 sent_at INTEGER, received_at INTEGER, timestamp INTEGER,
 context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
 title TEXT, body TEXT NOT NULL, body_format TEXT NOT NULL CHECK(body_format IN ('text','html')),
 body_status TEXT NOT NULL CHECK(body_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 preview TEXT, deep_link TEXT, provider_revision TEXT, categories_json TEXT NOT NULL DEFAULT '[]',
 on_behalf_json TEXT, reply_to_json TEXT NOT NULL DEFAULT '[]',
 provider_unread INTEGER NOT NULL DEFAULT 0, provider_inbox INTEGER NOT NULL DEFAULT 0,
 provider_starred INTEGER NOT NULL DEFAULT 0, provider_sent INTEGER NOT NULL DEFAULT 0, provider_draft INTEGER NOT NULL DEFAULT 0,
 normalized_title TEXT, normalized_body TEXT NOT NULL, normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed'))
);
CREATE INDEX outlook_mail_messages_account_time ON outlook_mail_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC);
-- `held` sits before the time so every held conversation read (representative, newer member, history window) seeks
-- held rows in order and answers its held test from the index.
CREATE INDEX outlook_mail_thread_history ON outlook_mail_messages(account_id,thread_id,held,coalesce(timestamp,-8640000000000001) DESC,record_id DESC);
CREATE INDEX outlook_mail_messages_folder ON outlook_mail_messages(account_id,folder_id);
CREATE INDEX outlook_mail_messages_unread ON outlook_mail_messages(account_id,timestamp DESC,record_id,provider_inbox) WHERE provider_unread=1 AND held=1;
CREATE INDEX outlook_mail_messages_inbox ON outlook_mail_messages(account_id,provider_unread,record_id) WHERE provider_inbox=1 AND held=1;
CREATE INDEX outlook_mail_messages_starred ON outlook_mail_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC) WHERE provider_starred=1 AND held=1;
CREATE INDEX outlook_mail_messages_sent ON outlook_mail_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC) WHERE provider_sent=1 AND held=1;
CREATE INDEX outlook_mail_messages_draft ON outlook_mail_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC) WHERE provider_draft=1 AND held=1;
CREATE INDEX outlook_mail_messages_incomplete ON outlook_mail_messages(account_id) WHERE normalized_status IN ('not-downloaded','partial','failed');
CREATE TABLE outlook_mail_message_headers (
 record_id TEXT NOT NULL REFERENCES outlook_mail_messages(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(record_id,ordinal)
);
CREATE TABLE outlook_mail_message_participants (
 record_id TEXT NOT NULL REFERENCES outlook_mail_messages(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, role TEXT NOT NULL CHECK(role IN ('sender','to','cc','bcc')),
 kind TEXT NOT NULL CHECK(kind IN ('email','phone','handle')), value TEXT NOT NULL, name TEXT,
 PRIMARY KEY(record_id,ordinal)
);
CREATE INDEX outlook_mail_participant_address ON outlook_mail_message_participants(value,role);
CREATE TABLE outlook_mail_attachments (
 id TEXT PRIMARY KEY, record_id TEXT NOT NULL REFERENCES outlook_mail_messages(record_id) ON DELETE CASCADE,
 attachment_key TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('file','item','reference')),
 filename TEXT NOT NULL, mime_type TEXT NOT NULL, declared_size INTEGER CHECK(declared_size>=0),
 is_inline INTEGER NOT NULL CHECK(is_inline IN (0,1)), content_id TEXT, link TEXT,
 fingerprint TEXT NOT NULL, UNIQUE(record_id,attachment_key)
);
CREATE TABLE outlook_mail_attachment_downloads (
 attachment_id TEXT PRIMARY KEY REFERENCES outlook_mail_attachments(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL, generation INTEGER NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','downloading','downloaded','cancelled','missing','failed')),
 phase TEXT NOT NULL DEFAULT 'queued' CHECK(phase IN ('queued','writing','publishing','ready')),
 relative_path TEXT, temp_path TEXT, byte_count INTEGER, digest TEXT,
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, updated_at INTEGER NOT NULL
);
CREATE INDEX outlook_mail_download_queue ON outlook_mail_attachment_downloads(account_id,state,attachment_id);
CREATE INDEX outlook_mail_files_path ON outlook_mail_attachment_downloads(relative_path);
CREATE INDEX outlook_mail_files_temp ON outlook_mail_attachment_downloads(temp_path);
-- No source/account FK: cleanup must survive source metadata removal.
CREATE TABLE outlook_mail_file_cleanup (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL, relative_path TEXT NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0, error_code TEXT, expected_device INTEGER, expected_inode INTEGER,
 UNIQUE(account_id,relative_path)
);
CREATE INDEX outlook_mail_cleanup_path ON outlook_mail_file_cleanup(relative_path);

-- Inbox page generations (migration 067's pattern): any Outlook message or participant write moves its account's revision.
CREATE TRIGGER attention_generation_outlook_mail_messages_insert AFTER INSERT ON outlook_mail_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_outlook_mail_messages_update AFTER UPDATE ON outlook_mail_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_outlook_mail_messages_delete AFTER DELETE ON outlook_mail_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_outlook_mail_message_participants_insert AFTER INSERT ON outlook_mail_message_participants BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=new.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_outlook_mail_message_participants_delete AFTER DELETE ON outlook_mail_message_participants BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=old.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;

-- Brief stars on Outlook mail: 070's inbox_mail_stars admits only Gmail and Apple Mail in its source CHECK, so it is
-- rebuilt with 'outlook-mail' added, every row kept, and 070's three star-generation triggers recreated as they were.
-- No table references it (it is not a parent), so foreign keys stay on.
ALTER TABLE inbox_mail_stars RENAME TO inbox_mail_stars_070;
CREATE TABLE inbox_mail_stars (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 source TEXT NOT NULL CHECK(source IN ('gmail','apple-mail','outlook-mail')),
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('native','record')),
 identity_id TEXT NOT NULL CHECK(length(identity_id) BETWEEN 1 AND 65536),
 created_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,identity_kind,identity_id)
) WITHOUT ROWID;
INSERT INTO inbox_mail_stars(account_id,source,identity_kind,identity_id,created_at)
 SELECT account_id,source,identity_kind,identity_id,created_at FROM inbox_mail_stars_070;
DROP TABLE inbox_mail_stars_070;
CREATE TRIGGER star_generation_inbox_mail_stars_insert AFTER INSERT ON inbox_mail_stars BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_inbox_mail_stars_update AFTER UPDATE ON inbox_mail_stars BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_inbox_mail_stars_delete AFTER DELETE ON inbox_mail_stars BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;

-- Per-source attention rules for Outlook Mail, exactly as Gmail's: 067's inbox_message_attention admits only the
-- sources it knew in its CHECKs, so it is rebuilt with 'outlook-mail' admitted for every type but mentions, every row
-- kept (the copy runs before the triggers exist, so it is no policy change), and 067's three policy-revision triggers
-- recreated as they were. No table references it (it is not a parent), so foreign keys stay on.
ALTER TABLE inbox_message_attention RENAME TO inbox_message_attention_067;
CREATE TABLE inbox_message_attention (
 type TEXT NOT NULL CHECK(type IN ('direct','mentions','replies','group','cc','broadcasts')),
 source TEXT NOT NULL CHECK(source IN ('all','gmail','apple-mail','outlook-mail','slack','imessage','whatsapp')),
 level TEXT NOT NULL CHECK(level IN ('always','priorities','never')),
 PRIMARY KEY(type,source),
 CHECK(source='all' OR type IN ('direct','group') OR
  (type='mentions' AND source='slack') OR
  (type IN ('replies','broadcasts') AND source IN ('gmail','apple-mail','outlook-mail','slack')) OR
  (type='cc' AND source IN ('gmail','apple-mail','outlook-mail')))
) WITHOUT ROWID;
INSERT INTO inbox_message_attention(type,source,level) SELECT type,source,level FROM inbox_message_attention_067;
DROP TABLE inbox_message_attention_067;
CREATE TRIGGER inbox_attention_message_insert AFTER INSERT ON inbox_message_attention BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_message_update AFTER UPDATE ON inbox_message_attention BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_message_delete AFTER DELETE ON inbox_message_attention BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;

-- Conversation attention rules for Outlook Mail, as for Gmail: 071's attention_conversation_overrides admits only the
-- sources it knew in its source CHECK, so it is rebuilt with 'outlook-mail' added, every row kept (the copy runs before
-- the triggers exist, so it moves no account generation), and 071's three account-generation triggers recreated as
-- they were. No table references it (it is not a parent), so foreign keys stay on.
ALTER TABLE attention_conversation_overrides RENAME TO attention_conversation_overrides_071;
CREATE TABLE attention_conversation_overrides (
 source TEXT NOT NULL CHECK(source IN ('gmail','apple-mail','outlook-mail','slack','imessage','whatsapp')),
 account_key TEXT NOT NULL CHECK(length(account_key)>0),
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('native','record')),
 native_conversation_id TEXT NOT NULL CHECK(length(native_conversation_id)>0),
 attention TEXT NOT NULL CHECK(attention IN ('always','priorities','never')),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(source,account_key,identity_kind,native_conversation_id)
) WITHOUT ROWID;
INSERT INTO attention_conversation_overrides(source,account_key,identity_kind,native_conversation_id,attention,updated_at)
 SELECT source,account_key,identity_kind,native_conversation_id,attention,updated_at FROM attention_conversation_overrides_071;
DROP TABLE attention_conversation_overrides_071;
CREATE TRIGGER attention_conversation_override_insert AFTER INSERT ON attention_conversation_overrides BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision)
 SELECT id,1 FROM source_accounts WHERE source=new.source AND account_key=new.account_key
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_conversation_override_update AFTER UPDATE ON attention_conversation_overrides BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision)
 SELECT id,1 FROM source_accounts WHERE source=new.source AND account_key=new.account_key
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_conversation_override_delete AFTER DELETE ON attention_conversation_overrides BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision)
 SELECT id,1 FROM source_accounts WHERE source=old.source AND account_key=old.account_key
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;

INSERT INTO schema_migrations(version,applied_at) VALUES(72,unixepoch()*1000);
