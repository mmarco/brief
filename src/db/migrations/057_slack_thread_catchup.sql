-- slack-thread-catchup: the durable marks for late replies in old Slack threads
-- (add-slack-source, D122). Columns only, all nullable: no precheck, foreign
-- keys on, nothing rewritten; an upgraded profile has no marks, so its first
-- check reads the followed-threads view and sweeps from the last 48 hours.
--
-- The followed-threads view: when a check last read it, and the newest
-- `latest_reply` it has seen (the next read stops there).
ALTER TABLE slack_accounts ADD COLUMN threads_checked_at INTEGER;
ALTER TABLE slack_accounts ADD COLUMN threads_until TEXT;
-- Per thread: Slack's newest reply as the view last listed it, and the newest
-- reply Brief has asked the helper for (a thread is read again only past it).
ALTER TABLE slack_threads ADD COLUMN latest_reply TEXT;
ALTER TABLE slack_threads ADD COLUMN fetched_through TEXT;
-- Per conversation: the last thread-reply sweep (when, how it ended, and the
-- reply timestamp the next one searches after).
ALTER TABLE slack_conversations ADD COLUMN swept_at INTEGER;
ALTER TABLE slack_conversations ADD COLUMN sweep_status TEXT CHECK(sweep_status IN ('ok','unsupported','error'));
ALTER TABLE slack_conversations ADD COLUMN swept_through TEXT;
INSERT INTO schema_migrations(version, applied_at) VALUES (57, unixepoch() * 1000);
