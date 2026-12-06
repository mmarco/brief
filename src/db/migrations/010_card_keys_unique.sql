-- 010: a source-id belongs to one contact (docs/designs/contact-docs.md §11).
--
--   contact_identifiers, kind 'source-id'   unique per (value, source) across contacts
--   idx_contact_identifiers_contact         dropped: 009's unique index starts with contact_id
--
-- 009 made identifiers unique per contact, so two Address Book cards can hold
-- one home phone. That also let a build from before 009, opened on the same
-- profile, insert a card key on a second contact: it no longer finds the card by
-- its raw id or its reformatted phones, creates a new contact, and INSERT OR
-- IGNORE no longer ignores the key. No build needs one source-id on two
-- contacts. A former-card marker has its own source, so it can sit next to the
-- live key it came from.
--
-- Duplicates go first, keeping the earliest row: the contact the id was first
-- recorded on.
DELETE FROM contact_identifiers
 WHERE kind = 'source-id'
   AND id NOT IN (
     SELECT MIN(id) FROM contact_identifiers
      WHERE kind = 'source-id'
      GROUP BY value, COALESCE(source, ''));

CREATE UNIQUE INDEX IF NOT EXISTS idx_contact_identifiers_source_id
  ON contact_identifiers(value, COALESCE(source, ''))
  WHERE kind = 'source-id';

DROP INDEX IF EXISTS idx_contact_identifiers_contact;

INSERT INTO schema_migrations(version, applied_at) VALUES (10, unixepoch() * 1000);
