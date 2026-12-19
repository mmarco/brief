CREATE TABLE teams_import_settings (
 account_key TEXT PRIMARY KEY REFERENCES microsoft_accounts(account_key) ON DELETE CASCADE,
 window_days INTEGER NOT NULL CHECK(window_days IN (90,180,365,730))
) STRICT;

CREATE TABLE teams_import_choices (
 account_key TEXT NOT NULL,
 conversation TEXT NOT NULL,
 PRIMARY KEY(account_key,conversation),
 FOREIGN KEY(account_key,conversation) REFERENCES teams_conversations(account_key,conversation) ON DELETE CASCADE
) STRICT;

INSERT INTO schema_migrations(version,applied_at) VALUES(113,unixepoch()*1000);
