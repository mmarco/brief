-- slack-thread-index (add-slack-source review): a thread's messages in reply
-- order. 055's slack_messages_thread stopped at thread_ts, so a read of one
-- thread from a point on (the Inbox Unread filter's thread arm: replies after
-- the thread's read point; the Content reader's replies around the opened
-- one) seeked the conversation's (account, conversation, ts) key instead and
-- filtered every later message of the conversation. The same index name, now
-- with ts, over messages in a thread only.
--
-- Five nullable marks of a check's own progress, never record fields:
--   slack_conversations.profiles_due_at  a check imported messages of the
--     conversation and its people's profiles have not been delivered since
--     (a check that yields before its profiles pass leaves it; the next
--     profiles pass covers it and clears it).
--   slack_conversations.walked_oldest    how far down the conversation's walk
--     has read without a gap (the window start once it reached it; a
--     cut-short walk's oldest point), the resume point of the next walk.
--   slack_conversations.walked_newest    the newest top-level message a walk
--     that read Slack's newest messages reached: the next catch-up starts 48
--     hours before it.
--   slack_conversations.import_since     the walk wrote messages from here
--     on that Brief's import has not finished (it yielded): the next check
--     imports them without walking again.
--     The three walk marks come only from the helper's store right after
--     the walk (what the walk itself fetched), saved before Brief's import:
--     never from what Brief holds, which late-reply reads of old thread
--     parents also change.
--   slack_accounts.threads_failed_at     the followed-threads view last failed
--     at this time (cleared by a read that succeeds); Slack's thread unreads
--     do not read it again before the five-minute cadence.
-- An upgraded profile starts with none (a walk with no walked_oldest starts
-- from the top; a catch-up with no walked_newest re-reads the window once).
-- No precheck, foreign keys on, nothing rewritten.
DROP INDEX IF EXISTS slack_messages_thread;
CREATE INDEX slack_messages_thread ON slack_messages(account_id,conversation_id,thread_ts,ts) WHERE thread_ts IS NOT NULL;
ALTER TABLE slack_conversations ADD COLUMN profiles_due_at INTEGER;
ALTER TABLE slack_conversations ADD COLUMN walked_oldest TEXT;
ALTER TABLE slack_conversations ADD COLUMN walked_newest TEXT;
ALTER TABLE slack_conversations ADD COLUMN import_since TEXT;
ALTER TABLE slack_accounts ADD COLUMN threads_failed_at INTEGER;
INSERT INTO schema_migrations(version, applied_at) VALUES (60, unixepoch() * 1000);
