-- 079: retained source records (retain-deleted-source-records, design Decisions 1 and 6).
--
-- Additive only: new tables, indexes and two derived search-index columns, no parent-table rebuild, no foreign-key
-- suspension, no precheck and no corpus scan. Existing records get no lifecycle
-- or version row here; a record without a lifecycle row reads as current at
-- epoch 0, and rows are created lazily by capture, deletion and purge. Bounded
-- conversion of existing evidence runs later in the backfill worker, at most 50
-- records per transaction (source_version_backfill_progress).
--
-- Ownership and foreign keys. A version, its lifecycle row and its purge job are
-- owned by a source RECORD ID, not by a source_records row or an account:
-- * record_id is deliberately NOT a foreign key to source_records. Upgraded Ask
--   evidence can name a historical record whose registry row or account no longer
--   exists (Decision 6), and it must still own its versions. A cascade from
--   source_accounts -> source_records would also silently erase retained history.
-- * Production never hard-deletes source_records: source and account deletion
--   tombstone the row (state 'deleted') and keep its opaque ID and native key.
--   Retained versions, representations and lifecycle rows are removed ONLY by
--   the explicit local purge owner (Delete from Brief, and account Delete through
--   the same owner), never by a cascade and never by absence.
-- * account_id is likewise a plain column (historical owner, NULL for unmapped
--   legacy evidence), never an account foreign key.
-- Internal ownership below a version does cascade: representations belong to a
-- version. Ask associations belong to chats, messages and tool calls (deleting a
-- chat removes associations, never versions), and keep their opaque record ID
-- when a purge removes the version they pointed at (SET NULL), so citations keep
-- their numbering and show Deleted from Brief.
--
-- No column here holds a credential or a renderer payload, and only
-- source_version_attachment_copies holds a filesystem path: the private
-- relative path of a Brief-owned copy under the source's own root, exactly as
-- the source's download table holds it. Suppressions hold only the source and a
-- digest of the canonical account key and native key (sourceIdentityDigest,
-- src/db/source/sourceLifecycle.ts).

-- Immutable acquired content. value_json is the repository's typed StoredSource
-- (payload + normalized) as canonical JSON (src/source/fingerprint.ts), under
-- codec_version; content_digest is its fingerprint, so an identical delivery adds
-- nothing. A legacy evidence version may hold no StoredSource (value_json NULL):
-- only its evidence representations survive, for its existing citations.
-- Provenance 'normalized' is the same acquired payload under a newer
-- normalization (no provider edit happened); it holds a StoredSource like
-- 'acquired'. 'sent-evidence' holds no StoredSource: it owns exactly what Ask sent
-- of the record at that source revision, captured at send time when no acquired
-- version of that revision exists (src/db/ask/sourceEvidence.ts). The legacy
-- provenances are the bounded upgrade's (Decision 6).
CREATE TABLE source_record_versions (
  id TEXT PRIMARY KEY,
  record_id TEXT NOT NULL,
  account_id TEXT,
  source TEXT NOT NULL,
  native_key TEXT,
  seq INTEGER NOT NULL CHECK(seq>0),
  source_revision INTEGER NOT NULL CHECK(source_revision>=0),
  provenance TEXT NOT NULL CHECK(provenance IN ('acquired','normalized','sent-evidence','legacy-historical','legacy-unverified')),
  codec_version INTEGER NOT NULL CHECK(codec_version>0),
  content_digest TEXT NOT NULL,
  value_json TEXT,
  captured_at INTEGER NOT NULL,
  UNIQUE(record_id,seq),
  CHECK(provenance NOT IN ('acquired','normalized') OR value_json IS NOT NULL)
);
CREATE INDEX source_record_versions_account ON source_record_versions(account_id,record_id);

