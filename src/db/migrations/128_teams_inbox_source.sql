-- unify-teams-shared-surfaces group 5: Teams is an Inbox source.

-- Its Sent rows, unread candidates and messages that report files are read from their own partial indexes, as each
-- other source's are, never by a walk of the account.
CREATE INDEX teams_messages_outgoing ON teams_messages(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC)
 WHERE direction='outgoing';
CREATE INDEX teams_messages_unread ON teams_messages(account_id)
 WHERE direction='incoming' AND json_extract(payload,'$.message.read')=0;
CREATE INDEX teams_messages_files ON teams_messages(account_id,conversation,record_id)
 WHERE payload IS NOT NULL AND json_array_length(payload,'$.message.files')>0;
-- The Threads count reads the account's mentions from here, and its own messages from teams_messages_outgoing, as
-- Slack's count reads its partial indexes; never every Teams message of the account.
CREATE INDEX teams_messages_mentions ON teams_messages(account_id,conversation) WHERE mentions_self=1;

-- Task 5.5: Teams priority answers and decisions move to the shared tables, keyed by the message's source record
-- instead of its citation ID. The budget moves into evidence_dependencies_json as for every other source; the turns of
-- an earlier decision were not kept, so it lists none. mode_revision keeps the Teams mode revision: the readers compare
-- a Teams record's answer with inbox_priority_state.teams_mode_revision, never with the Slack one.
-- A shared answer or decision whose record is missing is an orphan: only a profile written with foreign keys off holds
-- one. It has no record, so no reader can show or use it, and ON DELETE CASCADE would have removed it. It is dropped
-- here. The counts of shared rows before and after the copy then use the same rule: rows of an existing record.
DELETE FROM inbox_priority_answers WHERE record_id NOT IN (SELECT id FROM source_records);
DELETE FROM inbox_priority_decision_cache WHERE record_id NOT IN (SELECT id FROM source_records);
CREATE TEMP TABLE teams_128_counts(name TEXT PRIMARY KEY, before INTEGER NOT NULL, after INTEGER);
INSERT INTO teams_128_counts(name,before) VALUES
 ('answers',(SELECT count(*) FROM teams_priority_answers a JOIN teams_citations c ON c.citation_id=a.record_id)),
 ('cache',(SELECT count(*) FROM teams_priority_decision_cache d JOIN teams_citations c ON c.citation_id=d.record_id)),
 ('shared_answers',(SELECT count(*) FROM inbox_priority_answers a JOIN source_records r ON r.id=a.record_id
   WHERE r.kind<>'teams')),
 ('shared_cache',(SELECT count(*) FROM inbox_priority_decision_cache d JOIN source_records r ON r.id=d.record_id
   WHERE r.kind<>'teams'));
INSERT INTO inbox_priority_answers(record_id,priority_id,probability,answered_at,mode_revision,evidence_signature,
  evidence_dependencies_json)
 SELECT c.record_id,a.priority_id,a.probability,a.answered_at,a.mode_revision,a.evidence_signature,
  json_object('budget',a.budget,'turns',json('[]'))
 FROM teams_priority_answers a JOIN teams_citations c ON c.citation_id=a.record_id;
INSERT INTO inbox_priority_decision_cache(record_id,input_key,scores_json)
 SELECT c.record_id,d.input_key,d.scores_json
 FROM teams_priority_decision_cache d JOIN teams_citations c ON c.citation_id=d.record_id;
UPDATE teams_128_counts SET after=CASE name
 WHEN 'answers' THEN (SELECT count(*) FROM inbox_priority_answers a JOIN source_records r ON r.id=a.record_id
   WHERE r.kind='teams')
 WHEN 'cache' THEN (SELECT count(*) FROM inbox_priority_decision_cache d JOIN source_records r ON r.id=d.record_id
   WHERE r.kind='teams')
 WHEN 'shared_answers' THEN (SELECT count(*) FROM inbox_priority_answers a JOIN source_records r ON r.id=a.record_id
   WHERE r.kind<>'teams')
 WHEN 'shared_cache' THEN (SELECT count(*) FROM inbox_priority_decision_cache d JOIN source_records r ON r.id=d.record_id
   WHERE r.kind<>'teams')
 END;
CREATE TEMP TABLE teams_128_verdict(failed INTEGER NOT NULL);
CREATE TEMP TRIGGER teams_128_refuse BEFORE INSERT ON teams_128_verdict WHEN NEW.failed>0 BEGIN
 SELECT RAISE(ABORT,'migration 128: Teams priority answer counts differ; the profile stays on 127');
END;
INSERT INTO teams_128_verdict SELECT count(*) FROM teams_128_counts WHERE after IS NOT before;
DROP TABLE teams_128_verdict;
DROP TABLE teams_128_counts;

