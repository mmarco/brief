-- add-obsidian-source: Obsidian vaults as the tenth source, read straight from
-- the vault folder (D93). Additive only: one source_kinds row and new tables.
-- No precheck, foreign keys stay on, no existing row changes, and no account is
-- enabled: an upgraded profile shows "Add Obsidian vault".
INSERT INTO source_kinds(source) VALUES('obsidian');

-- One vault per account, bound like Apple Mail's store: a different folder
-- (device or inode) at the same path is "vault replaced" and needs Reimport.
-- context is the user's per-vault choice (D100); exclusions_json the last
-- applied Excluded files list from .obsidian/app.json (D102).
CREATE TABLE obsidian_vaults (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 path TEXT NOT NULL UNIQUE,
 device TEXT NOT NULL,
 inode TEXT NOT NULL,
 epoch TEXT NOT NULL,
 name TEXT NOT NULL,
 context TEXT NOT NULL DEFAULT 'ambiguous' CHECK(context IN ('personal','work','ambiguous')),
 exclusions_json TEXT NOT NULL DEFAULT '[]',
 bound_at INTEGER NOT NULL
);

-- Per-account access and coverage of the last completed walk. The older
-- sources call theirs *_cutover_state or *_account_coverage.
CREATE TABLE obsidian_account_state (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 access_state TEXT NOT NULL DEFAULT 'connected' CHECK(access_state IN ('connected','permission-needed','unavailable','replaced')),
 last_walk_at INTEGER,
 note_count INTEGER NOT NULL DEFAULT 0,
 file_count INTEGER NOT NULL DEFAULT 0,
 -- Excluded files entries that are not valid regular expressions, skipped.
 invalid_exclusions_json TEXT NOT NULL DEFAULT '[]',
 error_code TEXT,
 updated_at INTEGER NOT NULL
);

-- The stored file list (D95): every non-hidden file of the vault, the check's
-- checkpoint. Non-note files are listed so embeds resolve (D97, D104), never
-- read. Nanosecond times and inodes are TEXT: they exceed JavaScript's exact
-- integers. name_key is the NFC, case-folded file name (without .md for a
-- note). record_id maps a note's path to its record (D99).
CREATE TABLE obsidian_files (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 path TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('note','file')),
 name_key TEXT NOT NULL,
 inode TEXT NOT NULL,
 size INTEGER NOT NULL CHECK(size>=0),
 mtime_ns TEXT NOT NULL,
 ctime_ns TEXT NOT NULL,
 sha256 TEXT,
 record_id TEXT REFERENCES source_records(id),
 state TEXT NOT NULL DEFAULT 'ok' CHECK(state IN ('ok','unreadable','not-downloaded','over-limit')),
 excluded INTEGER NOT NULL DEFAULT 0 CHECK(excluded IN (0,1)),
 PRIMARY KEY(account_id,path),
 CHECK(kind='note' OR (sha256 IS NULL AND record_id IS NULL))
);
CREATE INDEX obsidian_files_record ON obsidian_files(record_id) WHERE record_id IS NOT NULL;
CREATE INDEX obsidian_files_name ON obsidian_files(account_id,name_key);

-- One note per record. native_key is Brief's minted note:<uuid> (D99); path is
-- where the note is now, unique among the account's notes that are not
-- removed. timestamp is the all-day date key of note_date (D101). A removed
-- note keeps its last text, marked with when and why (D98, D102).
CREATE TABLE obsidian_notes (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 native_key TEXT NOT NULL,
 path TEXT NOT NULL,
 folder TEXT NOT NULL,
 title TEXT NOT NULL,
 name_key TEXT NOT NULL,
 created_at INTEGER,
 modified_at INTEGER,
 note_date TEXT NOT NULL,
 date_source TEXT NOT NULL CHECK(date_source IN ('property','inline-field','file-name','modified')),
 timestamp INTEGER NOT NULL,
 context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
 properties_json TEXT NOT NULL,
 properties_state TEXT NOT NULL CHECK(properties_state IN ('none','ok','invalid')),
 body TEXT NOT NULL,
 body_format TEXT NOT NULL CHECK(body_format='markdown'),
 body_status TEXT NOT NULL CHECK(body_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 preview TEXT,
 provider_revision TEXT,
 removed_at INTEGER,
 removed_reason TEXT CHECK(removed_reason IN ('missing','excluded')),
 normalized_title TEXT,
 normalized_body TEXT NOT NULL,
 normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 CHECK((removed_at IS NULL) = (removed_reason IS NULL)),
 UNIQUE(account_id,native_key)
);
CREATE UNIQUE INDEX obsidian_notes_live_path ON obsidian_notes(account_id,path) WHERE removed_at IS NULL;
-- Many notes share a date, so the list pages by modification after it.
CREATE INDEX obsidian_notes_account_time ON obsidian_notes(account_id,timestamp DESC,modified_at DESC,record_id DESC);
CREATE INDEX obsidian_notes_name ON obsidian_notes(account_id,name_key);

-- Tags from the tags property and inline #tags. Obsidian's own source fields,
-- never Topics.
CREATE TABLE obsidian_note_tags (
 record_id TEXT NOT NULL REFERENCES obsidian_notes(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL,
 tag TEXT NOT NULL,
 tag_key TEXT NOT NULL,
 origin TEXT NOT NULL CHECK(origin IN ('property','body')),
 PRIMARY KEY(record_id,ordinal)
);
CREATE INDEX obsidian_note_tags_key ON obsidian_note_tags(tag_key);

-- Links and embeds. target..origin come from the payload; target_key is the
-- target's folded name for re-resolution. resolution and target_path are
-- written only by the resolution pass, outside the note's revision (D97).
CREATE TABLE obsidian_note_links (
 record_id TEXT NOT NULL REFERENCES obsidian_notes(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 target TEXT NOT NULL,
 target_key TEXT NOT NULL,
 subpath TEXT,
 display TEXT,
 embed INTEGER NOT NULL CHECK(embed IN (0,1)),
 origin TEXT NOT NULL CHECK(origin IN ('property','body')),
 resolution TEXT NOT NULL DEFAULT 'unresolved' CHECK(resolution IN ('unresolved','resolved','ambiguous','excluded')),
 target_path TEXT,
 -- An embed's stable id (sha256 of record id and ordinal): what the media
 -- viewer and Reveal name it by, so main finds the note and ordinal (D104).
 embed_id TEXT,
 PRIMARY KEY(record_id,ordinal),
 CHECK((resolution='resolved') = (target_path IS NOT NULL)),
 CHECK((embed=1) = (embed_id IS NOT NULL))
);
CREATE UNIQUE INDEX obsidian_note_links_embed ON obsidian_note_links(embed_id) WHERE embed_id IS NOT NULL;
CREATE INDEX obsidian_note_links_target_key ON obsidian_note_links(account_id,target_key);
CREATE INDEX obsidian_note_links_target_path ON obsidian_note_links(account_id,target_path);

INSERT INTO schema_migrations(version, applied_at) VALUES (49, unixepoch() * 1000);
