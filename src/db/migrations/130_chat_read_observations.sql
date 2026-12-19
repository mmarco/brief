CREATE TABLE chat_read_observations (
  record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  read INTEGER NOT NULL CHECK(read IN (0,1)),
  observed_at INTEGER NOT NULL
);
CREATE INDEX chat_observed_unread ON chat_read_observations(account_id,record_id) WHERE read=0;
CREATE TRIGGER chat_observation_retire AFTER UPDATE OF state ON source_records
WHEN NEW.state <> 'live' AND OLD.state='live'
BEGIN
  DELETE FROM chat_read_observations WHERE record_id=NEW.id;
END;
INSERT INTO schema_migrations(version,applied_at) VALUES(130,unixepoch()*1000);
