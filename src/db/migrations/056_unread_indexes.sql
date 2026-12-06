-- inbox-unread-filter: Inbox's Unread filter and its count read the rows that
-- can be unread from an index, instead of walking every Inbox row of an
-- account (src/db/recordReadState.ts, UNREAD_CANDIDATES_SQL). Each index is
-- partial, so it holds only unread rows: Gmail's UNREAD label, Apple Mail
-- messages whose read flag is clear, and the records the user marked unread
-- in Brief. Indexes only: no precheck, foreign keys on, nothing rewritten.
CREATE INDEX gmail_message_labels_unread ON gmail_message_labels(record_id) WHERE label='UNREAD';
CREATE INDEX apple_mail_messages_unread ON apple_mail_messages(account_id, record_id) WHERE read=0;
CREATE INDEX record_read_state_unread ON record_read_state(record_id) WHERE read=0;
INSERT INTO schema_migrations(version, applied_at) VALUES (56, unixepoch() * 1000);
