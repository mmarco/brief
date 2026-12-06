-- complete-uat-ws03-chat-threads-stars D4: exact-message stars. One row per starred (or pending) held mail or chat
-- record, keyed by its stable source_records id (never hard-deleted, so no foreign key there, as 079), cascading with
-- its account. `sync` is the row's state: 'local' (Only in Brief, or a record retained Deleted at source), 'saving' (a
-- provider write may be in flight), 'synced' (the provider confirmed `sent_revision`) or 'not-synced' (a fixed
-- `failure` code). Without a row the source's own acquired star decides. Owner: src/db/stars/messageStars.ts.
-- A new table only: no row moves, no precheck, foreign keys on.
CREATE TABLE message_stars (
  record_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  starred INTEGER NOT NULL CHECK (starred IN (0,1)),
  revision INTEGER NOT NULL CHECK (revision > 0),
  sync TEXT NOT NULL CHECK (sync IN ('local','saving','synced','not-synced')),
  sent_revision INTEGER,
  failure TEXT CHECK (failure IS NULL OR failure IN ('consent','gone','network','refused','interrupted','removing')),
  confirmed_at INTEGER,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX message_stars_account ON message_stars(account_id, sync);

-- Star generations (070's Decision 5, its exact form): a message star moves its account's Inbox revision, so Starred
-- cursors follow a committed star change. An update moves it only when what the Inbox reads changes: the choice
-- (`starred`) or its state (`sync`, which decides Brief stars, the provider's own star and Not synced counts); dispatch
-- bookkeeping (`sent_revision`, `revision`, `failure`, timestamps) does not.
CREATE TRIGGER star_generation_message_stars_insert AFTER INSERT ON message_stars BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_message_stars_update AFTER UPDATE ON message_stars
WHEN old.starred<>new.starred OR old.sync<>new.sync BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_message_stars_delete AFTER DELETE ON message_stars BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;

INSERT INTO schema_migrations(version,applied_at) VALUES(83,unixepoch()*1000);
