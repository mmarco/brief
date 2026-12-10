-- slack-refused-conversations (P1 "one refused conversation blocks every
-- later check"): Slack can refuse one conversation's own requests
-- (restricted_action, team_access_not_granted, ekm_access_denied, …) while
-- the session and every other conversation are fine. The helper (the Slack
-- helper fork brief-v0.2.3) now reports such a refusal (`conversation_error`,
-- `thread_error`) and goes on; Brief keeps it here and sets the conversation
-- or thread aside for a backoff instead of failing the check.
--
-- Three nullable marks on each of slack_conversations and slack_threads,
-- never record fields:
--   failed_at      when Slack last refused it (epoch ms)
--   failure_code   Slack's error code, as the helper reported it
--                  ([a-z0-9_.-]{1,64}; never message text)
--   failure_count  refusals in a row; a successful walk (a conversation) or
--                  read (a thread) clears all three
-- The backoff (1 h after one refusal, doubling, at most 24 h) and the
-- first-import rule (a conversation refused three times in a row no longer
-- holds the first import open) are code (`slackConversations.ts`,
-- `slackThreads.ts`), not data. 061 rather than 060 extended in place: a dev
-- or kept e2e profile that applied 060 stays usable.
-- An upgraded profile starts with none. No precheck, foreign keys on,
-- nothing rewritten.
ALTER TABLE slack_conversations ADD COLUMN failed_at INTEGER;
ALTER TABLE slack_conversations ADD COLUMN failure_code TEXT;
ALTER TABLE slack_conversations ADD COLUMN failure_count INTEGER;
ALTER TABLE slack_threads ADD COLUMN failed_at INTEGER;
ALTER TABLE slack_threads ADD COLUMN failure_code TEXT;
ALTER TABLE slack_threads ADD COLUMN failure_count INTEGER;
INSERT INTO schema_migrations(version, applied_at) VALUES (61, unixepoch() * 1000);
