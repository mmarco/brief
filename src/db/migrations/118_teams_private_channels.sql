-- Private channel evidence comes from the provider, never a label or roster.
CREATE TABLE teams_private_channels (
 account_key TEXT NOT NULL,
 conversation TEXT NOT NULL,
 PRIMARY KEY(account_key,conversation),
 FOREIGN KEY(account_key,conversation) REFERENCES teams_conversations ON DELETE CASCADE
) STRICT;
INSERT INTO schema_migrations(version,applied_at) VALUES(118,unixepoch()*1000);
