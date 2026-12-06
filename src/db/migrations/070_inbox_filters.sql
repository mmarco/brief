-- consolidate-inbox-filters: what Inbox's Starred, Drafts and Sent views, their counts and the persisted Inbox
-- source choice need. Additive only: new columns with defaults, new tables, triggers and indexes. No parent table is
-- rebuilt (foreign keys stay on) and there is no precheck. An older build refuses the profile (ProfileTooNewError).
--
-- Gmail: the message row also carries STARRED, SENT and DRAFT, as 059 made it carry UNREAD and INBOX-without-DRAFT.
-- Filled here from the stored labels (only rows that hold one of them change), then kept by 059's three label
-- triggers, recreated to maintain all five columns.
ALTER TABLE gmail_messages ADD COLUMN provider_starred INTEGER NOT NULL DEFAULT 0;
ALTER TABLE gmail_messages ADD COLUMN provider_sent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE gmail_messages ADD COLUMN provider_draft INTEGER NOT NULL DEFAULT 0;
UPDATE gmail_messages SET
  provider_starred=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='STARRED'),
  provider_sent=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='SENT'),
  provider_draft=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='DRAFT')
WHERE record_id IN (SELECT record_id FROM gmail_message_labels WHERE label IN ('STARRED','SENT','DRAFT'));
DROP TRIGGER gmail_message_labels_state_insert;
DROP TRIGGER gmail_message_labels_state_delete;
DROP TRIGGER gmail_message_labels_state_update;
CREATE TRIGGER gmail_message_labels_state_insert AFTER INSERT ON gmail_message_labels
  WHEN new.label IN ('UNREAD','INBOX','DRAFT','STARRED','SENT') BEGIN
  UPDATE gmail_messages SET
    provider_unread=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=new.record_id AND l.label='UNREAD'),
    provider_inbox=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=new.record_id AND l.label='INBOX')
      AND NOT EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=new.record_id AND l.label='DRAFT'),
    provider_starred=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=new.record_id AND l.label='STARRED'),
    provider_sent=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=new.record_id AND l.label='SENT'),
    provider_draft=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=new.record_id AND l.label='DRAFT')
  WHERE record_id=new.record_id;
END;
CREATE TRIGGER gmail_message_labels_state_delete AFTER DELETE ON gmail_message_labels
  WHEN old.label IN ('UNREAD','INBOX','DRAFT','STARRED','SENT') BEGIN
  UPDATE gmail_messages SET
    provider_unread=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=old.record_id AND l.label='UNREAD'),
    provider_inbox=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=old.record_id AND l.label='INBOX')
      AND NOT EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=old.record_id AND l.label='DRAFT'),
    provider_starred=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=old.record_id AND l.label='STARRED'),
    provider_sent=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=old.record_id AND l.label='SENT'),
    provider_draft=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=old.record_id AND l.label='DRAFT')
  WHERE record_id=old.record_id;
END;
CREATE TRIGGER gmail_message_labels_state_update AFTER UPDATE ON gmail_message_labels
  WHEN old.label IN ('UNREAD','INBOX','DRAFT','STARRED','SENT') OR new.label IN ('UNREAD','INBOX','DRAFT','STARRED','SENT') BEGIN
  UPDATE gmail_messages SET
    provider_unread=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='UNREAD'),
    provider_inbox=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='INBOX')
      AND NOT EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='DRAFT'),
    provider_starred=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='STARRED'),
    provider_sent=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='SENT'),
    provider_draft=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='DRAFT')
  WHERE record_id IN (old.record_id, new.record_id);
