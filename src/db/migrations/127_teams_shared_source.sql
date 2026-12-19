-- unify-teams-shared-surfaces D2, D3: Microsoft Teams becomes a source kind. Each Microsoft account with Teams data
-- gets a `teams` source account and connection, each Teams message one source record. Local choices move to the
-- shared tables where those tables can hold them. The runner applies this with foreign keys off, because it rebuilds
-- parent tables. Its precheck (teamsSharedSourcePrecheck) registers teams127_message(), which builds a message's
-- payload, normalized text and fingerprints in JavaScript, as the Teams store does.
INSERT INTO source_kinds(source) VALUES('teams');

-- Precheck: count every table before any write. The verdict at the end compares the counts and raises on any
-- difference other than counted orphans, so the transaction rolls back and the profile stays on 126.
CREATE TEMP TABLE teams_127_counts(name TEXT PRIMARY KEY, before INTEGER NOT NULL, orphans INTEGER NOT NULL DEFAULT 0, after INTEGER);
INSERT INTO teams_127_counts(name,before) VALUES
 ('accounts',(SELECT count(*) FROM (SELECT account_key FROM teams_account_state UNION SELECT account_key FROM teams_conversations
   UNION SELECT account_key FROM teams_checkpoints UNION SELECT account_key FROM teams_attempts UNION SELECT account_key FROM teams_import_settings))),
 ('account_state',(SELECT count(*) FROM teams_account_state)),
 ('conversations',(SELECT count(*) FROM teams_conversations)),
 ('messages',(SELECT count(*) FROM teams_messages)),
 ('live_messages',(SELECT count(*) FROM teams_messages WHERE payload IS NOT NULL)),
 ('members',(SELECT count(*) FROM teams_members)),
 ('checkpoints',(SELECT count(*) FROM teams_checkpoints)),
 ('attempts',(SELECT count(*) FROM teams_attempts)),
 ('pending_attempts',(SELECT count(*) FROM teams_attempts WHERE state='pending')),
 ('import_settings',(SELECT count(*) FROM teams_import_settings)),
 ('import_choices',(SELECT count(*) FROM teams_import_choices)),
 ('private_channels',(SELECT count(*) FROM teams_private_channels)),
 ('verified_emails',(SELECT count(*) FROM teams_verified_emails)),
 ('attention',(SELECT count(*) FROM teams_conversation_attention)),
 ('citations',(SELECT count(*) FROM teams_citations)),
 ('priority_answers',(SELECT count(*) FROM teams_priority_answers)),
 ('priority_cache',(SELECT count(*) FROM teams_priority_decision_cache)),
 ('favorites',(SELECT count(*) FROM teams_favorites)),
 ('stars',(SELECT count(*) FROM teams_stars)),
 ('drafts',(SELECT count(*) FROM teams_drafts)),
 ('follows',(SELECT count(*) FROM teams_thread_follows)),
 ('chat_favorites',(SELECT count(*) FROM chat_favorites)),
 ('chat_drafts',(SELECT count(*) FROM chat_drafts)),
 ('chat_follow_overrides',(SELECT count(*) FROM chat_follow_overrides)),
 ('conversation_star_opt_outs',(SELECT count(*) FROM conversation_star_opt_outs)),
 ('inbox_conversation_done',(SELECT count(*) FROM inbox_conversation_done)),
 ('message_stars',(SELECT count(*) FROM message_stars));
-- A star or citation whose message was deleted (or is missing) has nothing to point at: it is dropped and counted.
UPDATE teams_127_counts SET orphans=(SELECT count(*) FROM teams_stars s LEFT JOIN teams_messages m USING(account_key,conversation,message)
 WHERE m.payload IS NULL) WHERE name='stars';
UPDATE teams_127_counts SET orphans=(SELECT count(*) FROM teams_citations t LEFT JOIN teams_messages m USING(account_key,conversation,message)
 WHERE m.payload IS NULL) WHERE name='citations';
UPDATE teams_127_counts SET orphans=(SELECT count(*) FROM teams_priority_answers p WHERE p.record_id IN
 (SELECT t.record_id FROM teams_citations t LEFT JOIN teams_messages m USING(account_key,conversation,message) WHERE m.payload IS NULL))
 WHERE name='priority_answers';
UPDATE teams_127_counts SET orphans=(SELECT count(*) FROM teams_priority_decision_cache p WHERE p.record_id IN
 (SELECT t.record_id FROM teams_citations t LEFT JOIN teams_messages m USING(account_key,conversation,message) WHERE m.payload IS NULL))
 WHERE name='priority_cache';

-- Objects that name the old tables go first, so the renames below see a consistent schema.
DROP VIEW teams_visible_citations;
DROP TRIGGER teams_priority_text_update;

