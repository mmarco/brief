CREATE TABLE teams_stars (
 account_key TEXT NOT NULL,
 conversation TEXT NOT NULL,
 message TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 PRIMARY KEY(account_key,conversation,message),
 FOREIGN KEY(account_key,conversation,message) REFERENCES teams_messages ON DELETE CASCADE
) STRICT;
CREATE TRIGGER teams_remove_deleted_star AFTER UPDATE OF payload ON teams_messages
WHEN NEW.payload IS NULL BEGIN
 DELETE FROM teams_stars WHERE account_key=NEW.account_key AND conversation=NEW.conversation AND message=NEW.message;
END;
INSERT INTO schema_migrations(version,applied_at) VALUES(119,unixepoch()*1000);
