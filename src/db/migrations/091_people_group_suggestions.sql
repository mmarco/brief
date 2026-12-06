-- refresh-people-and-suggest-groups (D2, D5-D9). Durable AI-assisted Group suggestions and Group presentation.
-- Additive: new tables and triggers only, foreign keys on, no precheck. Existing Contact favorites, Group names,
-- ranks, levels, member anchors, imported memberships and personal overrides are not touched.

-- 1. Brief-local Group presentation (D2). A missing row means unpinned and unarchived. A pin never favorites the
-- members and never changes attention. Archive is for local Groups only: imported Groups are always secondary.
CREATE TABLE contact_group_presentation_local (
 group_id TEXT PRIMARY KEY REFERENCES contact_groups(id) ON DELETE CASCADE,
 favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1)),
 archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
 updated_at INTEGER NOT NULL
) WITHOUT ROWID;
-- Keyed like contact_imported_group_settings, so a pin survives a reconnect of the same account.
CREATE TABLE contact_group_presentation_imported (
 source TEXT NOT NULL CHECK(source IN ('apple-contacts','google-contacts')),
 account_key TEXT NOT NULL CHECK(length(account_key)>0),
 native_group_id TEXT NOT NULL CHECK(length(native_group_id)>0),
 favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1)),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(source,account_key,native_group_id)
) WITHOUT ROWID;

-- 2. Analysis runs (D5). Starts are kept so relaunch, toggles and prompt edits cannot bypass the automatic budget.
-- No prompt text, message text, model output or key is stored. coverage_json holds counts and the window only.
CREATE TABLE contact_group_suggestion_runs (
 id TEXT PRIMARY KEY,
 trigger TEXT NOT NULL CHECK(trigger IN ('automatic','retry')),
 state TEXT NOT NULL CHECK(state IN ('queued','running','succeeded','failed','cancelled','interrupted')),
 prompt_hash TEXT NOT NULL,
 prompt_revision INTEGER NOT NULL CHECK(prompt_revision>=0),
 route TEXT NOT NULL,
 settings_generation INTEGER NOT NULL,
 input_fingerprint TEXT,
 coverage_json TEXT,
 failure TEXT,
 created_at INTEGER NOT NULL,
 started_at INTEGER,
 finished_at INTEGER
);
CREATE INDEX contact_group_suggestion_runs_started ON contact_group_suggestion_runs(trigger,started_at);
CREATE INDEX contact_group_suggestion_runs_state ON contact_group_suggestion_runs(state,created_at);
-- The record versions a run selected: references only, never text.
CREATE TABLE contact_group_suggestion_run_inputs (
 run_id TEXT NOT NULL REFERENCES contact_group_suggestion_runs(id) ON DELETE CASCADE,
 record_id TEXT NOT NULL,
 revision INTEGER NOT NULL,
 PRIMARY KEY(run_id,record_id)
) WITHOUT ROWID;
CREATE INDEX contact_group_suggestion_run_inputs_record ON contact_group_suggestion_run_inputs(record_id);

-- 3. Suggestions (D7): separate from saved Groups. reason is NULL once its evidence is removed.
CREATE TABLE contact_group_suggestions (
 id TEXT PRIMARY KEY,
 run_id TEXT NOT NULL REFERENCES contact_group_suggestion_runs(id),
 name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 60),
 reason TEXT,
 prompt_hash TEXT NOT NULL,
 prompt_revision INTEGER NOT NULL CHECK(prompt_revision>=0),
 fingerprint TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','dismissed','accepted')),
 evidence_state TEXT NOT NULL DEFAULT 'available' CHECK(evidence_state IN ('available','unavailable')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 coverage_json TEXT NOT NULL,
 accepted_group_id TEXT REFERENCES contact_groups(id) ON DELETE SET NULL,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
);
CREATE INDEX contact_group_suggestions_state ON contact_group_suggestions(state,created_at,id);
CREATE INDEX contact_group_suggestions_fingerprint ON contact_group_suggestions(fingerprint);
-- The model's original members, as resolved Contact IDs.
CREATE TABLE contact_group_suggestion_members (
 suggestion_id TEXT NOT NULL REFERENCES contact_group_suggestions(id) ON DELETE CASCADE,
 contact_id TEXT NOT NULL,
 position INTEGER NOT NULL,
 PRIMARY KEY(suggestion_id,contact_id)
) WITHOUT ROWID;
-- Cited records: references only, never another copy of their text.
CREATE TABLE contact_group_suggestion_evidence (
 suggestion_id TEXT NOT NULL REFERENCES contact_group_suggestions(id) ON DELETE CASCADE,
 record_id TEXT NOT NULL,
 revision INTEGER NOT NULL,
 position INTEGER NOT NULL,
 PRIMARY KEY(suggestion_id,record_id)
) WITHOUT ROWID;
CREATE INDEX contact_group_suggestion_evidence_record ON contact_group_suggestion_evidence(record_id);
-- Prompt hash, folded name and sorted original members. New evidence alone never revives a dismissal.
CREATE TABLE contact_group_suggestion_dismissals (
 fingerprint TEXT PRIMARY KEY,
 dismissed_at INTEGER NOT NULL
) WITHOUT ROWID;

