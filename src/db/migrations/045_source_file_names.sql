-- Filename ownership and interrupted local relocation outlive source deletion.
CREATE TABLE source_file_names (
 source TEXT NOT NULL, account_id TEXT NOT NULL, attachment_id TEXT NOT NULL,
 fingerprint TEXT NOT NULL, basename TEXT NOT NULL, name_key TEXT NOT NULL,
 minute TEXT NOT NULL, token TEXT NOT NULL, device INTEGER NOT NULL, inode INTEGER NOT NULL,
 PRIMARY KEY(source,account_id,name_key)
);
CREATE INDEX source_file_names_attachment ON source_file_names(source,attachment_id,fingerprint);
CREATE TABLE source_file_relocations (
 id TEXT PRIMARY KEY, source TEXT NOT NULL, account_id TEXT NOT NULL, attachment_id TEXT NOT NULL,
 fingerprint TEXT NOT NULL, revision INTEGER NOT NULL, generation INTEGER NOT NULL, connection_generation INTEGER NOT NULL,
 old_path TEXT NOT NULL, new_path TEXT NOT NULL, digest TEXT NOT NULL, byte_count INTEGER NOT NULL,
 phase TEXT NOT NULL CHECK(phase IN ('prepared','committed')),
 UNIQUE(source,attachment_id)
);
INSERT INTO schema_migrations(version, applied_at) VALUES (45, unixepoch() * 1000);
