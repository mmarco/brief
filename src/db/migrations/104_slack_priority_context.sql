-- ground-slack-priority-matches: consent and evidence metadata. Existing decisions remain readable.
ALTER TABLE inbox_priority_state ADD COLUMN history_enabled INTEGER NOT NULL DEFAULT 0 CHECK(history_enabled IN (0,1));
ALTER TABLE inbox_priority_state ADD COLUMN include_sent_replies INTEGER NOT NULL DEFAULT 0 CHECK(include_sent_replies IN (0,1));
ALTER TABLE inbox_priority_state ADD COLUMN mode_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE inbox_priority_answers ADD COLUMN mode_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE inbox_priority_answers ADD COLUMN evidence_signature TEXT NULL;
ALTER TABLE inbox_priority_answers ADD COLUMN evidence_dependencies_json TEXT NULL;
INSERT INTO schema_migrations(version,applied_at) VALUES(104,unixepoch()*1000);