-- Accounts: one `teams` source account and connection per Microsoft account with any Teams row.
CREATE TEMP TABLE teams_127_accounts(account_key TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE);
INSERT INTO teams_127_accounts(account_key,id)
 SELECT account_key,lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'
  ||substr('89ab',1+(abs(random())%4),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))
 FROM (SELECT account_key FROM teams_account_state UNION SELECT account_key FROM teams_conversations
  UNION SELECT account_key FROM teams_checkpoints UNION SELECT account_key FROM teams_attempts UNION SELECT account_key FROM teams_import_settings);
INSERT INTO source_accounts(id,source,account_key,label)
 SELECT a.id,'teams',a.account_key,(SELECT m.address FROM microsoft_accounts m WHERE m.account_key=a.account_key) FROM teams_127_accounts a;
INSERT INTO source_connections(account_id,enabled,generation,connection_operation_id)
 SELECT a.id,coalesce(s.enabled,0),coalesce(s.generation,0),
  lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'
  ||substr('89ab',1+(abs(random())%4),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6)))
 FROM teams_127_accounts a LEFT JOIN teams_account_state s USING(account_key);
-- Before this migration, Teams visibility used the kind the user set on the Outlook Mail account of the same Microsoft
-- account. The Teams account gets that kind as its own choice, so it keeps the same visibility in each mode, also when
-- the Outlook Mail account goes later.
INSERT INTO account_mode_kinds(account_id,kind,updated_at)
 SELECT a.id,k.kind,k.updated_at FROM teams_127_accounts a
 JOIN source_accounts o ON o.account_key=a.account_key AND o.source='outlook-mail'
 JOIN account_mode_kinds k ON k.account_id=o.id;

-- The Teams import phase, last success and error have no shared column; enabled and generation now live in
-- source_connections.
CREATE TABLE teams_account_state_new (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 phase TEXT NOT NULL CHECK(phase IN ('off','importing','complete','paused','interrupted','reconnect-needed','disconnected-retained')),
 last_success_at INTEGER,
 error_code TEXT
) STRICT;
INSERT INTO teams_account_state_new SELECT a.id,s.phase,s.last_success_at,s.error_code
 FROM teams_account_state s JOIN teams_127_accounts a USING(account_key);

CREATE TABLE teams_conversations_new (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 conversation TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('direct','group','meeting','channel')),
 team_id TEXT,
 name TEXT NOT NULL,
 accessible INTEGER NOT NULL CHECK(accessible IN (0,1)),
 PRIMARY KEY(account_id,conversation)
) STRICT;
INSERT INTO teams_conversations_new SELECT a.id,c.conversation,c.kind,c.team_id,c.name,c.accessible
 FROM teams_conversations c JOIN teams_127_accounts a USING(account_key);

-- Messages: one source record each, live when the payload is present and deleted when it is null. A message whose
-- conversation is missing is not copied, so the verdict refuses the profile.
CREATE TEMP TABLE teams_127_messages AS
 SELECT a.id account_id,m.conversation,m.message,m.parent,m.sent_at,m.revision,
  lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'
  ||substr('89ab',1+(abs(random())%4),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))) record_id,
  teams127_message(m.payload,m.conversation,c.kind,c.team_id,c.name) built
 FROM teams_messages m JOIN teams_conversations c USING(account_key,conversation) JOIN teams_127_accounts a USING(account_key);
INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
 SELECT record_id,account_id,'message:'||json_array(conversation,message),'teams',1,coalesce(built->>'$.inputHash',''),
  coalesce(built->>'$.normalizationVersion',0),coalesce(built->>'$.payloadHash',''),CASE WHEN built IS NULL THEN 'deleted' ELSE 'live' END
 FROM teams_127_messages;

CREATE TABLE teams_messages_new (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 conversation TEXT NOT NULL,
 message TEXT NOT NULL,
 parent TEXT,
 timestamp INTEGER NOT NULL,
 revision INTEGER NOT NULL,
 direction TEXT NOT NULL CHECK(direction IN ('incoming','outgoing')),
 mentions_self INTEGER NOT NULL CHECK(mentions_self IN (0,1)),
 context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
 normalized_title TEXT,
 normalized_body TEXT NOT NULL,
 normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 payload TEXT CHECK(payload IS NULL OR json_valid(payload)),
 UNIQUE(account_id,conversation,message),
 FOREIGN KEY(account_id,conversation) REFERENCES teams_conversations(account_id,conversation) ON DELETE CASCADE
) STRICT;
INSERT INTO teams_messages_new
 SELECT record_id,account_id,conversation,message,parent,sent_at,revision,coalesce(built->>'$.direction','incoming'),
  coalesce(built->>'$.mentionsSelf',0),'work',built->>'$.title',coalesce(built->>'$.body',''),coalesce(built->>'$.preview',''),
  coalesce(built->>'$.status','source-empty'),built->'$.payload'
 FROM teams_127_messages;

