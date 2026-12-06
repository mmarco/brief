-- refactor-reliability-foundation (design.md Decision 8): remove the retired
-- legacy storage. Every reader and writer of these tables was deleted with
-- this migration; source records, accounts, projected Contacts, decisions,
-- redirects, chats and the retrieval index are not touched.
--
-- The runner calls this migration's precheck first (legacyDropPrecheck in
-- src/db/legacyDrop.ts): a profile with legacy rows and no completed
-- legacy-cleanup marker is refused before anything below runs. Applied with
-- foreign keys off, children before parents; the runner still fails it on any
-- foreign-key violation it introduces. There is no down migration: a build
-- that does not know 035 must not open the profile afterwards.

-- 1. Link tables and the retired Brief tables.
DROP TABLE IF EXISTS content_contacts;
DROP TABLE IF EXISTS content_topics;
DROP TABLE IF EXISTS group_contacts;
DROP TABLE IF EXISTS brief_jobs;
DROP TABLE IF EXISTS briefs;

-- 2. The legacy nouns.
DROP TABLE IF EXISTS topics;
DROP TABLE IF EXISTS groups;
DROP TABLE IF EXISTS content;
DROP TABLE IF EXISTS contact_identifiers;

-- 3. Journals and markers only the legacy cleanup read.
DROP TABLE IF EXISTS gmail_disconnect_pending;
DROP TABLE IF EXISTS source_legacy_cleanup;
DROP TABLE IF EXISTS legacy_cleanup_state;

-- 4. Legacy-only Contacts: rows nothing current refers to. Their names,
-- photos and card fields came from the retired Apple Contacts importer, never
-- from an edit in Brief. Chats keep their copies (chat_context_items.content_id
-- is not a foreign key, D50).
DELETE FROM contacts
 WHERE id NOT IN (SELECT contact_id FROM contact_identities)
   AND id NOT IN (SELECT contact_id FROM contact_source_cards)
   AND id NOT IN (SELECT contact_id FROM source_participant_contacts)
   AND id NOT IN (SELECT old_contact_id FROM contact_id_redirects)
   AND id NOT IN (SELECT contact_id FROM contact_id_redirects);

-- 5. Import coverage stays; only the retirement steps that waited for a legacy
-- wipe go. An account that finished its walk and was waiting to retire legacy
-- copies has nothing left to retire, so its import is complete. The columns
-- that fed retirement (legacy_account_key, legacy_verified,
-- retirement_pending) stay unread rather than rebuilding the tables.
UPDATE gmail_cutover_state SET phase = 'complete' WHERE phase = 'retiring';
UPDATE gmail_cutover_state SET cleanup_error = NULL
 WHERE cleanup_error IN ('legacy-mailbox-unverified', 'cleanup-pending');
UPDATE imessage_cutover_state SET phase = 'complete' WHERE phase = 'retiring';
UPDATE imessage_cutover_state SET cleanup_error = NULL
 WHERE cleanup_error IN ('legacy-store-unverified', 'cleanup-pending');
UPDATE apple_mail_cutover_state SET phase = 'complete' WHERE phase = 'retiring';
UPDATE apple_notes_cutover_state SET phase = 'complete' WHERE phase = 'retiring';
UPDATE apple_mail_control SET retirement_pending = 0;
UPDATE apple_notes_control SET retirement_pending = 0;
UPDATE apple_calendar_account_state SET cutover_phase = 'complete' WHERE cutover_phase = 'retired';
UPDATE apple_calendar_account_state SET cleanup_error = NULL WHERE cleanup_error = 'cleanup-pending';

INSERT INTO schema_migrations(version, applied_at) VALUES (35, unixepoch() * 1000);
