-- complete-uat-ws05-search-drive D4 (REV-28): a confirmed loss of access to a Drive file the account does not own is
-- its own lifecycle state, `access-lost`, beside Deleted at source and Deleted from Brief. SQLite cannot widen a
-- CHECK in place, so source_record_lifecycle is rebuilt with every row and both indexes kept. No table references it
-- (driveAccessLostMigration.test.ts sweeps foreign_key_list), so no foreign-key suspension; its own reference to
-- source_record_versions is recreated. Drive files gain whether the account owns them (NULL until a check reports
-- it) and, for an explicit read of their text (D6), the text, its coverage, the provider revision it was read from
-- and when (all NULL: no read text). No precheck; no foreign-key suspension (neither rebuilt table is a parent).
CREATE TABLE source_record_lifecycle_085 (
  record_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  account_id TEXT,
  state TEXT NOT NULL CHECK(state IN ('current','deleted-at-source','access-lost','deleted-from-brief')),
  epoch INTEGER NOT NULL DEFAULT 0 CHECK(epoch>=0),
  current_version_id TEXT REFERENCES source_record_versions(id) ON DELETE SET NULL,
  deletion_reason TEXT,
  source_deleted_at INTEGER,
  observed_at INTEGER,
  purge_state TEXT NOT NULL DEFAULT 'none' CHECK(purge_state IN ('none','pending','failed','complete')),
  updated_at INTEGER NOT NULL,
  CHECK(state<>'current' OR deletion_reason IS NULL),
  CHECK((state='deleted-from-brief')=(purge_state<>'none'))
);
INSERT INTO source_record_lifecycle_085(record_id,source,account_id,state,epoch,current_version_id,deletion_reason,
  source_deleted_at,observed_at,purge_state,updated_at)
SELECT record_id,source,account_id,state,epoch,current_version_id,deletion_reason,source_deleted_at,observed_at,
  purge_state,updated_at FROM source_record_lifecycle;
DROP TABLE source_record_lifecycle;
ALTER TABLE source_record_lifecycle_085 RENAME TO source_record_lifecycle;
CREATE INDEX source_record_lifecycle_state ON source_record_lifecycle(state) WHERE state<>'current';
CREATE INDEX source_record_lifecycle_version ON source_record_lifecycle(current_version_id);

-- google_drive_files is rebuilt (its CHECKs held every body empty and not downloaded): a body is now allowed only as
-- an explicit read's text, bound to the provider revision it was read from. No table references it; its two indexes
-- are recreated.
CREATE TABLE google_drive_files_085 (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 native_key TEXT NOT NULL,
 file_id TEXT NOT NULL,
 title TEXT NOT NULL,
 mime_type TEXT NOT NULL,
 description TEXT,
 owner_names_json TEXT NOT NULL,
 owner_emails_json TEXT NOT NULL,
 parent_ids_json TEXT NOT NULL,
 parent_names_json TEXT NOT NULL,
 created_at INTEGER,
 modified_at INTEGER,
 size INTEGER CHECK(size IS NULL OR size >= 0),
 web_view_link TEXT,
 provider_revision TEXT,
 owned_by_me INTEGER CHECK(owned_by_me IN (0,1)),
 read_provider_revision TEXT,
 read_body TEXT,
 read_body_status TEXT CHECK(read_body_status IN ('ok','partial','source-empty')),
 read_at INTEGER,
 context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
 timestamp INTEGER,
 normalized_title TEXT,
 normalized_body TEXT NOT NULL,
 normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL CHECK(normalized_status IN ('not-downloaded','ok','partial','source-empty')),
 UNIQUE(account_id,native_key),
 CHECK(native_key=file_id),
 CHECK((read_provider_revision IS NULL) = (read_body IS NULL)),
 CHECK((read_provider_revision IS NULL) = (read_body_status IS NULL)),
 CHECK(read_provider_revision IS NOT NULL OR (normalized_body='' AND normalized_status='not-downloaded'))
);
INSERT INTO google_drive_files_085(record_id,account_id,native_key,file_id,title,mime_type,description,owner_names_json,
  owner_emails_json,parent_ids_json,parent_names_json,created_at,modified_at,size,web_view_link,provider_revision,
  context,timestamp,normalized_title,normalized_body,normalized_preview,normalized_status)
SELECT record_id,account_id,native_key,file_id,title,mime_type,description,owner_names_json,owner_emails_json,
  parent_ids_json,parent_names_json,created_at,modified_at,size,web_view_link,provider_revision,context,timestamp,
  normalized_title,normalized_body,normalized_preview,normalized_status FROM google_drive_files;
DROP TABLE google_drive_files;
ALTER TABLE google_drive_files_085 RENAME TO google_drive_files;
CREATE INDEX google_drive_files_account_time ON google_drive_files(account_id,coalesce(timestamp,-8640000000000001) DESC,record_id DESC);
CREATE INDEX google_drive_files_account_file ON google_drive_files(account_id,file_id);

INSERT INTO schema_migrations(version,applied_at) VALUES(85,unixepoch()*1000);
