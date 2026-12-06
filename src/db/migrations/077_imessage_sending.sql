-- Private Messages preparation and durable send journal, outside source evidence.
CREATE TABLE imessage_draft_preparations (
  draft_id TEXT PRIMARY KEY REFERENCES chat_drafts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  preparation_json TEXT NOT NULL
);
CREATE TABLE imessage_send_batches (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  draft_id TEXT NOT NULL,
  draft_revision INTEGER NOT NULL,
  account_generation INTEGER NOT NULL,
  store_identity TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  snapshot_digest TEXT NOT NULL,
  body_digest TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(account_id,draft_id,draft_revision)
);
CREATE INDEX imessage_send_batches_account ON imessage_send_batches(account_id,created_at DESC,id DESC);
CREATE TABLE imessage_send_parts (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES imessage_send_batches(id) ON DELETE CASCADE,
  part_index INTEGER NOT NULL,
  predecessor_id TEXT REFERENCES imessage_send_parts(id),
  kind TEXT NOT NULL CHECK(kind IN ('text','file')),
  part_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('prepared','dispatching','accepted','observed','failed-before-dispatch','uncertain','cancelled')),
  native_guid TEXT,
  native_row_id INTEGER,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX imessage_send_part_origin ON imessage_send_parts(batch_id,part_index) WHERE predecessor_id IS NULL;
CREATE UNIQUE INDEX imessage_send_part_successor ON imessage_send_parts(predecessor_id) WHERE predecessor_id IS NOT NULL;
CREATE INDEX imessage_send_parts_batch ON imessage_send_parts(batch_id,part_index,created_at);
CREATE TABLE imessage_send_authorizations (
  id TEXT PRIMARY KEY,
  part_id TEXT NOT NULL REFERENCES imessage_send_parts(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('prepared','claimed','settled','expired')),
  created_at INTEGER NOT NULL,
  claimed_at INTEGER,
  UNIQUE(part_id,ordinal)
);
CREATE UNIQUE INDEX imessage_send_auth_active ON imessage_send_authorizations(part_id) WHERE state IN ('prepared','claimed');
CREATE TABLE imessage_send_requests (
  batch_id TEXT NOT NULL REFERENCES imessage_send_batches(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('send-remaining','retry','repeat-uncertain','cancel')),
  part_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(batch_id,request_id)
);
CREATE TABLE imessage_send_file_leases (
  part_id TEXT NOT NULL REFERENCES imessage_send_parts(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  filename TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  digest TEXT NOT NULL,
  expected_device INTEGER NOT NULL,
  expected_inode INTEGER NOT NULL,
  PRIMARY KEY(part_id,file_id)
);
CREATE INDEX imessage_send_file_leases_path ON imessage_send_file_leases(relative_path);
INSERT INTO schema_migrations(version,applied_at) VALUES(77,unixepoch()*1000);
