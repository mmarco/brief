-- Teams participant evidence and local conversation rules stay scoped to the verified Microsoft account.
CREATE TABLE teams_verified_emails (
 account_key TEXT NOT NULL,
 conversation TEXT NOT NULL,
 member TEXT NOT NULL,
 email TEXT NOT NULL CHECK(length(email)>0),
 PRIMARY KEY(account_key,conversation,member),
 FOREIGN KEY(account_key,conversation,member) REFERENCES teams_members(account_key,conversation,member) ON DELETE CASCADE
) STRICT;

CREATE TABLE teams_conversation_attention (
 account_key TEXT NOT NULL,
 conversation TEXT NOT NULL,
 attention TEXT NOT NULL CHECK(attention IN ('always','priorities','never')),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(account_key,conversation),
 FOREIGN KEY(account_key,conversation) REFERENCES teams_conversations(account_key,conversation) ON DELETE CASCADE
) STRICT;

INSERT INTO schema_migrations(version,applied_at) VALUES(120,unixepoch()*1000);