-- Every projection target re-reads the new live records, as source ingestion queues them.
INSERT OR IGNORE INTO source_projection_work(id,record_id,revision,action,connection_generation,target_id,index_generation,recipe)
 SELECT lower(hex(randomblob(16))),m.record_id,1,'upsert',c.generation,t.id,t.index_generation,t.recipe
 FROM teams_127_messages m JOIN source_connections c ON c.account_id=m.account_id CROSS JOIN source_projection_targets t
 WHERE m.built IS NOT NULL;
UPDATE source_projection_targets SET phase='draining'
 WHERE phase='ready' AND EXISTS(SELECT 1 FROM teams_127_messages WHERE built IS NOT NULL);

-- Citation IDs that Ask handed out keep naming the same message, now through its record.
CREATE TABLE teams_citations_new (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 citation_id TEXT NOT NULL UNIQUE
) STRICT;
INSERT INTO teams_citations_new(record_id,citation_id)
 SELECT m.record_id,t.record_id FROM teams_citations t JOIN teams_127_accounts a USING(account_key)
 JOIN teams_127_messages m ON m.account_id=a.id AND m.conversation=t.conversation AND m.message=t.message
 WHERE m.built IS NOT NULL ORDER BY t.rowid;

-- Teams priority answers stay keyed by citation ID: they carry a budget and the Teams mode revision, which
-- inbox_priority_answers cannot hold (see docs/migrations.md).
CREATE TABLE teams_priority_answers_new (
 record_id TEXT NOT NULL REFERENCES teams_citations(citation_id) ON DELETE CASCADE,
 priority_id TEXT NOT NULL REFERENCES inbox_priorities(id) ON DELETE CASCADE,
 probability REAL NOT NULL CHECK(probability BETWEEN 0 AND 1),
 answered_at INTEGER NOT NULL,
 mode_revision INTEGER NOT NULL,
 evidence_signature TEXT NOT NULL,
 budget INTEGER NOT NULL,
 PRIMARY KEY(record_id,priority_id)
) STRICT, WITHOUT ROWID;
INSERT INTO teams_priority_answers_new SELECT * FROM teams_priority_answers
 WHERE record_id IN (SELECT citation_id FROM teams_citations_new);
CREATE TABLE teams_priority_decision_cache_new (
 record_id TEXT PRIMARY KEY REFERENCES teams_citations(citation_id) ON DELETE CASCADE,
 input_key TEXT NOT NULL,
 scores_json TEXT NOT NULL CHECK(json_valid(scores_json))
) STRICT;
INSERT INTO teams_priority_decision_cache_new SELECT * FROM teams_priority_decision_cache
 WHERE record_id IN (SELECT citation_id FROM teams_citations_new);

-- Teams tables that hold facts no shared table models: re-keyed from account_key to account_id.
CREATE TABLE teams_members_new (
 account_id TEXT NOT NULL,
 conversation TEXT NOT NULL,
 member TEXT NOT NULL,
 name TEXT NOT NULL,
 PRIMARY KEY(account_id,conversation,member),
 FOREIGN KEY(account_id,conversation) REFERENCES teams_conversations(account_id,conversation) ON DELETE CASCADE
) STRICT;
INSERT INTO teams_members_new SELECT a.id,m.conversation,m.member,m.name FROM teams_members m JOIN teams_127_accounts a USING(account_key);
CREATE TABLE teams_checkpoints_new (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 stream TEXT NOT NULL,
 cursor TEXT NOT NULL,
 PRIMARY KEY(account_id,stream)
) STRICT;
INSERT INTO teams_checkpoints_new SELECT a.id,c.stream,c.cursor FROM teams_checkpoints c JOIN teams_127_accounts a USING(account_key);
-- Attempts keep their state and proof: an uncertain send stays uncertain and nothing is sent again.
CREATE TABLE teams_attempts_new (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 id TEXT NOT NULL,
 operation TEXT NOT NULL,
 digest TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','confirmed','refused')),
 updated_at INTEGER NOT NULL,
 proof TEXT CHECK(proof IS NULL OR json_valid(proof)),
 PRIMARY KEY(account_id,id)
) STRICT;
INSERT INTO teams_attempts_new SELECT a.id,t.id,t.operation,t.digest,t.state,t.updated_at,t.proof
 FROM teams_attempts t JOIN teams_127_accounts a USING(account_key);
