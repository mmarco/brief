-- unify-inbox-stars D3: a Brief-local "not starred" choice on a conversation that the source starred. Only Slack has a
-- conversation-level source star; a later source adds itself with a new migration. The row hides the source star from
-- Starred, its counts, the row and reader controls, Chat Favorites and the attention star fact until the user stars the
-- conversation again in Brief. A source check never removes it. Owner: src/db/chat/chatLocalState.ts.
-- A new table only: no row moves, no precheck, foreign keys on.
CREATE TABLE conversation_star_opt_outs (
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('slack')),
  conversation_id TEXT NOT NULL,
  chosen_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, source, conversation_id)
) WITHOUT ROWID;

-- Star generations, as 083: an opt-out moves its account's Inbox revision, so Starred cursors and Prioritized follow a
-- committed change. The guard skips an account whose row is gone (an account delete cascades here).
CREATE TRIGGER star_generation_conversation_star_opt_outs_insert AFTER INSERT ON conversation_star_opt_outs BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_conversation_star_opt_outs_update AFTER UPDATE ON conversation_star_opt_outs BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_conversation_star_opt_outs_delete AFTER DELETE ON conversation_star_opt_outs BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;

INSERT INTO schema_migrations(version,applied_at) VALUES(97,unixepoch()*1000);
