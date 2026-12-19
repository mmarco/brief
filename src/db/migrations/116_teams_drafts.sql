CREATE TABLE teams_drafts (
 account_key TEXT NOT NULL,
 conversation TEXT NOT NULL,
 root TEXT NOT NULL,
 body TEXT NOT NULL,
 version INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(account_key, conversation, root),
 FOREIGN KEY(account_key,conversation) REFERENCES teams_conversations ON DELETE CASCADE
) STRICT;
CREATE INDEX teams_drafts_updated ON teams_drafts(updated_at DESC) WHERE body<>'';
INSERT INTO schema_migrations(version,applied_at) VALUES(116,unixepoch()*1000);
