-- add-emoji-reactions-and-picker (D1). The durable journal of reaction requests that the user chose for a Slack or
-- WhatsApp message. One table for both sources: the row is a request, not source data, and its shape is the same.
-- Additive: one new table and its indexes, foreign keys on, no precheck, nothing rewritten.
--
-- emoji is the character for a standard WhatsApp emoji and the Slack name for Slack. Unresolved states are
-- accepted, dispatching and unconfirmed. A confirmed request is deleted when its read-back is stored, so no
-- 'confirmed' state is kept. A failed row only carries the reason to show: the user dismisses it, or a new
-- request for the same record and emoji replaces it. record_id has no foreign key: as with the send journals, a
-- purged message does not delete the user's own request.
CREATE TABLE message_reaction_requests (
 id TEXT NOT NULL PRIMARY KEY,
 source TEXT NOT NULL CHECK(source IN ('slack','whatsapp')),
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 generation INTEGER NOT NULL,
 record_id TEXT NOT NULL,
 emoji TEXT NOT NULL CHECK(length(emoji)>0),
 action TEXT NOT NULL CHECK(action IN ('add','remove')),
 authorization_id TEXT NOT NULL UNIQUE,
 request_digest TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('accepted','dispatching','unconfirmed','failed')),
 reason TEXT,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
-- One unresolved request for a record and emoji. A failed row does not block.
CREATE UNIQUE INDEX message_reaction_requests_unresolved ON message_reaction_requests(record_id,emoji)
 WHERE state IN ('accepted','dispatching','unconfirmed');
-- The detail reads look up every request of a record.
CREATE INDEX message_reaction_requests_record ON message_reaction_requests(record_id,created_at,id);
-- Recovery and account removal read the requests of an account.
CREATE INDEX message_reaction_requests_account ON message_reaction_requests(account_id,state,created_at,id);
INSERT INTO schema_migrations(version,applied_at) VALUES(95,unixepoch()*1000);
