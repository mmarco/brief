-- add-slack-source: Slack's search document text changed after Slack records
-- were first indexed (src/db/rag/indexer.ts no longer writes raw
-- `slack:<team>:<user>` handles, and a message without text is found by its
-- files' names). A stored document is re-read only on a new revision or an
-- account re-walk, so this re-enumerates the rag target for Slack accounts
-- ONLY, the way 054 did for every account, without deleting anything: each
-- Slack record replays through the projector, which re-chunks and re-embeds
-- only a document whose text changed and only updates columns otherwise.
-- Every other source's rag state is untouched. Derived only: no precheck,
-- foreign keys on. Until the replay ends Brief reports indexing.
UPDATE rag_account_state SET after_id='', enumerated=0
  WHERE account_id IN (SELECT id FROM source_accounts WHERE source='slack');
UPDATE source_projection_targets SET phase='enumerating', next_eligible_at=0
  WHERE id='rag' AND EXISTS (SELECT 1 FROM source_accounts WHERE source='slack');
INSERT INTO schema_migrations(version, applied_at) VALUES (58, unixepoch() * 1000);
