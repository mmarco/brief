-- add-inbox-priorities (D5). Inbox priorities, the model's answers per message and priority, the day state, the
-- replies sent in Brief, and the replaced Done mark. Additive: four new tables, two nullable columns, foreign keys on,
-- no precheck, no parent-table rebuild. Owners: src/db/inbox/priorities.ts (priorities, state, group position, day
-- prompt facts), src/db/inbox/priorityAnswers.ts (answers) and src/db/inbox/conversationDone.ts (answered, Done).

-- The user's priorities, at most 20 (the owner enforces the count and the text rules). group_position is the group
-- order of an active priority and NULL otherwise; the owner recomputes it in every priorities write.
CREATE TABLE inbox_priorities (
 id TEXT PRIMARY KEY,
 quadrant INTEGER NOT NULL CHECK(quadrant BETWEEN 1 AND 4),
 rank INTEGER NOT NULL,
 text TEXT NOT NULL,
 text_updated_at INTEGER NOT NULL,
 today_marked_at INTEGER NULL,
 group_position INTEGER NULL,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 UNIQUE(quadrant,rank)
);

-- One answer per message and priority. Keyed by record, not by record revision (D4). No row trigger: the owner moves
-- the revision once per committed batch, and only when the batch added or removed a match.
CREATE TABLE inbox_priority_answers (
 record_id TEXT NOT NULL REFERENCES source_records(id) ON DELETE CASCADE,
 priority_id TEXT NOT NULL REFERENCES inbox_priorities(id) ON DELETE CASCADE,
 probability REAL NOT NULL,
 answered_at INTEGER NOT NULL,
 PRIMARY KEY(record_id,priority_id)
) WITHOUT ROWID;
-- The primary key serves lookups by record; this serves lookups and cascades by priority.
CREATE INDEX inbox_priority_answers_priority ON inbox_priority_answers(priority_id);

-- One row. Main mirrors "matching is on" here so the readers' attention SQL can read it.
CREATE TABLE inbox_priority_state (
 id INTEGER PRIMARY KEY CHECK(id=1),
 matching_on INTEGER NOT NULL,
 reset_at INTEGER NOT NULL,
 prompt_day TEXT NULL
);
INSERT INTO inbox_priority_state(id,matching_on,reset_at,prompt_day) VALUES(1,0,unixepoch()*1000,NULL);

-- Priorities are not scoped to an account, so their writes move the global attention revision (067).
CREATE TRIGGER inbox_priorities_insert AFTER INSERT ON inbox_priorities BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_priorities_update AFTER UPDATE ON inbox_priorities BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_priorities_delete AFTER DELETE ON inbox_priorities BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_priority_state_insert AFTER INSERT ON inbox_priority_state BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_priority_state_update AFTER UPDATE ON inbox_priority_state BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_priority_state_delete AFTER DELETE ON inbox_priority_state BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;

-- Replies sent in Brief (D6), keyed as inbox_conversation_done (092). answered_through is the order value (m.timestamp,
-- ms) that the reply covers. A reply no longer writes a Done mark, so a Done row means only that the user chose Done.
CREATE TABLE inbox_conversation_answered (
 source TEXT NOT NULL CHECK(source IN ('gmail','apple-mail','outlook-mail','slack','imessage','whatsapp')),
 account_key TEXT NOT NULL CHECK(length(account_key)>0),
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('native','record')),
 native_conversation_id TEXT NOT NULL CHECK(length(native_conversation_id)>0),
 answered_through INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(source,account_key,identity_kind,native_conversation_id)
) WITHOUT ROWID;
-- A write moves its account's attention generation, as 092's Done triggers do.
CREATE TRIGGER inbox_conversation_answered_insert AFTER INSERT ON inbox_conversation_answered BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision)
 SELECT id,1 FROM source_accounts WHERE source=new.source AND account_key=new.account_key
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER inbox_conversation_answered_update AFTER UPDATE ON inbox_conversation_answered BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision)
 SELECT id,1 FROM source_accounts WHERE source=new.source AND account_key=new.account_key
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER inbox_conversation_answered_delete AFTER DELETE ON inbox_conversation_answered BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision)
 SELECT id,1 FROM source_accounts WHERE source=old.source AND account_key=old.account_key
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;

-- The Done mark that a Done choice replaced, and the time that mark was written, so Undo can restore both (D8): Done
-- counts read updated_at against reset_at. NULL for a first mark and for every mark that exists before this migration.
ALTER TABLE inbox_conversation_done ADD COLUMN previous_done_through INTEGER NULL;
ALTER TABLE inbox_conversation_done ADD COLUMN previous_updated_at INTEGER NULL;

INSERT INTO schema_migrations(version,applied_at) VALUES(98,unixepoch()*1000);