CREATE TABLE teams_import_settings_new (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 window_days INTEGER NOT NULL CHECK(window_days IN (90,180,365,730))
) STRICT;
INSERT INTO teams_import_settings_new SELECT a.id,s.window_days FROM teams_import_settings s JOIN teams_127_accounts a USING(account_key);
CREATE TABLE teams_import_choices_new (
 account_id TEXT NOT NULL,
 conversation TEXT NOT NULL,
 PRIMARY KEY(account_id,conversation),
 FOREIGN KEY(account_id,conversation) REFERENCES teams_conversations(account_id,conversation) ON DELETE CASCADE
) STRICT;
INSERT INTO teams_import_choices_new SELECT a.id,c.conversation FROM teams_import_choices c JOIN teams_127_accounts a USING(account_key);
-- Private channel evidence comes from the provider, never a label or roster.
CREATE TABLE teams_private_channels_new (
 account_id TEXT NOT NULL,
 conversation TEXT NOT NULL,
 PRIMARY KEY(account_id,conversation),
 FOREIGN KEY(account_id,conversation) REFERENCES teams_conversations(account_id,conversation) ON DELETE CASCADE
) STRICT;
INSERT INTO teams_private_channels_new SELECT a.id,p.conversation FROM teams_private_channels p JOIN teams_127_accounts a USING(account_key);
CREATE TABLE teams_verified_emails_new (
 account_id TEXT NOT NULL,
 conversation TEXT NOT NULL,
 member TEXT NOT NULL,
 email TEXT NOT NULL CHECK(length(email)>0),
 PRIMARY KEY(account_id,conversation,member),
 FOREIGN KEY(account_id,conversation,member) REFERENCES teams_members(account_id,conversation,member) ON DELETE CASCADE
) STRICT;
INSERT INTO teams_verified_emails_new SELECT a.id,v.conversation,v.member,v.email FROM teams_verified_emails v JOIN teams_127_accounts a USING(account_key);
CREATE TABLE teams_conversation_attention_new (
 account_id TEXT NOT NULL,
 conversation TEXT NOT NULL,
 attention TEXT NOT NULL CHECK(attention IN ('always','priorities','never')),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,conversation),
 FOREIGN KEY(account_id,conversation) REFERENCES teams_conversations(account_id,conversation) ON DELETE CASCADE
) STRICT;
INSERT INTO teams_conversation_attention_new SELECT a.id,t.conversation,t.attention,t.updated_at
 FROM teams_conversation_attention t JOIN teams_127_accounts a USING(account_key);

-- Shared local-state tables: rebuilt with `teams` in their source checks. Other sources' rows are copied unchanged.
CREATE TABLE chat_favorites_new (
 id TEXT PRIMARY KEY, target_key TEXT NOT NULL UNIQUE,
 kind TEXT NOT NULL CHECK(kind IN ('conversation','contact','search')),
 account_id TEXT REFERENCES source_accounts(id) ON DELETE CASCADE,
 source TEXT CHECK(source IN ('slack','whatsapp','imessage','teams')),
 conversation_id TEXT, contact_id TEXT, query TEXT, created_at INTEGER NOT NULL, search_contact_id TEXT,
 CHECK ((kind='conversation' AND account_id IS NOT NULL AND source IS NOT NULL AND conversation_id IS NOT NULL AND contact_id IS NULL AND query IS NULL)
 OR (kind='contact' AND account_id IS NULL AND source IS NULL AND conversation_id IS NULL AND contact_id IS NOT NULL AND query IS NULL)
 OR (kind='search' AND account_id IS NULL AND source IS NULL AND conversation_id IS NULL AND contact_id IS NULL AND query IS NOT NULL))
);
INSERT INTO chat_favorites_new(id,target_key,kind,account_id,source,conversation_id,contact_id,query,created_at,search_contact_id)
 SELECT id,target_key,kind,account_id,source,conversation_id,contact_id,query,created_at,search_contact_id FROM chat_favorites;
INSERT INTO chat_favorites_new(id,target_key,kind,account_id,source,conversation_id,contact_id,query,created_at,search_contact_id)
 SELECT lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'
  ||substr('89ab',1+(abs(random())%4),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))),
  json_array('conversation','teams',a.id,f.conversation),'conversation',a.id,'teams',f.conversation,NULL,NULL,f.created_at,NULL
 FROM teams_favorites f JOIN teams_127_accounts a USING(account_key);

CREATE TABLE chat_drafts_new (
 id TEXT PRIMARY KEY,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 source TEXT NOT NULL CHECK(source IN ('slack','whatsapp','imessage','teams')),
 conversation_id TEXT, parent_id TEXT, body TEXT NOT NULL DEFAULT '',
 revision INTEGER NOT NULL CHECK(revision>0), generation INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 CHECK(parent_id IS NULL OR conversation_id IS NOT NULL)
);
INSERT INTO chat_drafts_new(id,account_id,source,conversation_id,parent_id,body,revision,generation,created_at,updated_at)
 SELECT id,account_id,source,conversation_id,parent_id,body,revision,generation,created_at,updated_at FROM chat_drafts;
