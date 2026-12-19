CREATE TABLE teams_thread_follows (
 account_key TEXT NOT NULL,
 conversation TEXT NOT NULL,
 root TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 followed INTEGER NOT NULL CHECK(followed IN (0,1)),
 PRIMARY KEY(account_key,conversation,root),
 FOREIGN KEY(account_key,conversation) REFERENCES teams_conversations(account_key,conversation) ON DELETE CASCADE
) STRICT;
CREATE INDEX teams_thread_follows_recent ON teams_thread_follows(created_at DESC,account_key,conversation,root);
INSERT INTO schema_migrations(version,applied_at) VALUES(117,unixepoch()*1000);
