-- prioritized-attention-by-turn (D6). Local Done marks: one row per account-scoped native conversation, keyed as
-- attention_conversation_overrides (072) is. done_through is the order value (m.timestamp, ms) of the newest message
-- that the row showed when the user selected Done; held messages of that conversation at or before it do not wait.
-- Additive: one new table and its triggers, foreign keys on, no precheck. A mark stays when its account is
-- disconnected or removed, as a conversation override does; it has no effect while that account is not visible.
CREATE TABLE inbox_conversation_done (
 source TEXT NOT NULL CHECK(source IN ('gmail','apple-mail','outlook-mail','slack','imessage','whatsapp')),
 account_key TEXT NOT NULL CHECK(length(account_key)>0),
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('native','record')),
 native_conversation_id TEXT NOT NULL CHECK(length(native_conversation_id)>0),
 done_through INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(source,account_key,identity_kind,native_conversation_id)
) WITHOUT ROWID;
-- A mark moves its account's attention generation, as 072's override triggers do.
CREATE TRIGGER inbox_conversation_done_insert AFTER INSERT ON inbox_conversation_done BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision)
 SELECT id,1 FROM source_accounts WHERE source=new.source AND account_key=new.account_key
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER inbox_conversation_done_update AFTER UPDATE ON inbox_conversation_done BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision)
 SELECT id,1 FROM source_accounts WHERE source=new.source AND account_key=new.account_key
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER inbox_conversation_done_delete AFTER DELETE ON inbox_conversation_done BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision)
 SELECT id,1 FROM source_accounts WHERE source=old.source AND account_key=old.account_key
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;

INSERT INTO schema_migrations(version,applied_at) VALUES(92,unixepoch()*1000);
