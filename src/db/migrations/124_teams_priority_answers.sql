-- Teams answers use citation IDs, which change when a saved revision changes.
CREATE TABLE teams_priority_answers (
 record_id TEXT NOT NULL REFERENCES teams_citations(record_id) ON DELETE CASCADE,
 priority_id TEXT NOT NULL REFERENCES inbox_priorities(id) ON DELETE CASCADE,
 probability REAL NOT NULL CHECK(probability BETWEEN 0 AND 1),
 answered_at INTEGER NOT NULL,
 mode_revision INTEGER NOT NULL,
 evidence_signature TEXT NOT NULL,
 budget INTEGER NOT NULL,
 PRIMARY KEY(record_id,priority_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX teams_priority_answers_priority ON teams_priority_answers(priority_id);
CREATE TABLE teams_priority_decision_cache (
 record_id TEXT PRIMARY KEY REFERENCES teams_citations(record_id) ON DELETE CASCADE,
 input_key TEXT NOT NULL,
 scores_json TEXT NOT NULL CHECK(json_valid(scores_json))
) STRICT;
-- A changed earlier turn can change the meaning of every later target in its conversation.
CREATE TRIGGER teams_priority_message_insert AFTER INSERT ON teams_messages BEGIN
 DELETE FROM teams_priority_decision_cache WHERE record_id IN
  (SELECT record_id FROM teams_citations WHERE account_key=NEW.account_key AND conversation=NEW.conversation);
 DELETE FROM teams_priority_answers WHERE record_id IN
  (SELECT record_id FROM teams_citations WHERE account_key=NEW.account_key AND conversation=NEW.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_message_update AFTER UPDATE ON teams_messages BEGIN
 DELETE FROM teams_priority_decision_cache WHERE record_id IN
  (SELECT record_id FROM teams_citations WHERE account_key=NEW.account_key AND conversation=NEW.conversation);
 DELETE FROM teams_priority_answers WHERE record_id IN
  (SELECT record_id FROM teams_citations WHERE account_key=NEW.account_key AND conversation=NEW.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_message_delete AFTER DELETE ON teams_messages BEGIN
 DELETE FROM teams_priority_decision_cache WHERE record_id IN
  (SELECT record_id FROM teams_citations WHERE account_key=OLD.account_key AND conversation=OLD.conversation);
 DELETE FROM teams_priority_answers WHERE record_id IN
  (SELECT record_id FROM teams_citations WHERE account_key=OLD.account_key AND conversation=OLD.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_citation_delete BEFORE DELETE ON teams_citations
 WHEN EXISTS(SELECT 1 FROM teams_priority_answers WHERE record_id=OLD.record_id) BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER teams_priority_attention_insert AFTER INSERT ON teams_conversation_attention BEGIN
 DELETE FROM teams_priority_answers WHERE record_id IN
  (SELECT record_id FROM teams_citations WHERE account_key=NEW.account_key AND conversation=NEW.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_attention_update AFTER UPDATE ON teams_conversation_attention BEGIN
 DELETE FROM teams_priority_answers WHERE record_id IN
  (SELECT record_id FROM teams_citations WHERE account_key=NEW.account_key AND conversation=NEW.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_attention_delete AFTER DELETE ON teams_conversation_attention BEGIN
 DELETE FROM teams_priority_answers WHERE record_id IN
  (SELECT record_id FROM teams_citations WHERE account_key=OLD.account_key AND conversation=OLD.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_text_update AFTER UPDATE OF text ON inbox_priorities
 WHEN NEW.text IS NOT OLD.text BEGIN
 DELETE FROM teams_priority_decision_cache WHERE record_id IN
  (SELECT record_id FROM teams_priority_answers WHERE priority_id=NEW.id);
 DELETE FROM teams_priority_answers WHERE priority_id=NEW.id;
END;
INSERT INTO schema_migrations(version,applied_at) VALUES(124,unixepoch()*1000);
