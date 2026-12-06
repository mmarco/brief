-- Acquired Chat facts; source payloads and direct mentions remain unchanged.
CREATE TABLE slack_chat_mentions (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 conversation_id TEXT NOT NULL, ts TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0), input_hash TEXT NOT NULL,
 broadcast_mask INTEGER NOT NULL CHECK(broadcast_mask BETWEEN 0 AND 7),
 policy INTEGER NOT NULL CHECK(policy>0), acquired_at INTEGER NOT NULL
);
CREATE INDEX slack_chat_broadcasts ON slack_chat_mentions(account_id,conversation_id,ts) WHERE broadcast_mask>0;
CREATE INDEX slack_chat_mentions_account ON slack_chat_mentions(account_id,record_id);
CREATE INDEX slack_chat_direct_mentions ON slack_messages(account_id,conversation_id,thread_ts,ts) WHERE mentions_self=1 AND system=0;
CREATE INDEX slack_chat_outgoing_replies ON slack_messages(account_id,conversation_id,thread_ts,ts) WHERE direction='outgoing' AND system=0 AND thread_ts IS NOT NULL AND thread_ts<>ts;
CREATE TABLE slack_chat_mention_progress (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 epoch TEXT NOT NULL, policy INTEGER NOT NULL, signature TEXT NOT NULL,
 after_id TEXT NOT NULL DEFAULT '', complete INTEGER NOT NULL DEFAULT 0 CHECK(complete IN (0,1)),
 change_sequence INTEGER NOT NULL DEFAULT 0
);
INSERT INTO schema_migrations(version,applied_at) VALUES(65,unixepoch()*1000);
