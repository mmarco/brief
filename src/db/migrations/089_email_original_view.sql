-- native-email-rendering (D8, D10). Full readers show a stored email's HTML; its remote images download on open and
-- expire 365 days after the last open. Adds tables only: no precheck, foreign keys on.
--
-- email_record_opens: when the user last opened each email in a full reader. Local to Brief, never a provider write.
-- Account deletion and Delete from Brief keep their source_records rows (tombstones and a lifecycle state), so the
-- email-original owner forgets these rows explicitly; the cascade covers a real row removal.
CREATE TABLE email_record_opens (
  record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
  last_opened_at INTEGER NOT NULL
);
CREATE INDEX email_record_opens_time ON email_record_opens(last_opened_at);

-- email_image_cache: one row per downloaded image, keyed by the sha256 of its normalized remote URL. The file lives at
-- <userData>/email-images/<relative_path>; an image shared by many emails is stored once.
CREATE TABLE email_image_cache (
  url_hash TEXT PRIMARY KEY,
  relative_path TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_count INTEGER NOT NULL CHECK(byte_count >= 0),
  fetched_at INTEGER NOT NULL
);

-- email_image_uses: which images each email's prepared HTML names. An image expires when no email that uses it was
-- opened within the past 365 days.
CREATE TABLE email_image_uses (
  record_id TEXT NOT NULL REFERENCES source_records(id) ON DELETE CASCADE,
  url_hash TEXT NOT NULL,
  PRIMARY KEY (record_id, url_hash)
);
CREATE INDEX email_image_uses_hash ON email_image_uses(url_hash);

-- source_renormalization_progress: the one resumable cursor of the sweep that normalizes stored mail again after a
-- NORMALIZATION_VERSION change (hidden content, D10). `version` is the normalization version the walk serves: a later
-- bump restarts the walk from the start.
CREATE TABLE source_renormalization_progress (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  version INTEGER NOT NULL DEFAULT 0,
  cursor TEXT NOT NULL DEFAULT '',
  processed INTEGER NOT NULL DEFAULT 0,
  changed INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0 CHECK(done IN (0,1)),
  updated_at INTEGER NOT NULL DEFAULT 0
);

INSERT INTO schema_migrations(version,applied_at) VALUES(89,unixepoch()*1000);
