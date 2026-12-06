-- 003_brief_jobs_indexes.sql
-- Ship review 2026-09-11. `enqueueBriefJob` dedupes on (entity_type,
-- entity_id, status) and `pruneFinishedBriefJobs` deletes by (status,
-- finished_at); the only index so far was the pending-only partial one, so
-- both were full scans of a table that reached 274k rows on a real install.

CREATE INDEX IF NOT EXISTS idx_brief_jobs_entity ON brief_jobs(entity_type, entity_id, status);
CREATE INDEX IF NOT EXISTS idx_brief_jobs_finished ON brief_jobs(status, finished_at);

INSERT INTO schema_migrations(version, applied_at) VALUES (3, unixepoch() * 1000);
