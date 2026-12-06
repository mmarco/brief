-- integrate-hindsight-memory task 2.1 (D2, D3, D6, D7, D10): the durable
-- state of optional memory. Memory is DERIVED: nothing here is a source
-- record, and no table below cascades from source_records, because cleanup of
-- an external document must survive the removal of the record it came from.
--
-- Memory starts OFF on every profile: the one policy row is mode 'off', and
-- nothing is enumerated or extracted until Settings writes a policy.
--
--   source change ─▶ projection work (target 'memory') ─▶ memory_deliveries (intent)
--                                                             │ runner claims
--                                   memory_documents ◀─ submitted / reconciled
--                                   memory_upstream_operations (parent + children)

-- One row: the only authority on extraction (D2/D3). `generation` bumps on
-- every change, so work authorized under an older policy cannot dispatch.
-- `content_generation` bumps when what extraction produces changes (mode or
-- model), `scope_generation` when the selected accounts/dates widen. The
-- profile namespace keeps two profiles' documents apart in any one store.
CREATE TABLE memory_policy (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  profile_namespace TEXT NOT NULL CHECK(length(profile_namespace) = 32),
  generation INTEGER NOT NULL DEFAULT 0 CHECK(generation >= 0),
  content_generation INTEGER NOT NULL DEFAULT 1 CHECK(content_generation > 0),
  scope_generation INTEGER NOT NULL DEFAULT 0 CHECK(scope_generation >= 0),
  policy_json TEXT NOT NULL CHECK(json_valid(policy_json)),
  paused_reason TEXT CHECK(paused_reason IS NULL OR paused_reason IN ('user','budget-exhausted','missing-credentials','permission-revoked')),
  updated_at INTEGER NOT NULL
);
INSERT INTO memory_policy(id, profile_namespace, policy_json, updated_at)
  VALUES (1, lower(hex(randomblob(16))), '{"mode":"off","generation":0}', unixepoch() * 1000);

-- Bank generations (D3 repair). Exactly one is queryable ('active'); a rebuild
-- fills a 'building' one beside it and swaps only after validation; retired
-- generations are removed upstream, then marked 'removed'.
CREATE TABLE memory_banks (
  generation INTEGER PRIMARY KEY CHECK(generation > 0),
  state TEXT NOT NULL CHECK(state IN ('building','active','retired','removed')),
  created_at INTEGER NOT NULL,
  activated_at INTEGER,
  retired_at INTEGER,
  -- A user deletion removes a retired generation promptly (fence); a replaced one drains (D6).
  removal_urgent INTEGER NOT NULL DEFAULT 0 CHECK(removal_urgent IN (0, 1))
);
CREATE UNIQUE INDEX memory_banks_one_active ON memory_banks(state) WHERE state = 'active';
CREATE UNIQUE INDEX memory_banks_one_building ON memory_banks(state) WHERE state = 'building';
INSERT INTO memory_banks(generation, state, created_at, activated_at) VALUES (1, 'active', unixepoch() * 1000, unixepoch() * 1000);

-- One row per external document Brief ever submitted (written BEFORE the
-- submission, so an unacknowledged write is still known and can be cleaned).
-- Immutable key → document_id (src/main/memory/adapter.ts memoryDocumentId).
-- `published` is set only when the completion was current at publication; zero
-- facts is a complete document (facts = 0).
CREATE TABLE memory_documents (
  document_id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  source TEXT NOT NULL REFERENCES source_kinds(source),
  revision INTEGER NOT NULL CHECK(revision > 0),
  connection_generation INTEGER NOT NULL,
  content_generation INTEGER NOT NULL,
  recipe INTEGER NOT NULL,
  bank_generation INTEGER NOT NULL REFERENCES memory_banks(generation),
  content_hash TEXT NOT NULL,
  model TEXT NOT NULL,
  occurred_at INTEGER,
  state TEXT NOT NULL CHECK(state IN ('submitted','complete','failed')),
  facts INTEGER CHECK(facts IS NULL OR facts >= 0),
  published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK(published = 0 OR (state = 'complete' AND facts IS NOT NULL))
);
CREATE INDEX memory_documents_record ON memory_documents(record_id, revision);
CREATE INDEX memory_documents_account ON memory_documents(account_id);
CREATE INDEX memory_documents_bank ON memory_documents(bank_generation);

