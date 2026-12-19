CREATE TABLE teams_favorites (
 account_key TEXT NOT NULL,
 conversation TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(account_key,conversation),
 FOREIGN KEY(account_key,conversation) REFERENCES teams_conversations(account_key,conversation) ON DELETE CASCADE
) STRICT;
INSERT INTO schema_migrations(version,applied_at) VALUES(115,unixepoch()*1000);
