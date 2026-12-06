-- Keep selected recipient evidence with accepted work when its draft changes or is discarded.
ALTER TABLE whatsapp_send_batches
  ADD COLUMN recipient_proofs_json TEXT NOT NULL DEFAULT '[]';
-- Old accepted rows cannot prove whether an empty proof set was an existing
-- conversation or a newly selected number. Only new acceptances set the kind.
ALTER TABLE whatsapp_send_batches
  ADD COLUMN recipient_target_kind TEXT NOT NULL DEFAULT 'legacy'
  CHECK(recipient_target_kind IN ('legacy','existing-conversation','new-recipient','group'));
CREATE TABLE whatsapp_send_wire_requests (
  operation_id TEXT PRIMARY KEY REFERENCES whatsapp_send_operations(id) ON DELETE CASCADE,
  authorization_id TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  request_json TEXT NOT NULL,
  recorded_at INTEGER NOT NULL
);
CREATE TABLE whatsapp_created_group_catalog (
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  group_jid TEXT NOT NULL,
  name TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(account_id,group_jid)
);
-- A retry is a separate immutable one-part batch. Its synthetic draft_id is a
-- private uniqueness key; these columns retain the actual user origin.
CREATE TABLE whatsapp_send_successors (
  successor_operation_id TEXT PRIMARY KEY REFERENCES whatsapp_send_operations(id) ON DELETE CASCADE,
  successor_batch_id TEXT NOT NULL UNIQUE REFERENCES whatsapp_send_batches(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  root_operation_id TEXT NOT NULL REFERENCES whatsapp_send_operations(id) ON DELETE CASCADE,
  parent_operation_id TEXT NOT NULL UNIQUE REFERENCES whatsapp_send_operations(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  attempt_ordinal INTEGER NOT NULL CHECK(attempt_ordinal > 0),
  origin_draft_id TEXT NOT NULL,
  origin_draft_revision INTEGER NOT NULL,
  duplicate_risk_approved INTEGER NOT NULL CHECK(duplicate_risk_approved IN (0,1)),
  created_at INTEGER NOT NULL,
  UNIQUE(account_id,root_operation_id,request_id),
  UNIQUE(account_id,root_operation_id,attempt_ordinal)
);
CREATE INDEX whatsapp_send_successors_head ON whatsapp_send_successors(account_id,root_operation_id,attempt_ordinal DESC);
CREATE TABLE whatsapp_send_resumptions (
  operation_id TEXT NOT NULL REFERENCES whatsapp_send_operations(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  authorization_id TEXT NOT NULL UNIQUE REFERENCES whatsapp_send_authorizations(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(operation_id,request_id)
);
CREATE TABLE whatsapp_send_cancellations (
  batch_id TEXT NOT NULL REFERENCES whatsapp_send_batches(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(batch_id,request_id)
);
CREATE TABLE whatsapp_send_group_resolutions (
  operation_id TEXT PRIMARY KEY REFERENCES whatsapp_send_operations(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  selected_group_jid TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
INSERT INTO schema_migrations(version,applied_at) VALUES(75,unixepoch()*1000);
