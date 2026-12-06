-- add-slack-custom-emoji-images (D3). A workspace's custom emoji, kept in Brief's database so that they outlive the
-- helper store (Disconnect deletes that store in both retention modes) and an emoji that Slack removed.
-- Additive: one new table and one nullable column, foreign keys on, no precheck, nothing rewritten.
--
-- One row per name of an account. Exactly one of url and alias_for is set. A row that holds an image names it by
-- image_id (32 random hex characters: the only reference a reader gets) and relative_path (under
-- <userData>/slack-emoji/). A changed url sets the row pending again and keeps the old image until the new one is
-- saved. listed = 0 after Slack stops listing the name: the row and its image stay.
CREATE TABLE slack_emoji (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 name TEXT NOT NULL CHECK(length(name)>0),
 alias_for TEXT,
 url TEXT,
 image_id TEXT UNIQUE CHECK(image_id IS NULL OR (length(image_id)=32 AND image_id NOT GLOB '*[^0-9a-f]*')),
 relative_path TEXT,
 content_type TEXT CHECK(content_type IS NULL OR content_type IN ('image/png','image/gif','image/jpeg','image/webp')),
 animated INTEGER NOT NULL DEFAULT 0 CHECK(animated IN (0,1)),
 state TEXT NOT NULL CHECK(state IN ('pending','held','failed')),
 failure TEXT,
 attempts INTEGER NOT NULL DEFAULT 0,
 listed INTEGER NOT NULL DEFAULT 1 CHECK(listed IN (0,1)),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(account_id,name),
 CHECK((url IS NULL) <> (alias_for IS NULL)),
 CHECK((image_id IS NULL) = (relative_path IS NULL))
) WITHOUT ROWID;
-- The download queue: an account's rows that still need their image.
CREATE INDEX slack_emoji_pending ON slack_emoji(account_id,name) WHERE state<>'held' AND url IS NOT NULL;
-- When the workspace's emoji list was last read (the 24-hour cadence), as 057 added threads_checked_at.
ALTER TABLE slack_accounts ADD COLUMN emoji_checked_at INTEGER;
INSERT INTO schema_migrations(version,applied_at) VALUES(93,unixepoch()*1000);
