-- Local attention preferences. Additive, foreign keys on, no precheck.
-- Existing group/default encodings retain their choices. No source rewrite.
ALTER TABLE contact_profiles ADD COLUMN attention_override TEXT
 CHECK(attention_override IS NULL OR attention_override IN ('always','priorities','never'));
ALTER TABLE contact_priority_defaults ADD COLUMN favorites_attention TEXT NOT NULL DEFAULT 'always'
 CHECK(favorites_attention IN ('always','priorities','never'));

CREATE TABLE inbox_attention_policy (
 id INTEGER PRIMARY KEY CHECK(id=1),
 revision INTEGER NOT NULL DEFAULT 0
);
INSERT INTO inbox_attention_policy(id) VALUES(1);
CREATE TABLE inbox_message_attention (
 type TEXT NOT NULL CHECK(type IN ('direct','mentions','replies','group','cc','broadcasts')),
 source TEXT NOT NULL CHECK(source IN ('all','gmail','apple-mail','slack','imessage','whatsapp')),
 level TEXT NOT NULL CHECK(level IN ('always','priorities','never')),
 PRIMARY KEY(type,source),
 CHECK(source='all' OR type IN ('direct','group') OR
  (type='mentions' AND source='slack') OR
  (type IN ('replies','broadcasts') AND source IN ('gmail','apple-mail','slack')) OR
  (type='cc' AND source IN ('gmail','apple-mail')))
) WITHOUT ROWID;
INSERT INTO inbox_message_attention(type,source,level) VALUES
 ('direct','all','always'),('mentions','all','always'),('replies','all','priorities'),
 ('group','all','priorities'),('cc','all','never'),('broadcasts','all','never');

CREATE TRIGGER inbox_attention_message_insert AFTER INSERT ON inbox_message_attention BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_message_update AFTER UPDATE ON inbox_message_attention BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_message_delete AFTER DELETE ON inbox_message_attention BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_defaults AFTER UPDATE ON contact_priority_defaults BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_profile_insert AFTER INSERT ON contact_profiles BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_profile_update AFTER UPDATE ON contact_profiles BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_profile_delete AFTER DELETE ON contact_profiles BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_group_insert AFTER INSERT ON contact_groups BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_group_update AFTER UPDATE ON contact_groups BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_group_delete AFTER DELETE ON contact_groups BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_member_insert AFTER INSERT ON contact_group_members BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_member_delete AFTER DELETE ON contact_group_members BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_favorite_insert AFTER INSERT ON chat_favorites WHEN new.kind='contact' BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_favorite_delete AFTER DELETE ON chat_favorites WHEN old.kind='contact' BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_favorite_update AFTER UPDATE ON chat_favorites WHEN old.kind='contact' OR new.kind='contact' BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;

