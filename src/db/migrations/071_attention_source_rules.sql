-- improve-attention-rules: additive local choices and source-owned evidence.
-- Source facts cascade with their account. Explicit choices use the stable
-- source/account key so Disconnect cannot silently turn them into source facts.
ALTER TABLE contact_profiles ADD COLUMN known_by_user INTEGER NOT NULL DEFAULT 0 CHECK(known_by_user IN (0,1));
UPDATE contact_profiles SET known_by_user=1 WHERE origin='created' OR name IS NOT NULL;
ALTER TABLE contact_priority_defaults ADD COLUMN unknown_attention TEXT NOT NULL DEFAULT 'never'
 CHECK(unknown_attention IN ('always','priorities','never'));

-- A recipe change starts incomplete. The bounded projection/repair owner will
-- populate identity facts and mark it complete after its coherent pass.
CREATE TABLE contact_recognition_state (
 id INTEGER PRIMARY KEY CHECK(id=1), recipe TEXT NOT NULL,
 complete INTEGER NOT NULL CHECK(complete IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL
);
INSERT INTO contact_recognition_state(id,recipe,complete,updated_at)
 VALUES(1,'qualified-profile-v1',0,unixepoch()*1000);
UPDATE contact_cluster_state SET dirty=1 WHERE id=1;
CREATE TABLE contact_recognition_facts (
 source TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 native_card_key TEXT NOT NULL CHECK(length(native_card_key)>0),
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('email','phone','handle','card')),
 identity_value TEXT NOT NULL CHECK(length(identity_value)>0),
 name_known INTEGER NOT NULL CHECK(name_known IN (0,1)),
 revision INTEGER NOT NULL CHECK(revision>0),
 PRIMARY KEY(source,account_id,native_card_key,identity_kind,identity_value)
) WITHOUT ROWID;
CREATE INDEX contact_recognition_facts_identity ON contact_recognition_facts(identity_kind,identity_value,account_id);

-- Suggestions are disposable projections. Durable dismissals and receipts
-- contain only local fields/identifiers, never message text or source bodies.
CREATE TABLE contact_name_suggestions (
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('email','phone','handle','card')),
 identity_value TEXT NOT NULL, name_key TEXT NOT NULL, name TEXT NOT NULL,
 revision TEXT NOT NULL, observed_at INTEGER NOT NULL,
 PRIMARY KEY(identity_kind,identity_value,name_key)
) WITHOUT ROWID;
CREATE INDEX contact_name_suggestions_name ON contact_name_suggestions(name_key,identity_kind,identity_value);
CREATE TABLE contact_name_suggestion_evidence (
 identity_kind TEXT NOT NULL, identity_value TEXT NOT NULL, name_key TEXT NOT NULL,
 source TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 record_id TEXT NOT NULL REFERENCES source_records(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL, observed_at INTEGER NOT NULL,
 PRIMARY KEY(identity_kind,identity_value,name_key,source,account_id,record_id),
 FOREIGN KEY(identity_kind,identity_value,name_key)
  REFERENCES contact_name_suggestions(identity_kind,identity_value,name_key) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX contact_name_suggestion_evidence_record ON contact_name_suggestion_evidence(record_id);
CREATE TABLE contact_name_dismissals (
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('email','phone','handle','card')),
 identity_value TEXT NOT NULL, name_key TEXT NOT NULL, dismissed_at INTEGER NOT NULL,
 PRIMARY KEY(identity_kind,identity_value,name_key)
) WITHOUT ROWID;
CREATE TABLE contact_name_review_receipts (
 id TEXT PRIMARY KEY, contact_id TEXT NOT NULL,
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('email','phone','handle','card')),
 identity_value TEXT NOT NULL, local_id TEXT NOT NULL,
 prior_name TEXT, prior_attention TEXT CHECK(prior_attention IS NULL OR prior_attention IN ('always','priorities','never')),
 prior_known_by_user INTEGER NOT NULL CHECK(prior_known_by_user IN (0,1)),
 saved_revision TEXT NOT NULL, holder_fingerprint TEXT NOT NULL,
 created_at INTEGER NOT NULL, undone_at INTEGER
);
CREATE INDEX contact_name_review_receipts_contact ON contact_name_review_receipts(contact_id,created_at DESC,id);

