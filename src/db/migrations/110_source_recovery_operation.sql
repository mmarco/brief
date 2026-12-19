-- Keep only a validated operation label. Provider payloads do not enter the schedule.
ALTER TABLE source_sync_schedule ADD COLUMN recovery_operation TEXT;
INSERT INTO schema_migrations(version,applied_at) VALUES(110,unixepoch()*1000);
