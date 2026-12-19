-- review-contact-name-matches: preserve old name joins before new cards stop
-- merging by name. The edge endpoints are identity keys, not Contact ids, so
-- they survive regrouping and reimport of the same source record.
CREATE TABLE contact_historical_name_links (
  a_kind TEXT NOT NULL,
  a_value TEXT NOT NULL,
  b_kind TEXT NOT NULL,
  b_value TEXT NOT NULL,
  PRIMARY KEY(a_kind,a_value,b_kind,b_value)
) WITHOUT ROWID;
INSERT INTO contact_historical_name_links(a_kind,a_value,b_kind,b_value)
 SELECT attached_to_kind,attached_to_value,identity_kind,identity_value
 FROM contact_identities
 WHERE attached_rule='same-name' AND attached_to_kind IS NOT NULL;

-- A dismissal belongs to the exact candidate composition. Source item counts
-- and later messages do not change its revision.
CREATE TABLE contact_name_match_dismissals (
  revision TEXT PRIMARY KEY,
  dismissed_at INTEGER NOT NULL
) STRICT;
CREATE TABLE contact_card_match_keys (
  record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
  contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  match_key TEXT NOT NULL,
  full_key TEXT NOT NULL,
  projected_name TEXT NOT NULL
) STRICT;
CREATE INDEX contact_card_match_keys_match ON contact_card_match_keys(match_key,contact_id);
CREATE INDEX contact_card_match_keys_contact ON contact_card_match_keys(contact_id,match_key);
UPDATE contact_cluster_state SET dirty=1 WHERE id=1;
INSERT INTO schema_migrations(version,applied_at) VALUES(111,unixepoch()*1000);