-- Relevant held evidence generations bind Prioritized pages to committed inputs.
CREATE TABLE inbox_attention_accounts (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
INSERT INTO inbox_attention_accounts(account_id) SELECT id FROM source_accounts;
CREATE TRIGGER attention_generation_source_records_insert AFTER INSERT ON source_records BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_source_records_update AFTER UPDATE ON source_records BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_source_records_delete AFTER DELETE ON source_records BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_gmail_messages_insert AFTER INSERT ON gmail_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_gmail_messages_update AFTER UPDATE ON gmail_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_gmail_messages_delete AFTER DELETE ON gmail_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_apple_mail_messages_insert AFTER INSERT ON apple_mail_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_apple_mail_messages_update AFTER UPDATE ON apple_mail_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_apple_mail_messages_delete AFTER DELETE ON apple_mail_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_imessage_messages_insert AFTER INSERT ON imessage_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_imessage_messages_update AFTER UPDATE ON imessage_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_imessage_messages_delete AFTER DELETE ON imessage_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_whatsapp_messages_insert AFTER INSERT ON whatsapp_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_whatsapp_messages_update AFTER UPDATE ON whatsapp_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_whatsapp_messages_delete AFTER DELETE ON whatsapp_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_messages_insert AFTER INSERT ON slack_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_messages_update AFTER UPDATE ON slack_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_messages_delete AFTER DELETE ON slack_messages BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_chat_mentions_insert AFTER INSERT ON slack_chat_mentions BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_chat_mentions_update AFTER UPDATE ON slack_chat_mentions BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_chat_mentions_delete AFTER DELETE ON slack_chat_mentions BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_conversations_insert AFTER INSERT ON slack_conversations BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_conversations_update AFTER UPDATE ON slack_conversations BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_conversations_delete AFTER DELETE ON slack_conversations BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_vip_users_insert AFTER INSERT ON slack_vip_users BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_vip_users_update AFTER UPDATE ON slack_vip_users BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_vip_users_delete AFTER DELETE ON slack_vip_users BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_threads_insert AFTER INSERT ON slack_threads BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_threads_update AFTER UPDATE ON slack_threads BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_slack_threads_delete AFTER DELETE ON slack_threads BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_source_participant_identifiers_insert AFTER INSERT ON source_participant_identifiers BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=new.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_source_participant_identifiers_update AFTER UPDATE ON source_participant_identifiers BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=new.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_source_participant_identifiers_delete AFTER DELETE ON source_participant_identifiers BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=old.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_gmail_message_participants_insert AFTER INSERT ON gmail_message_participants BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=new.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_gmail_message_participants_update AFTER UPDATE ON gmail_message_participants BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=new.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_gmail_message_participants_delete AFTER DELETE ON gmail_message_participants BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=old.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_apple_mail_message_participants_insert AFTER INSERT ON apple_mail_message_participants BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=new.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_apple_mail_message_participants_update AFTER UPDATE ON apple_mail_message_participants BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=new.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_apple_mail_message_participants_delete AFTER DELETE ON apple_mail_message_participants BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=old.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_gmail_message_headers_insert AFTER INSERT ON gmail_message_headers BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=new.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_gmail_message_headers_update AFTER UPDATE ON gmail_message_headers BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=new.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_gmail_message_headers_delete AFTER DELETE ON gmail_message_headers BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=old.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_apple_mail_message_headers_insert AFTER INSERT ON apple_mail_message_headers BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=new.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_apple_mail_message_headers_update AFTER UPDATE ON apple_mail_message_headers BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=new.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_apple_mail_message_headers_delete AFTER DELETE ON apple_mail_message_headers BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=old.record_id
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_policy_contact_identity_holders_insert AFTER INSERT ON contact_identity_holders BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_policy_contact_identity_holders_update AFTER UPDATE ON contact_identity_holders BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_policy_contact_identity_holders_delete AFTER DELETE ON contact_identity_holders BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_policy_contact_identities_insert AFTER INSERT ON contact_identities BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_policy_contact_identities_update AFTER UPDATE ON contact_identities WHEN old.contact_id<>new.contact_id OR old.entity_kind<>new.entity_kind OR old.entity_reason<>new.entity_reason BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_policy_contact_identities_delete AFTER DELETE ON contact_identities BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_policy_contact_id_redirects_insert AFTER INSERT ON contact_id_redirects BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_policy_contact_id_redirects_update AFTER UPDATE ON contact_id_redirects BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_policy_contact_id_redirects_delete AFTER DELETE ON contact_id_redirects BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER attention_generation_imessage_chats_insert AFTER INSERT ON imessage_chats BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id) ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_imessage_chats_update AFTER UPDATE ON imessage_chats BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id) ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_imessage_chats_delete AFTER DELETE ON imessage_chats BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id) ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_whatsapp_chats_insert AFTER INSERT ON whatsapp_chats BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id) ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_whatsapp_chats_update AFTER UPDATE ON whatsapp_chats BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id) ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_whatsapp_chats_delete AFTER DELETE ON whatsapp_chats BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id) ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_record_read_state_insert AFTER INSERT ON record_read_state BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=new.record_id ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_record_read_state_update AFTER UPDATE ON record_read_state BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=new.record_id ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_record_read_state_delete AFTER DELETE ON record_read_state BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT account_id,1 FROM source_records WHERE id=old.record_id ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
INSERT INTO schema_migrations(version,applied_at) VALUES(67,unixepoch()*1000);
