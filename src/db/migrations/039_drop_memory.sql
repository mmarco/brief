-- park-hindsight-memory (P2): memory is parked and its code removed, so the
-- derived state 038 created leaves the profile. Nothing here is a source
-- record: dropping it never touches source tables, Contacts, chats or saved
-- copies. 038 stays as written (migrations are history); a profile at 037
-- applies 038 then 039 in one launch. Returning to memory needs a new
-- numbered migration, never a reuse of 038 or 039.
--
-- No non-memory table references a memory table, so foreign keys stay on.
-- Leaf tables first: memory_documents references memory_banks.

DROP TABLE IF EXISTS memory_usage;
DROP TABLE IF EXISTS memory_upstream_operations;
DROP TABLE IF EXISTS memory_deliveries;
DROP TABLE IF EXISTS memory_scope_progress;
DROP TABLE IF EXISTS memory_documents;
DROP TABLE IF EXISTS memory_banks;
DROP TABLE IF EXISTS memory_policy;

-- The always-registered memory projection target and its queued work.
DELETE FROM source_projection_work WHERE target_id = 'memory';
DELETE FROM source_projection_targets WHERE id = 'memory';

INSERT INTO schema_migrations(version, applied_at) VALUES (39, unixepoch() * 1000);
