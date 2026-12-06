-- Additive foundation only. No legacy row translation, cursor reset or activation.
CREATE TABLE source_model_state (singleton INTEGER PRIMARY KEY CHECK(singleton=1), format_version INTEGER NOT NULL);
INSERT INTO source_model_state VALUES (1,1);
CREATE TABLE source_accounts (
 id TEXT PRIMARY KEY, source TEXT NOT NULL CHECK(source IN ('gmail','apple-mail','imessage','apple-notes','apple-calendar','apple-contacts')),
 account_key TEXT NOT NULL, label TEXT, UNIQUE(source,account_key)
);
CREATE TABLE source_connections (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)), generation INTEGER NOT NULL DEFAULT 0,
 connection_operation_id TEXT NOT NULL, phase TEXT NOT NULL DEFAULT 'idle' CHECK(phase IN ('idle','disconnecting','deleting','error')),
 ingestion_operation_id TEXT, stream_id TEXT, ingestion_generation INTEGER,
 ingestion_status TEXT CHECK(ingestion_status IN ('active','completed','abandoned')), last_sequence INTEGER NOT NULL DEFAULT -1
);
CREATE TABLE source_records (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 native_key TEXT NOT NULL, kind TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision>0),
 input_hash TEXT NOT NULL, normalization_version INTEGER NOT NULL, payload_hash TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('live','deleted')), UNIQUE(account_id,native_key)
);
CREATE TABLE source_checkpoints (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE, stream_id TEXT NOT NULL,
 checkpoint_json TEXT NOT NULL, PRIMARY KEY(account_id,stream_id)
);
CREATE TABLE source_batch_receipts (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE, operation_id TEXT NOT NULL,
 batch_id TEXT NOT NULL, digest TEXT NOT NULL, sequence INTEGER NOT NULL, result_json TEXT NOT NULL,
 PRIMARY KEY(account_id,operation_id,batch_id), UNIQUE(account_id,operation_id,sequence)
);
CREATE TABLE source_snapshot_runs (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 operation_id TEXT NOT NULL, generation INTEGER NOT NULL, scope_json TEXT NOT NULL,
 policy TEXT NOT NULL CHECK(policy IN ('per-page','on-complete')),
 status TEXT NOT NULL CHECK(status IN ('active','completed','abandoned')), page_digests_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX source_snapshot_account ON source_snapshot_runs(account_id,operation_id);
CREATE TABLE source_snapshot_seen (
 snapshot_id TEXT NOT NULL REFERENCES source_snapshot_runs(id) ON DELETE CASCADE,
 native_key TEXT NOT NULL, PRIMARY KEY(snapshot_id,native_key)
);
CREATE TABLE source_projection_targets (
 id TEXT PRIMARY KEY, index_generation INTEGER NOT NULL DEFAULT 1, recipe TEXT NOT NULL,
 phase TEXT NOT NULL DEFAULT 'ready' CHECK(phase IN ('enumerating','draining','ready')),
 after_id TEXT NOT NULL DEFAULT '', cleanup_after_id TEXT NOT NULL DEFAULT '', next_eligible_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE source_projection_work (
 id TEXT PRIMARY KEY, record_id TEXT NOT NULL REFERENCES source_records(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL, action TEXT NOT NULL CHECK(action IN ('upsert','delete')),
 connection_generation INTEGER NOT NULL, target_id TEXT NOT NULL REFERENCES source_projection_targets(id) ON DELETE CASCADE,
 index_generation INTEGER NOT NULL, recipe TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','error')),
 attempts INTEGER NOT NULL DEFAULT 0, next_eligible_at INTEGER NOT NULL DEFAULT 0, error_code TEXT,
 UNIQUE(record_id,revision,action,connection_generation,target_id,index_generation,recipe)
);
CREATE INDEX source_projection_ready ON source_projection_work(target_id,state,next_eligible_at,id);
CREATE INDEX source_projection_record ON source_projection_work(record_id);
INSERT INTO schema_migrations(version,applied_at) VALUES(12,unixepoch()*1000);

CREATE INDEX source_projection_cleanup ON source_projection_work(target_id,id);
