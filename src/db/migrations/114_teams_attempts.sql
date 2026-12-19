ALTER TABLE teams_attempts ADD COLUMN proof TEXT CHECK(proof IS NULL OR json_valid(proof));
INSERT INTO schema_migrations(version,applied_at) VALUES(114,unixepoch()*1000);
