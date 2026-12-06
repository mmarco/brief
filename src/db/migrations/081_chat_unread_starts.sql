-- complete-uat-ws02-inbox-unread-attention D1, D4: one fixed Messages/WhatsApp unread start per account.
-- An incoming iMessage or WhatsApp message with no Brief read choice is unread when its timestamp is at or after its
-- account's start. A new account records its start at its first activation (origin 'connect', activation − 7 days;
-- src/db/inbox/chatUnreadStarts.ts). Account Delete keeps the row (D3), so a reconnect never reseeds.
CREATE TABLE chat_unread_starts(
  account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
  starts_at INTEGER NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('connect','upgrade')),
  recorded_at INTEGER NOT NULL
) WITHOUT ROWID;

-- Every iMessage and WhatsApp account already in the profile, in any state, starts at the upgrade − 7 days: what the
-- rolling window showed unread at this launch stays unread, older messages stay read, and nothing ages out after.
INSERT INTO chat_unread_starts(account_id,starts_at,origin,recorded_at)
  SELECT a.id,u.at-604800000,'upgrade',u.at
  FROM source_accounts a CROSS JOIN (SELECT CAST(strftime('%s','now') AS INTEGER)*1000 AS at) u
  WHERE a.source IN ('imessage','whatsapp');

INSERT INTO schema_migrations(version,applied_at) VALUES(81,unixepoch()*1000);
