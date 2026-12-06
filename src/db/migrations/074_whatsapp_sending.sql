-- Private preparation and accepted work. Accepted rows are account-owned, never draft-owned.
CREATE TABLE whatsapp_draft_preparations (
  draft_id TEXT PRIMARY KEY REFERENCES chat_drafts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  preparation_json TEXT NOT NULL
);
CREATE TABLE whatsapp_recipient_proofs (
  draft_id TEXT NOT NULL REFERENCES chat_drafts(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  proof_json TEXT NOT NULL,
  PRIMARY KEY(draft_id,ordinal)
);
CREATE TABLE whatsapp_send_batches (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  draft_id TEXT NOT NULL,
  draft_revision INTEGER NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('send','create-group')),
  account_jid TEXT NOT NULL,
  account_generation INTEGER NOT NULL,
  store_binding TEXT NOT NULL,
  target_jid TEXT,
  snapshot_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(draft_id,draft_revision,action)
);
CREATE INDEX whatsapp_send_batches_account ON whatsapp_send_batches(account_id,created_at DESC,id DESC);
CREATE TABLE whatsapp_send_operations (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES whatsapp_send_batches(id) ON DELETE CASCADE,
  part_index INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('text','file','create-group')),
  request_digest TEXT NOT NULL,
  part_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('prepared','waiting','uploading','sending','sent','failed-before-dispatch','uncertain','cancelled')),
  native_message_id TEXT,
  error_code TEXT,
  synchronization_pending INTEGER NOT NULL DEFAULT 0 CHECK(synchronization_pending IN (0,1)),
  result_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(batch_id,part_index)
);
CREATE TABLE whatsapp_send_authorizations (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL REFERENCES whatsapp_send_operations(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('prepared','claimed','settled')),
  created_at INTEGER NOT NULL,
  claimed_at INTEGER,
  outcome_json TEXT,
  UNIQUE(operation_id,ordinal)
);
CREATE TABLE whatsapp_send_file_leases (
  operation_id TEXT NOT NULL REFERENCES whatsapp_send_operations(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  filename TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  digest TEXT NOT NULL,
  expected_device INTEGER NOT NULL,
  expected_inode INTEGER NOT NULL,
  PRIMARY KEY(operation_id,file_id)
);
CREATE INDEX whatsapp_send_file_leases_path ON whatsapp_send_file_leases(relative_path);
CREATE TABLE whatsapp_send_upload_facts (
  operation_id TEXT NOT NULL REFERENCES whatsapp_send_operations(id) ON DELETE CASCADE,
  fact_id TEXT NOT NULL,
  fact_json TEXT NOT NULL,
  PRIMARY KEY(operation_id,fact_id)
);
CREATE TABLE whatsapp_send_receipts (
  operation_id TEXT PRIMARY KEY REFERENCES whatsapp_send_operations(id) ON DELETE CASCADE,
  receipt_json TEXT NOT NULL,
  native_envelope_json TEXT,
  received_at INTEGER NOT NULL
);
INSERT INTO schema_migrations(version,applied_at) VALUES(74,unixepoch()*1000);
