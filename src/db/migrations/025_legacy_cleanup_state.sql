-- Explicit legacy cleanup is separate from upgrade and derived-index rebuild.
-- The marker is committed with legacy-row deletion so a crash can resume file
-- cleanup without repeating or widening the database mutation.
CREATE TABLE legacy_cleanup_state (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 manifest_id TEXT NOT NULL,
 phase TEXT NOT NULL CHECK(phase IN ('db-cleared','complete')),
 completed_at INTEGER
);
INSERT INTO schema_migrations(version,applied_at) VALUES(25,unixepoch()*1000);
