-- Keep new mail and imported copies private until explicit Send.
ALTER TABLE email_compose_drafts ADD COLUMN save_policy TEXT NOT NULL DEFAULT 'provider'
  CHECK(save_policy IN ('provider','local'));
ALTER TABLE email_compose_drafts ADD COLUMN origin_record_id TEXT;
ALTER TABLE email_compose_drafts ADD COLUMN origin_binding_json TEXT;
ALTER TABLE email_compose_drafts ADD COLUMN origin_snapshot_json TEXT;
ALTER TABLE email_compose_drafts ADD COLUMN reply_parent_record_id TEXT;
-- Preserve unresolved provider work. A settled Brief-started new message can stop syncing.
UPDATE email_compose_drafts SET save_policy='local'
  WHERE kind='new' AND state='active'
    AND NOT EXISTS (SELECT 1 FROM email_compose_operations o WHERE o.draft_id=email_compose_drafts.id AND o.state<>'settled')
    AND NOT EXISTS (SELECT 1 FROM email_compose_attempts a WHERE a.draft_id=email_compose_drafts.id AND a.state IN ('prepared','dispatching','accepted','unknown'));
-- A unique held source and committed readback make an imported draft's origin exact.
UPDATE email_compose_drafts SET
  save_policy='local',
  origin_record_id=parent_record_id,
  origin_binding_json=(SELECT json_extract(r.snapshot_json,'$.binding') FROM email_compose_provider_revisions r WHERE r.id=provider_revision_id AND r.stage='committed'),
  origin_snapshot_json=(SELECT r.snapshot_json FROM email_compose_provider_revisions r WHERE r.id=provider_revision_id AND r.stage='committed')
  WHERE kind='draft' AND state='active' AND parent_record_id IS NOT NULL
    AND provider_revision_id IS NOT NULL
    AND (SELECT COUNT(*) FROM email_compose_drafts other WHERE other.account_id=email_compose_drafts.account_id
      AND other.generation=email_compose_drafts.generation AND other.parent_record_id=email_compose_drafts.parent_record_id
      AND other.state='active')=1
    AND NOT EXISTS (SELECT 1 FROM email_compose_operations o WHERE o.draft_id=email_compose_drafts.id AND o.state<>'settled')
    AND NOT EXISTS (SELECT 1 FROM email_compose_attempts a WHERE a.draft_id=email_compose_drafts.id AND a.state IN ('prepared','dispatching','accepted','unknown'));
-- Require a separate copy when historical reply metadata exists without a verified reply parent.
INSERT INTO email_compose_import_issues(draft_id,issues_json)
  SELECT d.id,json_array('reply-threading') FROM email_compose_drafts d
  WHERE d.save_policy='local' AND d.kind='draft' AND d.reply_parent_record_id IS NULL
    AND (nullif(trim(json_extract(d.origin_snapshot_json,'$.message.inReplyTo')),'') IS NOT NULL
      OR json_extract(d.origin_snapshot_json,'$.message.thread') IS NOT NULL)
  ON CONFLICT(draft_id) DO UPDATE SET issues_json=json_insert(email_compose_import_issues.issues_json,'$[#]','reply-threading');
CREATE UNIQUE INDEX email_compose_active_origin ON email_compose_drafts(account_id,generation,origin_record_id)
  WHERE state='active' AND origin_record_id IS NOT NULL;
INSERT INTO schema_migrations(version,applied_at) VALUES(126,unixepoch()*1000);
