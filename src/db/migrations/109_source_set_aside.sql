-- make-source-imports-resilient D5: the items and containers that a run set aside, and the 2 columns that let a row
-- status follow committed state. Additive: a new table and 2 nullable columns. The table holds provider ids only.
CREATE TABLE source_set_aside_items (
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  item_key TEXT NOT NULL,
  container_key TEXT,
  reason_code TEXT NOT NULL,
  first_failed_at INTEGER NOT NULL,
  last_tried_at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 1,
  next_try_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, kind, item_key)
) STRICT;
CREATE INDEX source_set_aside_due ON source_set_aside_items(account_id, next_try_at);
ALTER TABLE source_sync_schedule ADD COLUMN failed_at INTEGER;
ALTER TABLE source_connections ADD COLUMN last_committed_at INTEGER;

INSERT INTO schema_migrations(version,applied_at) VALUES(109,unixepoch()*1000);