-- Attachment ownership by version (design Decision 1): a Brief-owned copy that a
-- newer delivery replaced or dropped stays owned by the version that held it,
-- instead of being queued for removal, so a historical reader never gets newer
-- bytes and an older still-owned copy is never destroyed. The source's download
-- table keeps only the current copy. Only local purge (record or account)
-- journals these paths into the source's cleanup journal and removes the rows,
-- before it deletes the version (no cascade: a version cannot go first).
CREATE TABLE source_version_attachment_copies (
  version_id TEXT NOT NULL REFERENCES source_record_versions(id),
  record_id TEXT NOT NULL,
  source TEXT NOT NULL,
  account_id TEXT NOT NULL,
  attachment_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  byte_count INTEGER NOT NULL CHECK(byte_count>=0),
  digest TEXT NOT NULL,
  retained_at INTEGER NOT NULL,
  PRIMARY KEY(attachment_id,fingerprint)
);
CREATE INDEX source_version_attachment_copies_record ON source_version_attachment_copies(record_id);
CREATE INDEX source_version_attachment_copies_version ON source_version_attachment_copies(version_id);

-- One row per record that has a version, a deletion or a purge. epoch advances on
-- every lifecycle transition (source deletion, restoration, local purge) so Ask
-- dispatch fences can detect a change; a new content version does not advance it.
CREATE TABLE source_record_lifecycle (
  record_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  account_id TEXT,
  state TEXT NOT NULL CHECK(state IN ('current','deleted-at-source','deleted-from-brief')),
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
CREATE INDEX source_record_lifecycle_state ON source_record_lifecycle(state) WHERE state<>'current';
CREATE INDEX source_record_lifecycle_version ON source_record_lifecycle(current_version_id);

-- The exact sanitized text and metadata actually sent to Ask, owned by a version.
CREATE TABLE source_evidence_representations (
  id TEXT PRIMARY KEY,
  version_id TEXT NOT NULL REFERENCES source_record_versions(id) ON DELETE CASCADE,
  sent_as TEXT NOT NULL CHECK(sent_as IN ('snippet','whole')),
  body_status TEXT,
  text TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  digest TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(version_id,digest)
);

-- Content-free local purge jobs: one record, or every record of one account.
CREATE TABLE source_record_purges (
  id TEXT PRIMARY KEY,
  record_id TEXT,
  account_id TEXT,
  source TEXT NOT NULL,
  epoch INTEGER NOT NULL CHECK(epoch>=0),
  status TEXT NOT NULL CHECK(status IN ('pending','running','failed','complete')),
  phase TEXT NOT NULL DEFAULT 'records',
  cursor TEXT NOT NULL DEFAULT '',
  processed INTEGER NOT NULL DEFAULT 0 CHECK(processed>=0),
  error_code TEXT,
  accepted_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  CHECK(record_id IS NOT NULL OR account_id IS NOT NULL)
);
CREATE INDEX source_record_purges_open ON source_record_purges(status,accepted_at) WHERE status<>'complete';
CREATE INDEX source_record_purges_record ON source_record_purges(record_id);
CREATE INDEX source_record_purges_account ON source_record_purges(account_id);

-- File and cache cleanup receipts of one purge: an owner name and an opaque item
-- ID (an attachment's sha256 ID, a cache entry ID), never a path or filename.
CREATE TABLE source_record_purge_receipts (
  purge_id TEXT NOT NULL REFERENCES source_record_purges(id) ON DELETE CASCADE,
  owner TEXT NOT NULL,
  item_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','done','failed')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(purge_id,owner,item_id)
);

-- An individually purged identity that sync, Reimport and reconnect must not recreate.
CREATE TABLE source_record_suppressions (
  source TEXT NOT NULL,
  identity_digest TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(source,identity_digest)
);

-- Which version and exact representation an answer, branch or tool call used.
-- No source text: the representation owns it.
CREATE TABLE ask_source_version_refs (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  context_item_id TEXT REFERENCES chat_context_items(id) ON DELETE CASCADE,
  tool_call_id TEXT REFERENCES chat_tool_calls(id) ON DELETE CASCADE,
  record_id TEXT NOT NULL,
  version_id TEXT REFERENCES source_record_versions(id) ON DELETE SET NULL,
  representation_id TEXT REFERENCES source_evidence_representations(id) ON DELETE SET NULL,
  epoch INTEGER NOT NULL CHECK(epoch>=0),
  created_at INTEGER NOT NULL
);
CREATE INDEX ask_source_version_refs_chat ON ask_source_version_refs(chat_id);
CREATE INDEX ask_source_version_refs_message ON ask_source_version_refs(message_id);
CREATE INDEX ask_source_version_refs_context ON ask_source_version_refs(context_item_id);
CREATE INDEX ask_source_version_refs_tool ON ask_source_version_refs(tool_call_id);
CREATE INDEX ask_source_version_refs_record ON ask_source_version_refs(record_id);
CREATE INDEX ask_source_version_refs_version ON ask_source_version_refs(version_id);
CREATE INDEX ask_source_version_refs_representation ON ask_source_version_refs(representation_id);
-- Saved copies by the record they name, in exactly the expression the purge owner and the bounded upgrade use
-- (src/db/ask/sourceEvidence.ts): purging one record's copies written before this change, and the account Delete
-- page that reaches an account's unconverted copies, never scan every saved copy. A derived index over Ask's own
-- copies (not the source corpus), built once.
CREATE INDEX chat_context_items_record ON chat_context_items(COALESCE(source_record_id,content_id));

-- A tool result as ordered segments: exact non-source text, or a source-owned
-- representation (by opaque record ID, so a purged segment stays identifiable).
-- A source segment's kind says what replaces it once denied: 'source' a record's
-- own object, 'value' a record-derived string, 'object' a record-derived object,
-- 'result' a whole result that cannot be separated by record. record_id is the
-- owner whose version holds the representation; every owner (one record, or each
-- record a derived value came from) is listed in ask_tool_result_segment_owners,
-- and purging ANY owner removes the segment's text.
CREATE TABLE ask_tool_result_manifests (
  tool_call_id TEXT NOT NULL REFERENCES chat_tool_calls(id) ON DELETE CASCADE,
  segment INTEGER NOT NULL CHECK(segment>=0),
  kind TEXT NOT NULL CHECK(kind IN ('text','source','value','object','result')),
  text TEXT,
  record_id TEXT,
  representation_id TEXT REFERENCES source_evidence_representations(id) ON DELETE SET NULL,
  PRIMARY KEY(tool_call_id,segment),
  CHECK(
    (kind='text' AND text IS NOT NULL AND record_id IS NULL AND representation_id IS NULL)
    OR (kind<>'text' AND text IS NULL AND record_id IS NOT NULL)
  )
);
CREATE TABLE ask_tool_result_segment_owners (
  tool_call_id TEXT NOT NULL,
  segment INTEGER NOT NULL,
  record_id TEXT NOT NULL,
  PRIMARY KEY(tool_call_id,segment,record_id),
  FOREIGN KEY(tool_call_id,segment) REFERENCES ask_tool_result_manifests(tool_call_id,segment) ON DELETE CASCADE
);
CREATE INDEX ask_tool_result_segment_owners_record ON ask_tool_result_segment_owners(record_id);
CREATE INDEX ask_tool_result_manifests_record ON ask_tool_result_manifests(record_id) WHERE record_id IS NOT NULL;
CREATE INDEX ask_tool_result_manifests_representation ON ask_tool_result_manifests(representation_id)
  WHERE representation_id IS NOT NULL;

-- Idempotent bounded upgrade progress, one row per conversion phase. `skipped` counts the items a phase could not
-- convert (left exactly as before the upgrade, read through under the purge boundary), so a finished upgrade with
-- skipped items is never reported as a clean one.
CREATE TABLE source_version_backfill_progress (
  phase TEXT PRIMARY KEY,
  cursor TEXT NOT NULL DEFAULT '',
  processed INTEGER NOT NULL DEFAULT 0 CHECK(processed>=0),
  skipped INTEGER NOT NULL DEFAULT 0 CHECK(skipped>=0),
  done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1)),
  updated_at INTEGER NOT NULL
);

-- Each search document names the acquired version its text was built from and the lifecycle epoch it was read at
-- (design Decision 3), so a document of a Deleted at source record is its last acquired version, labelled, and a
-- projection read before a lifecycle transition never publishes. Existing documents keep NULL / 0: a NULL version
-- reads the record's current version. Derived columns on derived rows; no corpus scan.
ALTER TABLE rag_documents ADD COLUMN version_id TEXT;
ALTER TABLE rag_documents ADD COLUMN lifecycle_epoch INTEGER NOT NULL DEFAULT 0 CHECK(lifecycle_epoch>=0);

INSERT INTO schema_migrations(version,applied_at) VALUES(79,unixepoch()*1000);
