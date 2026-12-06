-- Google People saved cards are source records, not canonical Contacts.
INSERT INTO source_kinds(source) VALUES('google-contacts');

CREATE TABLE google_contacts_cards (
  record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
  native_key TEXT NOT NULL,
  context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
  display_name TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  etag TEXT,
  modified_at INTEGER,
  normalized_title TEXT,
  normalized_body TEXT NOT NULL,
  normalized_preview TEXT NOT NULL,
  normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
  FOREIGN KEY(account_id,native_key) REFERENCES source_records(account_id,native_key),
  UNIQUE(account_id,native_key)
);
CREATE INDEX google_contacts_cards_account ON google_contacts_cards(account_id,record_id);

CREATE TABLE google_contacts_card_identifiers (
  record_id TEXT NOT NULL REFERENCES google_contacts_cards(record_id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  kind TEXT NOT NULL CHECK(kind IN ('email','phone')),
  label TEXT,
  raw_value TEXT NOT NULL,
  normalized_value TEXT NOT NULL,
  PRIMARY KEY(record_id,ordinal)
);
CREATE INDEX google_contacts_card_identifiers_lookup
  ON google_contacts_card_identifiers(kind,normalized_value,record_id);

CREATE TABLE google_contacts_account_state (
  account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
  last_success_at INTEGER,
  sync_token TEXT,
  sync_token_at INTEGER,
  query_fingerprint TEXT,
  walk_mode TEXT CHECK(walk_mode IN ('full','delta')),
  removal_coverage TEXT NOT NULL DEFAULT 'unverified'
    CHECK(removal_coverage IN ('verified','unverified')),
  last_error TEXT
);

INSERT INTO schema_migrations(version,applied_at) VALUES(19,unixepoch()*1000);
