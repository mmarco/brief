-- Teams import health belongs to the Microsoft account, independent of Outlook Mail.
CREATE TABLE teams_account_state (
  account_key TEXT PRIMARY KEY REFERENCES microsoft_accounts(account_key) ON DELETE CASCADE,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  generation INTEGER NOT NULL DEFAULT 0,
  phase TEXT NOT NULL CHECK(phase IN ('off','importing','complete','paused','interrupted','reconnect-needed','disconnected-retained')),
  last_success_at INTEGER,
  error_code TEXT
) STRICT;

INSERT INTO schema_migrations(version,applied_at) VALUES(122,unixepoch()*1000);
