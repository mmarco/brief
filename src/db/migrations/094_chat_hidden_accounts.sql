-- fix-chat-hidden-accounts (D1): Chat saves the accounts the user hid, not the accounts that were shown.
-- A list of shown accounts goes stale each time an account is connected; a list of hidden accounts does not.
-- The old list is discarded: it cannot tell an account hidden on purpose from one connected later.
-- chat_navigation_state has no foreign key, index or trigger, so FK stays on and no table is rebuilt.
ALTER TABLE chat_navigation_state ADD COLUMN hidden_accounts_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE chat_navigation_state DROP COLUMN accounts_json;
INSERT INTO schema_migrations(version,applied_at) VALUES(94,unixepoch()*1000);
