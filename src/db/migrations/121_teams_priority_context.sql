-- Microsoft Teams priority context consent. Both choices start off.
ALTER TABLE inbox_priority_state ADD COLUMN teams_history_enabled INTEGER NOT NULL DEFAULT 0 CHECK(teams_history_enabled IN (0,1));
ALTER TABLE inbox_priority_state ADD COLUMN teams_include_sent_replies INTEGER NOT NULL DEFAULT 0 CHECK(teams_include_sent_replies IN (0,1));
ALTER TABLE inbox_priority_state ADD COLUMN teams_mode_revision INTEGER NOT NULL DEFAULT 0;
INSERT INTO schema_migrations(version,applied_at) VALUES(121,unixepoch()*1000);
