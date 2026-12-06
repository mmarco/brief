CREATE TABLE chat_draft_slack_compositions (
  draft_id TEXT PRIMARY KEY REFERENCES chat_drafts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK(version = 1),
  composition_json TEXT NOT NULL
);

CREATE TABLE slack_send_attempts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  team_id TEXT NOT NULL,
  self_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  draft_id TEXT NOT NULL,
  draft_revision INTEGER NOT NULL,
  predecessor_id TEXT,
  conversation_id TEXT NOT NULL,
  parent_id TEXT,
  body TEXT NOT NULL,
  composition_json TEXT,
  payload TEXT NOT NULL,
  payload_digest TEXT NOT NULL,
  client_message_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('prepared','waiting','dispatching','acknowledged','rejected','uncertain')),
  error TEXT,
  retry_after INTEGER,
  receipt_json TEXT,
  provider_message_json TEXT,
  published INTEGER NOT NULL DEFAULT 0 CHECK(published IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX slack_send_origin ON slack_send_attempts(draft_id,draft_revision) WHERE predecessor_id IS NULL;
CREATE UNIQUE INDEX slack_send_successor ON slack_send_attempts(predecessor_id) WHERE predecessor_id IS NOT NULL;
CREATE INDEX slack_send_account ON slack_send_attempts(account_id,created_at DESC,id);
CREATE INDEX slack_send_draft ON slack_send_attempts(draft_id,created_at DESC,id);

CREATE TABLE slack_send_authorizations (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES slack_send_attempts(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('prepared','dispatching','acknowledged','rejected','uncertain')),
  created_at INTEGER NOT NULL,
  dispatched_at INTEGER,
  outcome_json TEXT,
  UNIQUE(attempt_id,ordinal)
);

INSERT INTO schema_migrations(version,applied_at) VALUES(73,unixepoch()*1000);
