-- Each revision gets an opaque citation ID. A stale link never selects a later edit.
CREATE TABLE teams_citations (
  account_key TEXT NOT NULL,
  conversation TEXT NOT NULL,
  message TEXT NOT NULL,
  record_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY(account_key,conversation,message),
  FOREIGN KEY(account_key,conversation,message) REFERENCES teams_messages ON DELETE CASCADE
) STRICT;
INSERT INTO teams_citations SELECT account_key,conversation,message,'teams:'||lower(hex(randomblob(16))) FROM teams_messages WHERE payload IS NOT NULL;
CREATE TRIGGER teams_cite_insert AFTER INSERT ON teams_messages WHEN NEW.payload IS NOT NULL BEGIN
  INSERT INTO teams_citations VALUES(NEW.account_key,NEW.conversation,NEW.message,'teams:'||lower(hex(randomblob(16))));
END;
CREATE TRIGGER teams_cite_update AFTER UPDATE ON teams_messages WHEN NEW.revision<>OLD.revision OR NEW.payload IS NOT OLD.payload BEGIN
  DELETE FROM teams_citations WHERE account_key=NEW.account_key AND conversation=NEW.conversation AND message=NEW.message;
  INSERT INTO teams_citations SELECT NEW.account_key,NEW.conversation,NEW.message,'teams:'||lower(hex(randomblob(16))) WHERE NEW.payload IS NOT NULL;
END;
CREATE VIEW teams_visible_citations AS
 SELECT t.record_id,t.account_key,t.conversation,t.message,m.revision,m.parent,m.payload,m.sent_at,c.name
 FROM teams_citations t JOIN teams_messages m USING(account_key,conversation,message)
 JOIN teams_conversations c USING(account_key,conversation)
 JOIN microsoft_accounts a USING(account_key)
 LEFT JOIN browser_accounts b ON b.account_key=t.account_key AND b.provider='microsoft'
 LEFT JOIN source_accounts s ON s.account_key=t.account_key AND s.source='outlook-mail'
 LEFT JOIN account_mode_kinds k ON k.account_id=s.id
 LEFT JOIN account_mode_state f ON f.id=1
 WHERE a.account_type='work' AND (b.state='connected' OR EXISTS (SELECT 1 FROM teams_account_state st WHERE st.account_key=t.account_key AND st.phase='disconnected-retained')) AND c.accessible=1 AND m.payload IS NOT NULL
 AND (coalesce(f.mode,'all')='all' OR coalesce(k.kind,'work') IN ('both',f.mode));
INSERT INTO schema_migrations(version,applied_at) VALUES(123,unixepoch()*1000);