-- Imported Groups are source-owned. A starred system group is retained as
-- source favorite evidence and omitted from the visible Groups listing.
CREATE TABLE contact_imported_group_state (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 generation TEXT NOT NULL, complete INTEGER NOT NULL CHECK(complete IN (0,1)),
 acquired_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE contact_imported_groups (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 native_group_id TEXT NOT NULL CHECK(length(native_group_id)>0),
 source TEXT NOT NULL CHECK(source IN ('apple-contacts','google-contacts')),
 account_key TEXT NOT NULL CHECK(length(account_key)>0),
 name TEXT NOT NULL CHECK(length(trim(name))>0),
 member_total INTEGER CHECK(member_total IS NULL OR member_total>=0),
 complete INTEGER NOT NULL CHECK(complete IN (0,1)),
 generation TEXT NOT NULL,
 is_favorite INTEGER NOT NULL DEFAULT 0 CHECK(is_favorite IN (0,1)),
 PRIMARY KEY(account_id,native_group_id)
) WITHOUT ROWID;
CREATE INDEX contact_imported_groups_origin ON contact_imported_groups(source,account_key,native_group_id);
CREATE TABLE contact_imported_group_members (
 account_id TEXT NOT NULL, native_group_id TEXT NOT NULL,
 native_contact_key TEXT NOT NULL CHECK(length(native_contact_key)>0),
 PRIMARY KEY(account_id,native_group_id,native_contact_key),
 FOREIGN KEY(account_id,native_group_id)
  REFERENCES contact_imported_groups(account_id,native_group_id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX contact_imported_group_members_card ON contact_imported_group_members(account_id,native_contact_key,native_group_id);
CREATE TABLE contact_imported_group_settings (
 source TEXT NOT NULL CHECK(source IN ('apple-contacts','google-contacts')),
 account_key TEXT NOT NULL CHECK(length(account_key)>0),
 native_group_id TEXT NOT NULL CHECK(length(native_group_id)>0),
 attention TEXT NOT NULL CHECK(attention IN ('always','priorities','never')),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(source,account_key,native_group_id)
) WITHOUT ROWID;

-- A state row means a complete Gmail muted-thread walk was published.
-- No state row means unknown, not an empty mute set.
CREATE TABLE gmail_mute_state (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 generation TEXT NOT NULL, acquired_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE gmail_muted_threads (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 native_thread_id TEXT NOT NULL CHECK(length(native_thread_id)>0),
 observed_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,native_thread_id)
) WITHOUT ROWID;

-- Mail can use a record key when it has no native thread. These are local
-- choices, keyed to the stable verified account key across Disconnect.
CREATE TABLE attention_conversation_overrides (
 source TEXT NOT NULL CHECK(source IN ('gmail','apple-mail','slack','imessage','whatsapp')),
 account_key TEXT NOT NULL CHECK(length(account_key)>0),
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('native','record')),
 native_conversation_id TEXT NOT NULL CHECK(length(native_conversation_id)>0),
 attention TEXT NOT NULL CHECK(attention IN ('always','priorities','never')),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(source,account_key,identity_kind,native_conversation_id)
) WITHOUT ROWID;

-- Existing priority/account generations bind readers to coherent snapshots.
CREATE TRIGGER attention_recognition_state_update AFTER UPDATE ON contact_recognition_state BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_recognition_fact_insert AFTER INSERT ON contact_recognition_facts BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_recognition_fact_update AFTER UPDATE ON contact_recognition_facts BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_recognition_fact_delete AFTER DELETE ON contact_recognition_facts BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_imported_state_insert AFTER INSERT ON contact_imported_group_state BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_imported_state_update AFTER UPDATE ON contact_imported_group_state BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_imported_state_delete AFTER DELETE ON contact_imported_group_state BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_imported_group_insert AFTER INSERT ON contact_imported_groups BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_imported_group_update AFTER UPDATE ON contact_imported_groups BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_imported_group_delete AFTER DELETE ON contact_imported_groups BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_imported_member_insert AFTER INSERT ON contact_imported_group_members BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_imported_member_update AFTER UPDATE ON contact_imported_group_members BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_imported_member_delete AFTER DELETE ON contact_imported_group_members BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_imported_setting_insert AFTER INSERT ON contact_imported_group_settings BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_imported_setting_update AFTER UPDATE ON contact_imported_group_settings BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_imported_setting_delete AFTER DELETE ON contact_imported_group_settings BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER attention_gmail_mute_state_insert AFTER INSERT ON gmail_mute_state BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) VALUES(new.account_id,1)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_gmail_mute_state_update AFTER UPDATE ON gmail_mute_state BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) VALUES(new.account_id,1)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_gmail_mute_state_delete AFTER DELETE ON gmail_mute_state BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1
  WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_gmail_mute_insert AFTER INSERT ON gmail_muted_threads BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) VALUES(new.account_id,1)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_gmail_mute_delete AFTER DELETE ON gmail_muted_threads BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1
  WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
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

INSERT INTO schema_migrations(version,applied_at) VALUES(71,unixepoch()*1000);
