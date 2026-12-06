-- Chat presentation facts only. Existing rows remain unknown until acquired.
-- Additive: no precheck, foreign keys remain on, no source record rewrite.
ALTER TABLE whatsapp_chats ADD COLUMN mute_state TEXT CHECK(mute_state IN ('unmuted','until','permanent'));
ALTER TABLE whatsapp_chats ADD COLUMN mute_until INTEGER;
ALTER TABLE whatsapp_chats ADD COLUMN preferences_acquired_at INTEGER;
ALTER TABLE slack_conversations ADD COLUMN preferences_acquired_at INTEGER;
INSERT INTO schema_migrations(version,applied_at) VALUES(63,unixepoch()*1000);
