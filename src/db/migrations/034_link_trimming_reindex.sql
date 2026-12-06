-- retrieval-link-trimming: the sanitized read now trims per-recipient tracking
-- link targets out of body text, so every indexed document's text changed and
-- the derived index has to be re-derived.
--
-- DERIVED DATA ONLY. This deletes index rows and resets enumeration; it writes
-- no source record, account, checkpoint, credential, private file copy or chat.
-- On first launch the retrieval worker re-enumerates every eligible record,
-- re-chunks it from the trimmed text and the embed loop refills its vectors.
-- Search answers lexically and reports indexing in progress while that runs.
--
-- A full re-embed is deliberate (user decision 2026-09-22): `RAG_RECIPE` is NOT
-- versioned, so a later trimming-rule change needs another migration like this
-- one. The cost is that records whose text did not change re-embed too.
--
-- Numbered 034, not 033: the shared dev profile is already at 33 from a
-- parallel worktree's 033_contact_consolidation.sql, and `applyMigrations` only
-- applies versions above the stored maximum, so a 033 here would never run
-- there. There is no down migration; re-running it only costs another reindex.

-- Chunks, the FTS mirror and the vec cleanup journal follow rag_documents
-- through the existing foreign keys and triggers.
DELETE FROM rag_documents;

-- Re-walk every account from the beginning.
UPDATE rag_account_state SET after_id = '', enumerated = 0;

-- Re-enumerate the projection target itself, the same state Rebuild index leaves.
UPDATE source_projection_targets
   SET index_generation = index_generation + 1,
       phase = 'enumerating',
       after_id = '',
       next_eligible_at = 0
 WHERE id = 'rag';

INSERT INTO schema_migrations(version, applied_at) VALUES (34, unixepoch() * 1000);