-- A Teams draft keeps its body and version (now its revision). A cleared draft stays, so a delayed save cannot
-- recreate it. Teams kept no creation time, so the draft's last update stands for it.
INSERT INTO chat_drafts_new(id,account_id,source,conversation_id,parent_id,body,revision,generation,created_at,updated_at)
 SELECT lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-'
  ||substr('89ab',1+(abs(random())%4),1)||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))),
  a.id,'teams',d.conversation,nullif(d.root,''),d.body,max(d.version,1),0,d.updated_at,d.updated_at
 FROM teams_drafts d JOIN teams_127_accounts a USING(account_key);

CREATE TABLE chat_follow_overrides_new (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 source TEXT NOT NULL CHECK(source IN ('slack','imessage','teams')),
 conversation_id TEXT NOT NULL, parent_id TEXT NOT NULL,
 followed INTEGER NOT NULL CHECK(followed IN (0,1)), updated_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,conversation_id,parent_id)
);
INSERT INTO chat_follow_overrides_new SELECT account_id,source,conversation_id,parent_id,followed,updated_at FROM chat_follow_overrides;
-- A Teams follow or unfollow keeps its choice; the time it was made becomes its update time.
INSERT INTO chat_follow_overrides_new SELECT a.id,'teams',f.conversation,f.root,f.followed,f.created_at
 FROM teams_thread_follows f JOIN teams_127_accounts a USING(account_key);

CREATE TABLE conversation_star_opt_outs_new (
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('slack','teams')),
  conversation_id TEXT NOT NULL,
  chosen_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, source, conversation_id)
) WITHOUT ROWID;
INSERT INTO conversation_star_opt_outs_new SELECT account_id,source,conversation_id,chosen_at FROM conversation_star_opt_outs;

CREATE TABLE inbox_conversation_done_new (
 source TEXT NOT NULL CHECK(source IN ('gmail','apple-mail','outlook-mail','slack','imessage','whatsapp','teams')),
 account_key TEXT NOT NULL CHECK(length(account_key)>0),
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('native','record')),
 native_conversation_id TEXT NOT NULL CHECK(length(native_conversation_id)>0),
 done_through INTEGER NOT NULL,
 updated_at INTEGER NOT NULL, previous_done_through INTEGER NULL, previous_updated_at INTEGER NULL,
 PRIMARY KEY(source,account_key,identity_kind,native_conversation_id)
) WITHOUT ROWID;
INSERT INTO inbox_conversation_done_new SELECT source,account_key,identity_kind,native_conversation_id,done_through,updated_at,
 previous_done_through,previous_updated_at FROM inbox_conversation_done;

-- A Teams star becomes a Brief-only message star on its record. A star on a deleted message is dropped (counted).
INSERT INTO message_stars(record_id,account_id,source,starred,revision,sync,updated_at)
 SELECT m.record_id,m.account_id,'teams',1,1,'local',s.created_at FROM teams_stars s JOIN teams_127_accounts a USING(account_key)
 JOIN teams_127_messages m ON m.account_id=a.id AND m.conversation=s.conversation AND m.message=s.message
 WHERE m.built IS NOT NULL;

-- Replace the old tables.
DROP TABLE teams_priority_answers;
DROP TABLE teams_priority_decision_cache;
DROP TABLE teams_citations;
DROP TABLE teams_stars;
DROP TABLE teams_favorites;
DROP TABLE teams_drafts;
DROP TABLE teams_thread_follows;
DROP TABLE teams_verified_emails;
DROP TABLE teams_conversation_attention;
DROP TABLE teams_private_channels;
DROP TABLE teams_import_choices;
DROP TABLE teams_import_settings;
DROP TABLE teams_attempts;
DROP TABLE teams_checkpoints;
DROP TABLE teams_members;
DROP TABLE teams_messages;
DROP TABLE teams_conversations;
DROP TABLE teams_account_state;
DROP TABLE chat_favorites;
DROP TABLE chat_drafts;
DROP TABLE chat_follow_overrides;
DROP TABLE conversation_star_opt_outs;
DROP TABLE inbox_conversation_done;
ALTER TABLE teams_account_state_new RENAME TO teams_account_state;
ALTER TABLE teams_conversations_new RENAME TO teams_conversations;
ALTER TABLE teams_messages_new RENAME TO teams_messages;
ALTER TABLE teams_citations_new RENAME TO teams_citations;
ALTER TABLE teams_priority_answers_new RENAME TO teams_priority_answers;
ALTER TABLE teams_priority_decision_cache_new RENAME TO teams_priority_decision_cache;
ALTER TABLE teams_members_new RENAME TO teams_members;
ALTER TABLE teams_checkpoints_new RENAME TO teams_checkpoints;
ALTER TABLE teams_attempts_new RENAME TO teams_attempts;
ALTER TABLE teams_import_settings_new RENAME TO teams_import_settings;
ALTER TABLE teams_import_choices_new RENAME TO teams_import_choices;
ALTER TABLE teams_private_channels_new RENAME TO teams_private_channels;
ALTER TABLE teams_verified_emails_new RENAME TO teams_verified_emails;
ALTER TABLE teams_conversation_attention_new RENAME TO teams_conversation_attention;
ALTER TABLE chat_favorites_new RENAME TO chat_favorites;
ALTER TABLE chat_drafts_new RENAME TO chat_drafts;
ALTER TABLE chat_follow_overrides_new RENAME TO chat_follow_overrides;
ALTER TABLE conversation_star_opt_outs_new RENAME TO conversation_star_opt_outs;
ALTER TABLE inbox_conversation_done_new RENAME TO inbox_conversation_done;

