-- Local release must survive restart for keep as well as delete. Account ids
-- are a fixed snapshot, including [] for credential-only disconnection.
CREATE TABLE source_retention_operations (
  operation_id TEXT NOT NULL,
  source TEXT NOT NULL REFERENCES source_kinds(source),
  mode TEXT NOT NULL CHECK(mode IN ('keep','delete')),
  account_ids TEXT NOT NULL CHECK(json_valid(account_ids)),
  all_accounts INTEGER NOT NULL CHECK(all_accounts IN (0,1)),
  stage TEXT NOT NULL CHECK(stage IN ('release','delete','complete')),
  error_code TEXT,
  PRIMARY KEY(operation_id,source)
);
INSERT INTO schema_migrations(version, applied_at) VALUES (37, unixepoch() * 1000);