END;
-- Each account's starred, sent and draft mail in the outbox order (newest first, NULL times last as in 013/068).
CREATE INDEX gmail_messages_starred ON gmail_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC) WHERE provider_starred=1;
CREATE INDEX gmail_messages_sent ON gmail_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC) WHERE provider_sent=1;
CREATE INDEX gmail_messages_draft ON gmail_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC) WHERE provider_draft=1;
-- Apple Mail: flagged messages, and each mailbox's messages newest first (Sent and Drafts are mailboxes, Decision 7).
CREATE INDEX apple_mail_messages_flagged ON apple_mail_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC) WHERE flagged=1;
CREATE INDEX apple_mail_messages_mailbox_time ON apple_mail_messages(account_id,mailbox_key,coalesce(timestamp,-8640000000000001) DESC,record_id DESC);
-- Chat Sent: each account's outgoing messages newest first.
CREATE INDEX imessage_messages_outgoing ON imessage_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC) WHERE direction='outgoing';
CREATE INDEX whatsapp_messages_outgoing ON whatsapp_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC) WHERE direction='outgoing';
-- Slack's Sent leaves system messages out (inboxHeldWhere), so its index holds only the rows Sent can show and covers its count.
CREATE INDEX slack_messages_outgoing ON slack_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC) WHERE direction='outgoing' AND system=0;
-- The sidebar's filter counts (inboxFilterCounts, 8.4). Each Gmail account's Inbox members with their UNREAD copy: one
-- covering walk counts the members and the unread ones, never reading a message row (its labels sit after the body).
CREATE INDEX gmail_messages_inbox ON gmail_messages(account_id,provider_unread,record_id) WHERE provider_inbox=1;
-- Each Slack account's Inbox candidates (incoming, not system) with every column Slack's Inbox rule reads: one covering
-- walk counts its members, never reading a message row. Flags lead, so no conversation or thread read prefers it.
CREATE INDEX slack_messages_incoming ON slack_messages(account_id,conversation_kind,mentions_self,sender_user_id,conversation_id,thread_ts,ts,record_id) WHERE direction='incoming' AND system=0;
-- Each account's records pending deletion (accountHeldWhere): a read that visits every row of an account (a count, a
-- grouping) reads these few once, instead of one source_records lookup per row or a walk of the account's records.
CREATE INDEX source_records_deleted ON source_records(account_id,id) WHERE state='deleted';

-- Brief stars on mail (Decision 6): a native thread, or a message without one (dec-mail-star-record-key). Local only.
CREATE TABLE inbox_mail_stars (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 source TEXT NOT NULL CHECK(source IN ('gmail','apple-mail')),
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('native','record')),
 identity_id TEXT NOT NULL CHECK(length(identity_id) BETWEEN 1 AND 65536),
 created_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,identity_kind,identity_id)
) WITHOUT ROWID;
-- WhatsApp starred messages as wacli's `starred` table reports them (Decision 10); joined to held messages on read.
CREATE TABLE whatsapp_starred_messages (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 chat_jid TEXT NOT NULL, msg_id TEXT NOT NULL, starred_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,chat_jid,msg_id)
) WITHOUT ROWID;
-- No row: the account's stars are unknown (never acquired), never "none".
CREATE TABLE whatsapp_starred_state (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 acquired_at INTEGER NOT NULL
) WITHOUT ROWID;
-- The one Inbox source choice and whether the sidebar filters are shown (Decision 2).
CREATE TABLE inbox_navigation_state (
 id INTEGER PRIMARY KEY CHECK(id=1),
 choice_json TEXT NOT NULL,
 filters_shown INTEGER NOT NULL CHECK(filters_shown IN (0,1)),
 updated_at INTEGER NOT NULL
);
INSERT INTO inbox_navigation_state(id,choice_json,filters_shown,updated_at) VALUES(1,'{"kind":"all"}',1,unixepoch()*1000);

-- Star generations (Decision 5): every star input bumps its account's Inbox revision in 067's exact form
-- (067_inbox_attention.sql:79-82), so Starred cursors follow a committed star change. 067's contact-favorite
-- triggers keep the policy revision; conversation favorites bump the account instead.
CREATE TRIGGER star_generation_chat_favorites_insert AFTER INSERT ON chat_favorites WHEN new.kind='conversation' BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_chat_favorites_update AFTER UPDATE ON chat_favorites WHEN old.kind='conversation' OR new.kind='conversation' BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE new.account_id IS NOT old.account_id AND EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_chat_favorites_delete AFTER DELETE ON chat_favorites WHEN old.kind='conversation' BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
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
CREATE TRIGGER star_generation_whatsapp_starred_messages_insert AFTER INSERT ON whatsapp_starred_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_whatsapp_starred_messages_update AFTER UPDATE ON whatsapp_starred_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_whatsapp_starred_messages_delete AFTER DELETE ON whatsapp_starred_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_whatsapp_starred_state_insert AFTER INSERT ON whatsapp_starred_state BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_whatsapp_starred_state_update AFTER UPDATE ON whatsapp_starred_state BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_whatsapp_starred_state_delete AFTER DELETE ON whatsapp_starred_state BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
INSERT INTO schema_migrations(version,applied_at) VALUES(70,unixepoch()*1000);