-- The delivery journal. A 'retain' intent carries no text: the runner reads
-- sanitized Content at dispatch. A 'cleanup' removes one document physically
-- and completes only when every upstream operation for it has drained or been
-- fenced and its absence is verified (D6). The client-supplied upstream
-- operation id makes a resubmission after a lost response the same operation.
CREATE TABLE memory_deliveries (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('retain','cleanup')),
  document_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  source TEXT NOT NULL REFERENCES source_kinds(source),
  revision INTEGER NOT NULL CHECK(revision > 0),
  connection_generation INTEGER NOT NULL,
  policy_generation INTEGER NOT NULL,
  content_generation INTEGER NOT NULL,
  recipe INTEGER NOT NULL,
  bank_generation INTEGER NOT NULL,
  occurred_at INTEGER,
  reason TEXT NOT NULL CHECK(reason IN ('extract','superseded','source-removed','out-of-scope','stale','retention','user-delete','retired-generation')),
  retention_operation_id TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','claimed','submitted','uncertain','oversized','failed')),
  upstream_operation_id TEXT UNIQUE,
  claim_token TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
  next_eligible_at INTEGER NOT NULL DEFAULT 0,
  fence_requested INTEGER NOT NULL DEFAULT 0 CHECK(fence_requested IN (0, 1)),
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(document_id, kind)
);
CREATE INDEX memory_deliveries_ready ON memory_deliveries(kind, state, next_eligible_at, id);
CREATE INDEX memory_deliveries_record ON memory_deliveries(record_id);
CREATE INDEX memory_deliveries_retention ON memory_deliveries(retention_operation_id) WHERE retention_operation_id IS NOT NULL;

-- Every upstream operation that can write a document: the parent Brief
-- submitted and each child it spawned (a cancelled parent does not stop its
-- child, task 1.3). 'fenced' means cancelled and then outlived by a forced
-- restart of the owned service.
CREATE TABLE memory_upstream_operations (
  operation_id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  bank_generation INTEGER NOT NULL,
  parent_operation_id TEXT,
  state TEXT NOT NULL CHECK(state IN ('pending','processing','completed','failed','cancelled','unknown','fenced')),
  updated_at INTEGER NOT NULL
);
CREATE INDEX memory_upstream_operations_document ON memory_upstream_operations(document_id);

-- Resumable enumeration of the selected scope (D7), per account. An account is
-- walked again when the scope generation or its connection generation moves.
CREATE TABLE memory_scope_progress (
  account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
  scope_generation INTEGER NOT NULL,
  connection_generation INTEGER NOT NULL,
  after_record_id TEXT NOT NULL DEFAULT '',
  enumerated INTEGER NOT NULL DEFAULT 0 CHECK(enumerated IN (0, 1))
);

-- Durable extraction usage (D2): reservations before dispatch, reported usage
-- after. An uncertain request keeps its reservation until reconciled or
-- conservatively charged; nothing here resets at restart.
CREATE TABLE memory_usage (
  id TEXT PRIMARY KEY,
  delivery_id TEXT,
  policy_generation INTEGER NOT NULL,
  window_started_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('reserved','uncertain','reported','charged','released')),
  retry INTEGER NOT NULL DEFAULT 0 CHECK(retry IN (0, 1)),
  reserved_requests INTEGER NOT NULL CHECK(reserved_requests >= 0),
  reserved_input_tokens INTEGER NOT NULL CHECK(reserved_input_tokens >= 0),
  reserved_output_tokens INTEGER NOT NULL CHECK(reserved_output_tokens >= 0),
  estimated_input_tokens INTEGER,
  reported_requests INTEGER,
  reported_input_tokens INTEGER,
  reported_output_tokens INTEGER,
  created_at INTEGER NOT NULL,
  settled_at INTEGER
);
CREATE INDEX memory_usage_window ON memory_usage(window_started_at, state);

-- D7: the memory target is registered with the projection pipeline whether
-- memory is on or not, so every source change reaches it and cleanup of
-- records that already have memories is never missed.
INSERT OR IGNORE INTO source_projection_targets(id, recipe) VALUES ('memory', 'memory-intents-v1');

INSERT INTO schema_migrations(version, applied_at) VALUES (38, unixepoch() * 1000);
