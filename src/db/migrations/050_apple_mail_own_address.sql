-- redesign-contact-page: each Apple Mail account's own address, read from the
-- macOS Accounts database at import (src/connectors/apple-mail/accounts-db.ts)
-- and offered as From in a Contact's message box. Nullable: an account the
-- Accounts database does not describe, or a profile upgraded before its next
-- Apple Mail check, has none and shows its label.
ALTER TABLE apple_mail_accounts ADD COLUMN own_address TEXT;
INSERT INTO schema_migrations(version, applied_at) VALUES (50, unixepoch() * 1000);
