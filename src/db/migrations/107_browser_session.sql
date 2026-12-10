-- add-browser-session-sources D9 step 1: the first migration of the browser session (numbered 102, then 104,
-- before the integrations with main in tasks 14.2 and 17.13; a profile that ran it under another number is refused by its
-- precheck).
-- The browser state of each account, the durable journal of site-data removals (D11) and the durable steps of
-- the upgrade pass, and the dispatch evidence of WhatsApp text sends in the page. No existing table changes.
CREATE TABLE browser_accounts (
  provider TEXT NOT NULL CHECK (provider IN ('google', 'microsoft', 'slack', 'whatsapp', 'apple')),
  account_key TEXT NOT NULL CHECK (length(account_key) BETWEEN 1 AND 512),
  state TEXT NOT NULL CHECK (state IN ('connected', 'sign-in-needed', 'needs-update', 'sign-in-again')),
  identity_label TEXT,
  signed_in_at INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (provider, account_key)
) WITHOUT ROWID;

-- A row means that the removal of the provider's site data is pending.
CREATE TABLE browser_site_data_removals (
  provider TEXT PRIMARY KEY CHECK (provider IN ('google', 'microsoft', 'slack', 'whatsapp', 'apple')),
  requested_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE browser_upgrade_steps (
  step TEXT PRIMARY KEY CHECK (length(step) BETWEEN 1 AND 128),
  done_at INTEGER NOT NULL
) WITHOUT ROWID;

-- What a WhatsApp text send in the page knew at its one dispatch (review 14.1, finding 1): the chat, the ids of the
-- messages it showed before the click and the dispatch time. A status read after a restart needs it.
CREATE TABLE whatsapp_browser_dispatches (
  operation_id TEXT PRIMARY KEY REFERENCES whatsapp_send_operations(id) ON DELETE CASCADE,
  chat_jid TEXT NOT NULL CHECK (length(chat_jid) BETWEEN 1 AND 256),
  before_ids_json TEXT NOT NULL CHECK (json_valid(before_ids_json) AND json_type(before_ids_json) = 'array'),
  dispatched_at INTEGER NOT NULL
) WITHOUT ROWID;

INSERT INTO schema_migrations(version,applied_at) VALUES(107,unixepoch()*1000);
