-- inbox-read-state: what Brief alone knows about whether the user has read a
-- record. A provider's own flag (Gmail's UNREAD label, Apple Mail's read
-- flag) stays where it is; Brief never writes it back. This holds only the
-- user's choices in Brief: a record opened in the Inbox reader (read = 1) or
-- marked unread there (read = 0). A row here wins over the provider's flag.
-- New table only: no precheck, foreign keys on, and a record's deletion takes
-- its row with it.
CREATE TABLE record_read_state (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 read INTEGER NOT NULL CHECK (read IN (0, 1)),
 updated_at INTEGER NOT NULL
) WITHOUT ROWID;
INSERT INTO schema_migrations(version, applied_at) VALUES (53, unixepoch() * 1000);
