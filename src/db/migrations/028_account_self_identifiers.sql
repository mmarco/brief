-- Increment 12: search identifiers learn which party is the importing account
-- ("me") for sources whose payload does not flag it.
--   Gmail: the verified mailbox, source_accounts.account_key.
--   Apple Mail: the addresses that send the account's Sent mailbox, derived
--   from Brief's imported copy and remembered here so a change re-queues that
--   account's rows (src/db/sourceSearchIndex.ts refreshAccountSelf).
-- Derived data only; keyword documents stay current meanwhile.
CREATE TABLE search_account_self (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 addresses TEXT NOT NULL
);
-- The in-place backfill and the coverage check look up pending rows; once the
-- backfill finishes this index is empty.
CREATE INDEX search_identifiers_pending ON search_identifiers(record_id) WHERE normalized_value IS NULL;
-- Sent-mailbox detection reads each account's distinct mailboxes.
CREATE INDEX apple_mail_messages_mailbox ON apple_mail_messages(account_id,mailbox_key);
UPDATE search_identifiers SET normalized_value=NULL
 WHERE record_id IN (SELECT id FROM source_records WHERE kind='gmail');
INSERT INTO schema_migrations(version,applied_at) VALUES(28,unixepoch()*1000);
