-- Keep only the latest complete classifier decision for a record and ranking for a priority.
-- Ranking scores use request ordinals. The JSON holds no record IDs after a record or account purge.
-- Legacy answers have no cache row, so the matcher checks them once before it can reuse them.
CREATE TABLE inbox_priority_decision_cache (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 input_key TEXT NOT NULL,
 scores_json TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE inbox_priority_ranking_cache (
 priority_id TEXT PRIMARY KEY REFERENCES inbox_priorities(id) ON DELETE CASCADE,
 input_key TEXT NOT NULL,
 scores_json TEXT NOT NULL
) WITHOUT ROWID;
INSERT INTO schema_migrations(version,applied_at) VALUES(105,unixepoch()*1000);
