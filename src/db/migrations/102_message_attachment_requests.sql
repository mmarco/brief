-- An explicit request survives restart and takes priority over automatic copies.
ALTER TABLE gmail_attachment_downloads ADD COLUMN requested_at INTEGER;
ALTER TABLE apple_mail_attachment_downloads ADD COLUMN requested_at INTEGER;
ALTER TABLE outlook_mail_attachment_downloads ADD COLUMN requested_at INTEGER;
ALTER TABLE imessage_attachment_copies ADD COLUMN requested_at INTEGER;

INSERT INTO schema_migrations(version,applied_at) VALUES(102,unixepoch()*1000);
