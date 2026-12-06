-- 009: contact identifiers, converted in place (docs/designs/contact-docs.md §4.3).
--
--   idx_contact_identifiers_unique
--     (kind, value, source)             ──▶ (contact_id, kind, value, source)
--   contact_identifiers
--     email/phone, source NULL          ──▶ source 'apple-contacts'   (only Apple Contacts wrote NULL)
--     source-id 'apple-contacts', raw   ──▶ deleted                   (the card key is 'apple-contacts:<id>', D20.4)
--   contacts
--     metadata_json, avatar_uri on a contact holding no card ──▶ NULL (only Apple Contacts writes them)
--
-- Nothing is deleted from contacts, and no link, Brief or connector cursor is
-- touched (D14). Phones stored in the local form are rewritten to E.164 by
-- formatStoredIdentifiers (src/index/consolidate.ts) at the start of every
-- backfill: that needs libphonenumber-js, which a .sql file cannot call, and a
-- pass that runs on every backfill retries where a one-shot migration hook
-- would not.

-- One value per contact and source, not one per source (D9). Two Address Book
-- cards on one home phone are two people who both hold that number, so a text
-- from it can link to both. Under 001's index the second card's row was
-- silently ignored. Rebuilt FIRST, so the re-tag below collides only with a
-- twin on the same contact and never drops another contact's copy.
DROP INDEX IF EXISTS idx_contact_identifiers_unique;
CREATE UNIQUE INDEX idx_contact_identifiers_unique
  ON contact_identifiers(contact_id, kind, value, COALESCE(source, ''));

-- OR IGNORE: an 'apple-contacts' copy of the same value may already exist on
-- the contact (iMessage entity resolution wrote them); the DELETE below drops
-- the NULL twin.
UPDATE OR IGNORE contact_identifiers
   SET source = 'apple-contacts'
 WHERE source IS NULL AND kind IN ('email', 'phone');
DELETE FROM contact_identifiers WHERE source IS NULL AND kind IN ('email', 'phone');

DELETE FROM contact_identifiers
 WHERE source = 'apple-contacts'
   AND kind = 'source-id'
   AND value NOT LIKE 'apple-contacts:%';

UPDATE contacts
   SET metadata_json = NULL, avatar_uri = NULL
 WHERE (metadata_json IS NOT NULL OR avatar_uri IS NOT NULL)
   AND id NOT IN (SELECT contact_id FROM contact_identifiers
                   WHERE source = 'apple-contacts' AND kind = 'source-id');

INSERT INTO schema_migrations(version, applied_at) VALUES (9, unixepoch() * 1000);