-- 4. Review drafts (D7): the user's edits, never overwritten by a later run.
CREATE TABLE contact_group_suggestion_drafts (
 suggestion_id TEXT PRIMARY KEY REFERENCES contact_group_suggestions(id) ON DELETE CASCADE,
 name TEXT NOT NULL,
 level TEXT NOT NULL DEFAULT 'usual' CHECK(level IN ('forward','usual','quiet')),
 revision INTEGER NOT NULL CHECK(revision>0),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE contact_group_suggestion_draft_members (
 suggestion_id TEXT NOT NULL REFERENCES contact_group_suggestion_drafts(suggestion_id) ON DELETE CASCADE,
 contact_id TEXT NOT NULL,
 origin TEXT NOT NULL CHECK(origin IN ('suggested','added')),
 position INTEGER NOT NULL,
 PRIMARY KEY(suggestion_id,contact_id)
) WITHOUT ROWID;

-- 5. Acceptance receipts (D8): a repeated request ID returns the original Group.
CREATE TABLE contact_group_suggestion_receipts (
 request_id TEXT PRIMARY KEY CHECK(length(request_id)>0),
 suggestion_id TEXT NOT NULL,
 group_id TEXT NOT NULL,
 group_name TEXT NOT NULL,
 member_count INTEGER NOT NULL CHECK(member_count>0),
 level TEXT NOT NULL CHECK(level IN ('forward','usual','quiet')),
 created_at INTEGER NOT NULL
) WITHOUT ROWID;

-- 6. Removed evidence (D9). Purge, deletion at source and account removal scrub the generated reason of every linked
-- suggestion and drop the references in the same transaction, whichever owner removed the record. Drafts survive.
CREATE TRIGGER contact_group_suggestion_record_deleted AFTER DELETE ON source_records BEGIN
 UPDATE contact_group_suggestions SET reason=NULL,evidence_state='unavailable',revision=revision+1,
  updated_at=unixepoch()*1000
  WHERE id IN (SELECT suggestion_id FROM contact_group_suggestion_evidence WHERE record_id=old.id);
 DELETE FROM contact_group_suggestion_evidence WHERE record_id=old.id;
 DELETE FROM contact_group_suggestion_run_inputs WHERE record_id=old.id;
END;
CREATE TRIGGER contact_group_suggestion_record_tombstoned AFTER UPDATE OF state ON source_records
 WHEN new.state<>'live' BEGIN
 UPDATE contact_group_suggestions SET reason=NULL,evidence_state='unavailable',revision=revision+1,
  updated_at=unixepoch()*1000
  WHERE id IN (SELECT suggestion_id FROM contact_group_suggestion_evidence WHERE record_id=new.id);
 DELETE FROM contact_group_suggestion_evidence WHERE record_id=new.id;
 DELETE FROM contact_group_suggestion_run_inputs WHERE record_id=new.id;
END;
CREATE TRIGGER contact_group_suggestion_lifecycle_inserted AFTER INSERT ON source_record_lifecycle
 WHEN new.state<>'current' BEGIN
 UPDATE contact_group_suggestions SET reason=NULL,evidence_state='unavailable',revision=revision+1,
  updated_at=unixepoch()*1000
  WHERE id IN (SELECT suggestion_id FROM contact_group_suggestion_evidence WHERE record_id=new.record_id);
 DELETE FROM contact_group_suggestion_evidence WHERE record_id=new.record_id;
 DELETE FROM contact_group_suggestion_run_inputs WHERE record_id=new.record_id;
END;
CREATE TRIGGER contact_group_suggestion_lifecycle_updated AFTER UPDATE OF state ON source_record_lifecycle
 WHEN new.state<>'current' BEGIN
 UPDATE contact_group_suggestions SET reason=NULL,evidence_state='unavailable',revision=revision+1,
  updated_at=unixepoch()*1000
  WHERE id IN (SELECT suggestion_id FROM contact_group_suggestion_evidence WHERE record_id=new.record_id);
 DELETE FROM contact_group_suggestion_evidence WHERE record_id=new.record_id;
 DELETE FROM contact_group_suggestion_run_inputs WHERE record_id=new.record_id;
END;

INSERT INTO schema_migrations(version,applied_at) VALUES(91,unixepoch()*1000);
