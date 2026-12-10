-- add-browser-session-sources D9 step 2 (task 17.11): the second migration of the browser session. It runs after the
-- Slack helper, WhatsApp helper and MSAL paths are removed, and removes what only those paths used. Every account and child row
-- stays. A UNIQUE, NOT NULL or CHECK column cannot be dropped in place, so the 3 tables are rebuilt (create, copy,
-- drop, rename). whatsapp_stores and microsoft_accounts are parent tables, so the runner turns foreign keys off
-- around this migration and checks foreign_key_check before commit. None of the 3 tables has an index, a trigger or
-- a view of its own; the references of their children name the table, so they hold after the rename. Its precheck
-- refuses a profile whose columns are gone with this version not recorded.

-- slack_accounts without store_id and store_epoch, the Slack helper store binding. The work folder is now named by the
-- account. The browser path fences its runs, cursors and mention progress on the epoch of the account's binding, so
-- the value of store_epoch stays, as epoch: an upgrade keeps every cursor. No table references slack_accounts.
CREATE TABLE slack_accounts_106 (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 -- New at each new binding of the account (a sign-in after Disconnect); Sign in again keeps it.
 epoch TEXT NOT NULL,
 team_id TEXT NOT NULL,
 enterprise_id TEXT,
 user_id TEXT NOT NULL,
 team_name TEXT NOT NULL,
 team_url TEXT NOT NULL,
 window_days INTEGER NOT NULL,
 -- Frozen when the first walk starts: the window's lower bound in ms.
 lower_bound INTEGER,
 first_import_done_at INTEGER,
 last_success_at INTEGER,
 catalog_read_at INTEGER,
 counts_read_at INTEGER,
 -- The picker's suggestion search (D118) last read; and the last catalog or
 -- suggestion read that failed, cleared by the next success.
 suggest_read_at INTEGER,
 catalog_failed_at INTEGER,
 suggest_failed_at INTEGER,
 -- The user saved the channel picker: a workspace with no channel, or no
 -- conversation yet, still counts, so its DMs import.
 selection_confirmed_at INTEGER,
 -- Slack rate-limited two requests in a row: no check before this time (D119).
 paused_until INTEGER,
 -- Slack refused the session: Sign in again (records stay).
 session_lost_at INTEGER,
 created_at INTEGER NOT NULL,
 threads_checked_at INTEGER,
 threads_until TEXT,
 threads_failed_at INTEGER,
 emoji_checked_at INTEGER
);
INSERT INTO slack_accounts_106(account_id,epoch,team_id,enterprise_id,user_id,team_name,team_url,window_days,lower_bound,
  first_import_done_at,last_success_at,catalog_read_at,counts_read_at,suggest_read_at,catalog_failed_at,
  suggest_failed_at,selection_confirmed_at,paused_until,session_lost_at,created_at,threads_checked_at,threads_until,
  threads_failed_at,emoji_checked_at)
SELECT account_id,store_epoch,team_id,enterprise_id,user_id,team_name,team_url,window_days,lower_bound,first_import_done_at,
  last_success_at,catalog_read_at,counts_read_at,suggest_read_at,catalog_failed_at,suggest_failed_at,
  selection_confirmed_at,paused_until,session_lost_at,created_at,threads_checked_at,threads_until,threads_failed_at,
  emoji_checked_at FROM slack_accounts;
DROP TABLE slack_accounts;
ALTER TABLE slack_accounts_106 RENAME TO slack_accounts;

-- The release proofs of the WhatsApp helper store release: their worker is removed, and no reader remains.
DROP TABLE whatsapp_store_release_proofs;

-- whatsapp_stores without the WhatsApp helper binding: store_id, store_epoch and the link_state CHECK. The row is the account's
-- browser binding, keyed by the account; its work folder is named by the account. As for Slack, the value of
-- store_epoch stays as epoch: sends and reactions carry it as their binding, and the walk's cursor holds it. A store
-- that no account holds was a WhatsApp helper pairing that did not finish or a replaced store not yet removed. Its directory
-- goes with the upgrade's removal of whatsapp/stores, so its row goes here.
CREATE TABLE whatsapp_stores_106 (
 account_id TEXT NOT NULL PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 -- New at each new binding of the account; a sign-in that keeps the binding keeps it.
 epoch TEXT NOT NULL,
 own_jid TEXT,
 own_lid TEXT,
 link_state TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 linked_at INTEGER
);
INSERT INTO whatsapp_stores_106(account_id,epoch,own_jid,own_lid,link_state,created_at,linked_at)
SELECT account_id,store_epoch,own_jid,own_lid,link_state,created_at,linked_at FROM whatsapp_stores
WHERE account_id IS NOT NULL;
DROP TABLE whatsapp_stores;
ALTER TABLE whatsapp_stores_106 RENAME TO whatsapp_stores;

-- The MSAL consent states: the browser path has no grants.
DROP TABLE microsoft_source_consent;
DROP TABLE microsoft_mail_write_consent;
DROP TABLE microsoft_star_write_consent;

-- microsoft_accounts without home_account_id, the MSAL cache key. tenant_id stays: the microsoft-accounts delta
-- identifies an account by address and tenant. microsoft_account_addresses references it by name.
CREATE TABLE microsoft_accounts_106 (
 account_key TEXT PRIMARY KEY,
 address TEXT NOT NULL,
 tenant_id TEXT NOT NULL,
 account_type TEXT NOT NULL CHECK(account_type IN ('personal','work')),
 tenant_domain TEXT,
 created_at INTEGER NOT NULL,
 verified_at INTEGER NOT NULL
);
INSERT INTO microsoft_accounts_106(account_key,address,tenant_id,account_type,tenant_domain,created_at,verified_at)
SELECT account_key,address,tenant_id,account_type,tenant_domain,created_at,verified_at FROM microsoft_accounts;
DROP TABLE microsoft_accounts;
ALTER TABLE microsoft_accounts_106 RENAME TO microsoft_accounts;

INSERT INTO schema_migrations(version,applied_at) VALUES(108,unixepoch()*1000);
