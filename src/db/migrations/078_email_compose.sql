-- Private mail preparation; never source evidence or credentials.
-- Exact acquired Sent checks are account-qualified. Keep this partial so ordinary
-- account/body-status reads retain their existing covering/incomplete indexes.
CREATE INDEX gmail_messages_account_message ON gmail_messages(account_id,message_id)
  WHERE provider_sent=1 AND provider_draft=0;
CREATE TABLE email_compose_drafts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider IN ('gmail','apple-mail','outlook-mail')),
  generation INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('new','reply','reply-all','forward','draft')),
  parent_record_id TEXT,
  revision INTEGER NOT NULL CHECK(revision > 0),
  fields_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','discarded','sent')),
  provider_saved_revision INTEGER,
  provider_revision_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(id,account_id)
);
CREATE INDEX email_compose_drafts_account_page ON email_compose_drafts(account_id,state,updated_at DESC,id DESC);
CREATE TABLE email_compose_local_revisions (
  draft_id TEXT NOT NULL REFERENCES email_compose_drafts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  fields_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(draft_id,revision)
);
CREATE TRIGGER email_compose_history_create AFTER INSERT ON email_compose_drafts BEGIN
  INSERT INTO email_compose_local_revisions(draft_id,revision,fields_json,created_at)
    VALUES(NEW.id,NEW.revision,NEW.fields_json,NEW.updated_at);
END;
CREATE TRIGGER email_compose_history_save AFTER UPDATE OF revision ON email_compose_drafts
  WHEN NEW.revision>OLD.revision BEGIN
  INSERT INTO email_compose_local_revisions(draft_id,revision,fields_json,created_at)
    VALUES(NEW.id,NEW.revision,NEW.fields_json,NEW.updated_at);
END;
CREATE TABLE email_compose_provider_revisions (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL REFERENCES email_compose_drafts(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL,
  local_revision INTEGER NOT NULL,
  stage TEXT NOT NULL CHECK(stage IN ('prepared','candidate-created','candidate-verified','predecessor-rechecked','predecessor-retired','committed')),
  snapshot_json TEXT NOT NULL,
  predecessor_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(draft_id,operation_id)
);
CREATE TABLE email_compose_operations (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL REFERENCES email_compose_drafts(id) ON DELETE CASCADE,
  local_revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('save','discard')),
  state TEXT NOT NULL CHECK(state IN ('started','settled','unknown')),
  candidate_json TEXT,
  result_json TEXT,
  prepared_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX email_compose_operations_held ON email_compose_operations(draft_id,state,created_at DESC);
CREATE TABLE email_compose_native_journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT NOT NULL REFERENCES email_compose_operations(id) ON DELETE CASCADE,
  draft_id TEXT NOT NULL REFERENCES email_compose_drafts(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  local_revision INTEGER NOT NULL,
  stage TEXT NOT NULL CHECK(stage IN ('prepared','candidate-created','candidate-verified','predecessor-rechecked','predecessor-retired','predecessor-restored','committed')),
  candidate_json TEXT,
  predecessor_json TEXT,
  moved_binding_json TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(draft_id,account_id) REFERENCES email_compose_drafts(id,account_id) ON DELETE CASCADE
);
CREATE INDEX email_compose_native_journal_operation ON email_compose_native_journal(operation_id,id);
CREATE TABLE email_compose_files (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size >= 0),
  sha256 TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'local' CHECK(origin IN ('local','provider')),
  selected INTEGER NOT NULL DEFAULT 1 CHECK(selected IN (0,1)),
  state TEXT NOT NULL CHECK(state IN ('staging','ready','removed')),
  created_at INTEGER NOT NULL,
  FOREIGN KEY(draft_id,account_id) REFERENCES email_compose_drafts(id,account_id) ON DELETE CASCADE,
  UNIQUE(id,account_id)
);
CREATE INDEX email_compose_file_reuse ON email_compose_files(account_id,draft_id,name,size,sha256,selected DESC,created_at,id) WHERE state='ready';
CREATE TABLE email_compose_attempts (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  draft_id TEXT NOT NULL,
  local_revision INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  authorization_id TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('prepared','cancelled','dispatching','accepted','sent-confirmed','not-sent','unknown')),
  outcome_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  dispatched_at INTEGER,
  FOREIGN KEY(draft_id,account_id) REFERENCES email_compose_drafts(id,account_id) ON DELETE CASCADE,
  UNIQUE(id,account_id)
);
CREATE INDEX email_compose_attempt_recovery ON email_compose_attempts(account_id,state,updated_at,id);
CREATE TABLE email_compose_file_leases (
  attempt_id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  PRIMARY KEY(attempt_id,file_id),
  FOREIGN KEY(attempt_id,account_id) REFERENCES email_compose_attempts(id,account_id) ON DELETE CASCADE,
  FOREIGN KEY(file_id,account_id) REFERENCES email_compose_files(id,account_id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE microsoft_mail_write_consent (
  account_key TEXT PRIMARY KEY REFERENCES microsoft_accounts(account_key) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK(state IN ('not-enabled','granted','permission-missing','admin-approval-needed','reconnect-needed')),
  updated_at INTEGER NOT NULL
);
CREATE TABLE email_compose_import_issues (
  draft_id TEXT PRIMARY KEY REFERENCES email_compose_drafts(id) ON DELETE CASCADE,
  issues_json TEXT NOT NULL
);
INSERT INTO schema_migrations(version,applied_at) VALUES(78,unixepoch()*1000);
