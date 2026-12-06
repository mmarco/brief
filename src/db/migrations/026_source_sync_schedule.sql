-- Scheduling health is derived from enabled source accounts, never activation.
-- Provider checkpoints and imported records are deliberately untouched.
CREATE TABLE source_sync_schedule (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 generation INTEGER NOT NULL,
 last_attempt_at INTEGER,
 last_success_at INTEGER,
 next_eligible_at INTEGER NOT NULL DEFAULT 0,
 failure_count INTEGER NOT NULL DEFAULT 0 CHECK(failure_count >= 0),
 error_code TEXT,
 blocked_reason TEXT CHECK(blocked_reason IN ('permission-required','reconnect-required','unavailable')),
 reconciliation_due_at INTEGER
);
CREATE INDEX source_sync_schedule_due ON source_sync_schedule(next_eligible_at,account_id);
INSERT INTO schema_migrations(version,applied_at) VALUES(26,unixepoch()*1000);