-- Indexes.
CREATE INDEX teams_chat_history ON teams_messages(account_id,conversation,timestamp DESC,record_id DESC);
CREATE INDEX teams_history ON teams_messages(account_id,conversation,timestamp,message);
CREATE INDEX teams_thread ON teams_messages(account_id,conversation,parent,timestamp,message);
CREATE UNIQUE INDEX teams_pending ON teams_attempts(account_id,digest) WHERE state='pending';
CREATE INDEX teams_priority_answers_priority ON teams_priority_answers(priority_id);
CREATE INDEX chat_favorites_account ON chat_favorites(account_id);
CREATE INDEX chat_favorites_contact ON chat_favorites(contact_id) WHERE kind='contact';
CREATE INDEX chat_drafts_account ON chat_drafts(account_id);
CREATE UNIQUE INDEX chat_drafts_target ON chat_drafts(account_id,conversation_id,coalesce(parent_id,'')) WHERE conversation_id IS NOT NULL;
CREATE INDEX chat_drafts_updated ON chat_drafts(updated_at DESC,id DESC);

-- Shared triggers, as migrations 062, 067, 083, 092 and 097 wrote them.
CREATE TRIGGER inbox_attention_favorite_insert AFTER INSERT ON chat_favorites WHEN new.kind='contact' BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_favorite_delete AFTER DELETE ON chat_favorites WHEN old.kind='contact' BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER inbox_attention_favorite_update AFTER UPDATE ON chat_favorites WHEN old.kind='contact' OR new.kind='contact' BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER star_generation_chat_favorites_insert AFTER INSERT ON chat_favorites WHEN new.kind='conversation' BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_chat_favorites_update AFTER UPDATE ON chat_favorites WHEN old.kind='conversation' OR new.kind='conversation' BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE new.account_id IS NOT old.account_id AND EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_chat_favorites_delete AFTER DELETE ON chat_favorites WHEN old.kind='conversation' BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_conversation_star_opt_outs_insert AFTER INSERT ON conversation_star_opt_outs BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_conversation_star_opt_outs_update AFTER UPDATE ON conversation_star_opt_outs BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT new.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=new.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER star_generation_conversation_star_opt_outs_delete AFTER DELETE ON conversation_star_opt_outs BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision) SELECT old.account_id,1 WHERE EXISTS(SELECT 1 FROM source_accounts WHERE id=old.account_id)
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER inbox_conversation_done_insert AFTER INSERT ON inbox_conversation_done BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision)
 SELECT id,1 FROM source_accounts WHERE source=new.source AND account_key=new.account_key
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER inbox_conversation_done_update AFTER UPDATE ON inbox_conversation_done BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision)
 SELECT id,1 FROM source_accounts WHERE source=new.source AND account_key=new.account_key
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;
CREATE TRIGGER inbox_conversation_done_delete AFTER DELETE ON inbox_conversation_done BEGIN
 INSERT INTO inbox_attention_accounts(account_id,revision)
 SELECT id,1 FROM source_accounts WHERE source=old.source AND account_key=old.account_key
 ON CONFLICT(account_id) DO UPDATE SET revision=revision+1;
END;

-- Each saved revision of a live message gets an opaque citation ID. A stale link never selects a later edit.
CREATE TRIGGER teams_cite_insert AFTER INSERT ON teams_messages WHEN NEW.payload IS NOT NULL BEGIN
 INSERT INTO teams_citations(record_id,citation_id) VALUES(NEW.record_id,'teams:'||lower(hex(randomblob(16))));
