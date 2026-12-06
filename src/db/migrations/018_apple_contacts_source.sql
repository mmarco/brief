-- Apple Contacts cards are source records, distinct from canonical Contacts.
-- Additive only: existing cards remain in the legacy tables until explicit reimport.
CREATE TABLE apple_contacts_cards (
  record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  native_key TEXT NOT NULL,
  context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
  display_name TEXT NOT NULL,
  fields_json TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  modified_at INTEGER,
  normalized_title TEXT,
  normalized_body TEXT NOT NULL,
  normalized_preview TEXT NOT NULL,
  normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
  FOREIGN KEY(account_id,native_key) REFERENCES source_records(account_id,native_key),
  UNIQUE(account_id,native_key)
);
CREATE INDEX apple_contacts_cards_account ON apple_contacts_cards(account_id,record_id);

CREATE TABLE apple_contacts_card_identifiers (
  record_id TEXT NOT NULL REFERENCES apple_contacts_cards(record_id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  kind TEXT NOT NULL CHECK(kind IN ('email','phone','handle')),
  label TEXT,
  raw_value TEXT NOT NULL,
  normalized_value TEXT NOT NULL,
  PRIMARY KEY(record_id,ordinal)
);
CREATE INDEX apple_contacts_card_identifiers_lookup
  ON apple_contacts_card_identifiers(kind,normalized_value,record_id);

CREATE TABLE apple_contacts_account_state (
  account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
  last_authoritative_at INTEGER,
  cutover_phase TEXT NOT NULL DEFAULT 'importing'
    CHECK(cutover_phase IN ('importing','complete','error')),
  cleanup_phase TEXT NOT NULL DEFAULT 'idle'
    CHECK(cleanup_phase IN ('idle','pending','source','complete','error')),
  cleanup_error TEXT
);

INSERT INTO schema_migrations(version,applied_at) VALUES(18,unixepoch()*1000);
