-- Catalog identities are local account metadata, independent of message history.
-- NULL means unacquired; [] means the native store explicitly reported no members.
ALTER TABLE slack_conversations ADD COLUMN member_ids_json TEXT;
ALTER TABLE slack_conversations ADD COLUMN members_acquired_at INTEGER;
INSERT INTO schema_migrations(version,applied_at) VALUES(64,unixepoch()*1000);