END;
CREATE TRIGGER teams_cite_update AFTER UPDATE ON teams_messages WHEN NEW.revision<>OLD.revision OR NEW.payload IS NOT OLD.payload BEGIN
 DELETE FROM teams_citations WHERE record_id=NEW.record_id;
 INSERT INTO teams_citations(record_id,citation_id) SELECT NEW.record_id,'teams:'||lower(hex(randomblob(16))) WHERE NEW.payload IS NOT NULL;
END;
-- A changed earlier turn can change the meaning of every later target in its conversation.
CREATE TRIGGER teams_priority_message_insert AFTER INSERT ON teams_messages BEGIN
 DELETE FROM teams_priority_decision_cache WHERE record_id IN (SELECT t.citation_id FROM teams_citations t JOIN teams_messages m
  ON m.record_id=t.record_id WHERE m.account_id=NEW.account_id AND m.conversation=NEW.conversation);
 DELETE FROM teams_priority_answers WHERE record_id IN (SELECT t.citation_id FROM teams_citations t JOIN teams_messages m
  ON m.record_id=t.record_id WHERE m.account_id=NEW.account_id AND m.conversation=NEW.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_message_update AFTER UPDATE ON teams_messages BEGIN
 DELETE FROM teams_priority_decision_cache WHERE record_id IN (SELECT t.citation_id FROM teams_citations t JOIN teams_messages m
  ON m.record_id=t.record_id WHERE m.account_id=NEW.account_id AND m.conversation=NEW.conversation);
 DELETE FROM teams_priority_answers WHERE record_id IN (SELECT t.citation_id FROM teams_citations t JOIN teams_messages m
  ON m.record_id=t.record_id WHERE m.account_id=NEW.account_id AND m.conversation=NEW.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_message_delete AFTER DELETE ON teams_messages BEGIN
 DELETE FROM teams_priority_decision_cache WHERE record_id IN (SELECT t.citation_id FROM teams_citations t JOIN teams_messages m
  ON m.record_id=t.record_id WHERE m.account_id=OLD.account_id AND m.conversation=OLD.conversation);
 DELETE FROM teams_priority_answers WHERE record_id IN (SELECT t.citation_id FROM teams_citations t JOIN teams_messages m
  ON m.record_id=t.record_id WHERE m.account_id=OLD.account_id AND m.conversation=OLD.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_citation_delete BEFORE DELETE ON teams_citations
 WHEN EXISTS(SELECT 1 FROM teams_priority_answers WHERE record_id=OLD.citation_id) BEGIN
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER teams_priority_attention_insert AFTER INSERT ON teams_conversation_attention BEGIN
 DELETE FROM teams_priority_answers WHERE record_id IN (SELECT t.citation_id FROM teams_citations t JOIN teams_messages m
  ON m.record_id=t.record_id WHERE m.account_id=NEW.account_id AND m.conversation=NEW.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_attention_update AFTER UPDATE ON teams_conversation_attention BEGIN
 DELETE FROM teams_priority_answers WHERE record_id IN (SELECT t.citation_id FROM teams_citations t JOIN teams_messages m
  ON m.record_id=t.record_id WHERE m.account_id=NEW.account_id AND m.conversation=NEW.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_attention_delete AFTER DELETE ON teams_conversation_attention BEGIN
 DELETE FROM teams_priority_answers WHERE record_id IN (SELECT t.citation_id FROM teams_citations t JOIN teams_messages m
  ON m.record_id=t.record_id WHERE m.account_id=OLD.account_id AND m.conversation=OLD.conversation);
 UPDATE inbox_attention_policy SET revision=revision+1 WHERE id=1 AND changes()>0;
END;
CREATE TRIGGER teams_priority_text_update AFTER UPDATE OF text ON inbox_priorities
 WHEN NEW.text IS NOT OLD.text BEGIN
 DELETE FROM teams_priority_decision_cache WHERE record_id IN
  (SELECT record_id FROM teams_priority_answers WHERE priority_id=NEW.id);
 DELETE FROM teams_priority_answers WHERE priority_id=NEW.id;
END;

-- The citations Ask may read: a live record of a work account whose session is connected or whose Teams data the
-- user kept after Disconnect, in an accessible conversation, under the account mode. The mode reads the Teams
-- account's kind, else the kind the user gave the Outlook Mail account of the same Microsoft account, else work. This
-- is the rule of accountKinds (src/db/accountMode.ts): an account with no kind of its own takes the one kind chosen in
-- its brand group, and Outlook Mail is the only other member of a Microsoft group. Keep the two reads equal.
CREATE VIEW teams_visible_citations AS
 SELECT t.citation_id record_id,t.record_id source_record_id,s.account_key,m.account_id,m.conversation,m.message,
  m.revision,m.parent,m.payload,m.timestamp sent_at,c.name
 FROM teams_citations t JOIN teams_messages m ON m.record_id=t.record_id
 JOIN source_records r ON r.id=t.record_id AND r.state='live'
 JOIN teams_conversations c ON c.account_id=m.account_id AND c.conversation=m.conversation
 JOIN source_accounts s ON s.id=m.account_id
 JOIN microsoft_accounts a ON a.account_key=s.account_key
 LEFT JOIN browser_accounts b ON b.account_key=s.account_key AND b.provider='microsoft'
 LEFT JOIN teams_account_state st ON st.account_id=m.account_id
 LEFT JOIN account_mode_kinds k ON k.account_id=m.account_id
 LEFT JOIN source_accounts o ON o.account_key=s.account_key AND o.source='outlook-mail'
 LEFT JOIN account_mode_kinds ok ON ok.account_id=o.id
 LEFT JOIN account_mode_state f ON f.id=1
 WHERE a.account_type='work' AND (b.state='connected' OR st.phase='disconnected-retained') AND c.accessible=1
  AND m.payload IS NOT NULL
  AND (coalesce(f.mode,'all')='all' OR coalesce(k.kind,ok.kind,'work') IN ('both',f.mode));

-- Verdict: every count matches, apart from the counted orphans.
UPDATE teams_127_counts SET after=CASE name
 WHEN 'accounts' THEN (SELECT count(*) FROM source_accounts WHERE source='teams')
 WHEN 'account_state' THEN (SELECT count(*) FROM teams_account_state)
 WHEN 'conversations' THEN (SELECT count(*) FROM teams_conversations)
 WHEN 'messages' THEN (SELECT count(*) FROM source_records r JOIN teams_messages m ON m.record_id=r.id WHERE r.kind='teams')
 WHEN 'live_messages' THEN (SELECT count(*) FROM source_records WHERE kind='teams' AND state='live')
 WHEN 'members' THEN (SELECT count(*) FROM teams_members)
 WHEN 'checkpoints' THEN (SELECT count(*) FROM teams_checkpoints)
 WHEN 'attempts' THEN (SELECT count(*) FROM teams_attempts)
 WHEN 'pending_attempts' THEN (SELECT count(*) FROM teams_attempts WHERE state='pending')
 WHEN 'import_settings' THEN (SELECT count(*) FROM teams_import_settings)
 WHEN 'import_choices' THEN (SELECT count(*) FROM teams_import_choices)
 WHEN 'private_channels' THEN (SELECT count(*) FROM teams_private_channels)
 WHEN 'verified_emails' THEN (SELECT count(*) FROM teams_verified_emails)
 WHEN 'attention' THEN (SELECT count(*) FROM teams_conversation_attention)
 WHEN 'citations' THEN (SELECT count(*) FROM teams_citations)
 WHEN 'priority_answers' THEN (SELECT count(*) FROM teams_priority_answers)
 WHEN 'priority_cache' THEN (SELECT count(*) FROM teams_priority_decision_cache)
 WHEN 'favorites' THEN (SELECT count(*) FROM chat_favorites WHERE source='teams')
 WHEN 'stars' THEN (SELECT count(*) FROM message_stars WHERE source='teams')
 WHEN 'drafts' THEN (SELECT count(*) FROM chat_drafts WHERE source='teams')
 WHEN 'follows' THEN (SELECT count(*) FROM chat_follow_overrides WHERE source='teams')
 WHEN 'chat_favorites' THEN (SELECT count(*) FROM chat_favorites WHERE source IS NOT 'teams')
 WHEN 'chat_drafts' THEN (SELECT count(*) FROM chat_drafts WHERE source<>'teams')
 WHEN 'chat_follow_overrides' THEN (SELECT count(*) FROM chat_follow_overrides WHERE source<>'teams')
 WHEN 'conversation_star_opt_outs' THEN (SELECT count(*) FROM conversation_star_opt_outs)
 WHEN 'inbox_conversation_done' THEN (SELECT count(*) FROM inbox_conversation_done)
 WHEN 'message_stars' THEN (SELECT count(*) FROM message_stars WHERE source<>'teams')
 END;
CREATE TEMP TABLE teams_127_verdict(failed INTEGER NOT NULL);
CREATE TEMP TRIGGER teams_127_refuse BEFORE INSERT ON teams_127_verdict WHEN NEW.failed>0 BEGIN
 SELECT RAISE(ABORT,'migration 127: Teams row counts differ; the profile stays on 126');
END;
INSERT INTO teams_127_verdict SELECT count(*) FROM teams_127_counts WHERE after IS NOT before-orphans;
DROP TABLE teams_127_verdict;
DROP TABLE teams_127_counts;
DROP TABLE teams_127_messages;
DROP TABLE teams_127_accounts;

INSERT INTO schema_migrations(version,applied_at) VALUES(127,unixepoch()*1000);
