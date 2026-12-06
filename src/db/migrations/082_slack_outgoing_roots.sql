-- complete-uat-ws03-chat-threads-stars D3: Threads' authored arm. A held live non-system Slack original the user wrote
-- qualifies its discussion once someone else's held live non-system reply exists. A root is a message with no
-- thread_ts (a parent imported before its thread started) or thread_ts=ts (a thread parent); a reply has thread_ts<>ts.
-- The arm seeks the account's own originals here, then each one's replies over slack_messages_thread (060).
-- An index only: no row moves, no precheck, foreign keys on.
CREATE INDEX slack_chat_outgoing_roots ON slack_messages(account_id,conversation_id,ts)
  WHERE direction='outgoing' AND system=0 AND (thread_ts IS NULL OR thread_ts=ts);

INSERT INTO schema_migrations(version,applied_at) VALUES(82,unixepoch()*1000);