DROP TRIGGER teams_priority_message_insert;
DROP TRIGGER teams_priority_message_update;
DROP TRIGGER teams_priority_message_delete;
DROP TRIGGER teams_priority_citation_delete;
DROP TRIGGER teams_priority_attention_insert;
DROP TRIGGER teams_priority_attention_update;
DROP TRIGGER teams_priority_attention_delete;
DROP TRIGGER teams_priority_text_update;
DROP TABLE teams_priority_decision_cache;
DROP TABLE teams_priority_answers;

-- The Teams rules that removed a decision keep their meaning on the shared tables. A changed earlier turn can change
-- the meaning of every later target in its conversation, and a conversation rule changes which turns may be used.
CREATE TRIGGER teams_priority_message_insert AFTER INSERT ON teams_messages BEGIN
 DELETE FROM inbox_priority_decision_cache WHERE record_id IN (SELECT m.record_id FROM teams_messages m
  WHERE m.account_id=NEW.account_id AND m.conversation=NEW.conversation);
 DELETE FROM inbox_priority_answers WHERE record_id IN (SELECT m.record_id FROM teams_messages m
  WHERE m.account_id=NEW.account_id AND m.conversation=NEW.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_message_update AFTER UPDATE ON teams_messages BEGIN
 DELETE FROM inbox_priority_decision_cache WHERE record_id IN (SELECT m.record_id FROM teams_messages m
  WHERE m.account_id=NEW.account_id AND m.conversation=NEW.conversation);
 DELETE FROM inbox_priority_answers WHERE record_id IN (SELECT m.record_id FROM teams_messages m
  WHERE m.account_id=NEW.account_id AND m.conversation=NEW.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_message_delete AFTER DELETE ON teams_messages BEGIN
 DELETE FROM inbox_priority_decision_cache WHERE record_id IN (SELECT m.record_id FROM teams_messages m
  WHERE m.account_id=OLD.account_id AND m.conversation=OLD.conversation);
 DELETE FROM inbox_priority_answers WHERE record_id IN (SELECT m.record_id FROM teams_messages m
  WHERE m.account_id=OLD.account_id AND m.conversation=OLD.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_attention_insert AFTER INSERT ON teams_conversation_attention BEGIN
 DELETE FROM inbox_priority_answers WHERE record_id IN (SELECT m.record_id FROM teams_messages m
  WHERE m.account_id=NEW.account_id AND m.conversation=NEW.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_attention_update AFTER UPDATE ON teams_conversation_attention BEGIN
 DELETE FROM inbox_priority_answers WHERE record_id IN (SELECT m.record_id FROM teams_messages m
  WHERE m.account_id=NEW.account_id AND m.conversation=NEW.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_attention_delete AFTER DELETE ON teams_conversation_attention BEGIN
 DELETE FROM inbox_priority_answers WHERE record_id IN (SELECT m.record_id FROM teams_messages m
  WHERE m.account_id=OLD.account_id AND m.conversation=OLD.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
-- A Teams decision is only good for the Teams mode it was made under. A change of that mode removes every Teams
-- decision, so none counts or is reused; a Slack mode change leaves them.
CREATE TRIGGER teams_priority_mode_update AFTER UPDATE OF teams_mode_revision ON inbox_priority_state
 WHEN NEW.teams_mode_revision IS NOT OLD.teams_mode_revision BEGIN
 DELETE FROM inbox_priority_decision_cache WHERE record_id IN (SELECT record_id FROM teams_messages);
 DELETE FROM inbox_priority_answers WHERE record_id IN (SELECT record_id FROM teams_messages);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;

-- Three Teams inputs change Inbox membership or attention without a record change: a Brief follow choice of a Teams
-- discussion, a Teams conversation rule and a conversation's access. Each one moves the account's attention revision,
-- as migrations 067 and 071 do for Slack conversations and attention_conversation_overrides. That moves the Inbox
-- generation and refuses an older cursor. Only Teams Inbox membership reads chat_follow_overrides; Slack and iMessage
-- membership do not, so their follow choices move nothing.
CREATE TRIGGER attention_generation_teams_follow_insert AFTER INSERT ON chat_follow_overrides WHEN new.source='teams' BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_teams_follow_update AFTER UPDATE ON chat_follow_overrides
 WHEN old.source='teams' OR new.source='teams' BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE old.source='teams' AND EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE new.source='teams'
  AND (old.source IS NOT 'teams' OR new.account_id IS NOT old.account_id) AND EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_teams_follow_delete AFTER DELETE ON chat_follow_overrides WHEN old.source='teams' BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_teams_conversation_attention_insert AFTER INSERT ON teams_conversation_attention BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_teams_conversation_attention_update AFTER UPDATE ON teams_conversation_attention BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_teams_conversation_attention_delete AFTER DELETE ON teams_conversation_attention BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_teams_conversations_insert AFTER INSERT ON teams_conversations BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_teams_conversations_update AFTER UPDATE ON teams_conversations BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER attention_generation_teams_conversations_delete AFTER DELETE ON teams_conversations BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;

INSERT INTO schema_migrations(version,applied_at) VALUES(128,unixepoch()*1000);
