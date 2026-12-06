-- refactor-reliability-foundation task 13.1: one enumeration mechanism.
--
-- Both projection targets (Contacts and the rag index) now enumerate per
-- account through their own progress tables (contact_projection_progress,
-- rag_account_state), so the target-wide enumeration cursor `after_id` is no
-- longer an enumeration cursor. Its only other user was the rag index's
-- coverage repair, which borrowed it. The column becomes that repair's own
-- cursor under its own name and restarts from the beginning: a repair pass is
-- a bounded, wrapping check, so restarting it re-checks, never skips.
--
-- DERIVED STATE ONLY: no source record, account, checkpoint, index row,
-- credential, file copy or chat is touched.

ALTER TABLE source_projection_targets RENAME COLUMN after_id TO repair_after_id;
UPDATE source_projection_targets SET repair_after_id = '';

INSERT INTO schema_migrations(version, applied_at) VALUES (36, unixepoch() * 1000);
