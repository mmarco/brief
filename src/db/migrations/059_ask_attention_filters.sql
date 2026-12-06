-- add-ask-attention-filters: what Ask's record tools need to answer "what
-- is unread", "what mentions me" and "what does this Slack thread say" from
-- indexes.
--
-- Slack messages that mention the user directly (src/db/recordMentions.ts):
-- a partial index holding only those rows, so a mentions scope reads them
-- instead of walking every Slack message.
CREATE INDEX slack_messages_mentions ON slack_messages(account_id, timestamp DESC, record_id) WHERE mentions_self = 1;
-- Each account's unread mail, read newest first and never another account's
-- (src/db/recordReadState.ts, the unread walks; Inbox's unread counts, D4).
-- Gmail's labels live in gmail_message_labels, which has no account and no
-- time, so the message row carries what Inbox reads from them: the UNREAD
-- label (provider_unread) and Inbox membership, INBOX without DRAFT
-- (provider_inbox). Both are filled here from the stored labels and kept by
-- triggers on every write of those three labels (the repository rewrites a
-- message's labels on each revision). Partial indexes hold only unread rows,
-- in the listing's order (Gmail's also carries provider_inbox, so a walk
-- tests membership from the index). They replace 056's two unread indexes,
-- which had no time order (Apple Mail) or no account (Gmail: every account's
-- count read every account's UNREAD labels).
ALTER TABLE gmail_messages ADD COLUMN provider_unread INTEGER NOT NULL DEFAULT 0;
ALTER TABLE gmail_messages ADD COLUMN provider_inbox INTEGER NOT NULL DEFAULT 0;
UPDATE gmail_messages SET
  provider_unread=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='UNREAD'),
  provider_inbox=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='INBOX')
    AND NOT EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='DRAFT');
CREATE TRIGGER gmail_message_labels_state_insert AFTER INSERT ON gmail_message_labels WHEN new.label IN ('UNREAD','INBOX','DRAFT') BEGIN
  UPDATE gmail_messages SET
    provider_unread=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=new.record_id AND l.label='UNREAD'),
    provider_inbox=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=new.record_id AND l.label='INBOX')
      AND NOT EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=new.record_id AND l.label='DRAFT')
  WHERE record_id=new.record_id;
END;
CREATE TRIGGER gmail_message_labels_state_delete AFTER DELETE ON gmail_message_labels WHEN old.label IN ('UNREAD','INBOX','DRAFT') BEGIN
  UPDATE gmail_messages SET
    provider_unread=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=old.record_id AND l.label='UNREAD'),
    provider_inbox=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=old.record_id AND l.label='INBOX')
      AND NOT EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=old.record_id AND l.label='DRAFT')
  WHERE record_id=old.record_id;
END;
CREATE TRIGGER gmail_message_labels_state_update AFTER UPDATE ON gmail_message_labels
  WHEN old.label IN ('UNREAD','INBOX','DRAFT') OR new.label IN ('UNREAD','INBOX','DRAFT') BEGIN
  UPDATE gmail_messages SET
    provider_unread=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='UNREAD'),
    provider_inbox=EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='INBOX')
      AND NOT EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id=gmail_messages.record_id AND l.label='DRAFT')
  WHERE record_id IN (old.record_id, new.record_id);
END;
DROP INDEX gmail_message_labels_unread;
DROP INDEX apple_mail_messages_unread;
CREATE INDEX gmail_messages_unread ON gmail_messages(account_id, timestamp DESC, record_id, provider_inbox) WHERE provider_unread = 1;
CREATE INDEX apple_mail_messages_unread ON apple_mail_messages(account_id, timestamp DESC, record_id) WHERE read = 0;
-- Each rag document's Slack reply chain (src/db/threads.ts, replyThreadOf):
-- an opaque key, NULL outside a chain, scoped on its own partial index in the
-- listing's order (newest first, then the record id).
ALTER TABLE rag_documents ADD COLUMN reply_thread_key TEXT;
CREATE INDEX rag_documents_reply_thread ON rag_documents(reply_thread_key, timestamp DESC, record_id) WHERE reply_thread_key IS NOT NULL;
-- Existing Slack documents gain their key by re-enumerating the rag target for
-- Slack accounts ONLY, as 058 did, without deleting anything: each Slack record
-- replays through the projector, whose unchanged-text path only updates
-- columns, so nothing is re-chunked or re-embedded. Every other source's rag
-- state is untouched. Derived only: no precheck, foreign keys on. Until the
-- replay ends Brief reports indexing.
UPDATE rag_account_state SET after_id='', enumerated=0
  WHERE account_id IN (SELECT id FROM source_accounts WHERE source='slack');
UPDATE source_projection_targets SET phase='enumerating', next_eligible_at=0
  WHERE id='rag' AND EXISTS (SELECT 1 FROM source_accounts WHERE source='slack');
INSERT INTO schema_migrations(version, applied_at) VALUES (59, unixepoch() * 1000);
