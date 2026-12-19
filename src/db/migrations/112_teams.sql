CREATE TABLE teams_conversations (
 account_key TEXT NOT NULL REFERENCES microsoft_accounts(account_key) ON DELETE CASCADE,
 conversation TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('direct','group','meeting','channel')),
 team_id TEXT,
 name TEXT NOT NULL,
 accessible INTEGER NOT NULL CHECK(accessible IN (0,1)),
 PRIMARY KEY(account_key,conversation)
) STRICT;

CREATE TABLE teams_members (
 account_key TEXT NOT NULL,
 conversation TEXT NOT NULL,
 member TEXT NOT NULL,
 name TEXT NOT NULL,
 PRIMARY KEY(account_key,conversation,member),
 FOREIGN KEY(account_key,conversation) REFERENCES teams_conversations ON DELETE CASCADE
) STRICT;

CREATE TABLE teams_messages (
 account_key TEXT NOT NULL,
 conversation TEXT NOT NULL,
 message TEXT NOT NULL,
 parent TEXT,
 sent_at INTEGER NOT NULL,
 revision INTEGER NOT NULL,
 payload TEXT CHECK(payload IS NULL OR json_valid(payload)),
 PRIMARY KEY(account_key,conversation,message),
 FOREIGN KEY(account_key,conversation) REFERENCES teams_conversations ON DELETE CASCADE
) STRICT;
CREATE INDEX teams_history ON teams_messages(account_key,conversation,sent_at,message);
CREATE INDEX teams_thread ON teams_messages(account_key,conversation,parent,sent_at,message);

CREATE TABLE teams_checkpoints (
 account_key TEXT NOT NULL REFERENCES microsoft_accounts(account_key) ON DELETE CASCADE,
 stream TEXT NOT NULL,
 cursor TEXT NOT NULL,
 PRIMARY KEY(account_key,stream)
) STRICT;

CREATE TABLE teams_attempts (
 account_key TEXT NOT NULL REFERENCES microsoft_accounts(account_key) ON DELETE CASCADE,
 id TEXT NOT NULL,
 operation TEXT NOT NULL,
 digest TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','confirmed','refused')),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(account_key,id)
) STRICT;
CREATE UNIQUE INDEX teams_pending ON teams_attempts(account_key,digest) WHERE state='pending';
INSERT INTO schema_migrations(version,applied_at) VALUES(112,unixepoch()*1000);
