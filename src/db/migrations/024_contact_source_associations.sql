-- Canonical Contact associations are derived from source cards and exact
-- participant identifiers. Existing unprovenanced contacts stay separate.
CREATE TABLE contact_source_cards (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 source TEXT NOT NULL CHECK(source IN ('apple-contacts','google-contacts')),
 contact_id TEXT NOT NULL UNIQUE REFERENCES contacts(id) ON DELETE RESTRICT,
 projected_name TEXT NOT NULL,
 source_revision INTEGER NOT NULL CHECK(source_revision>0),
 connection_generation INTEGER NOT NULL CHECK(connection_generation>=0),
 updated_at INTEGER NOT NULL,
 UNIQUE(record_id,contact_id)
);
CREATE INDEX idx_contact_source_cards_account ON contact_source_cards(account_id,record_id);

CREATE TABLE contact_card_identifiers (
 card_record_id TEXT NOT NULL REFERENCES contact_source_cards(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL CHECK(ordinal>=0),
 kind TEXT NOT NULL CHECK(kind IN ('email','phone')),
 normalized_value TEXT NOT NULL CHECK(length(normalized_value)>0),
 source_revision INTEGER NOT NULL CHECK(source_revision>0),
 PRIMARY KEY(card_record_id,ordinal)
);
CREATE INDEX idx_contact_card_identifiers_lookup ON contact_card_identifiers(kind,normalized_value,card_record_id);

-- Raw parties survive unmatched and ambiguous lookups. The last two flags
-- prevent a self/resource party from silently minting a person relation.
CREATE TABLE source_participant_identifiers (
 record_id TEXT NOT NULL REFERENCES source_records(id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL CHECK(ordinal>=0),
 role TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('email','phone','handle')),
 value TEXT NOT NULL,
 normalized_value TEXT,
 source_timestamp INTEGER,
 source_context TEXT NOT NULL CHECK(source_context IN ('personal','work','ambiguous')),
 self INTEGER NOT NULL DEFAULT 0 CHECK(self IN (0,1)),
 resource INTEGER NOT NULL DEFAULT 0 CHECK(resource IN (0,1)),
 source_revision INTEGER NOT NULL CHECK(source_revision>0),
 connection_generation INTEGER NOT NULL CHECK(connection_generation>=0),
 PRIMARY KEY(record_id,ordinal)
);
CREATE INDEX idx_source_participant_identifiers_lookup ON source_participant_identifiers(kind,normalized_value,record_id)
 WHERE normalized_value IS NOT NULL AND self=0 AND resource=0;

CREATE TABLE source_participant_contacts (
 record_id TEXT NOT NULL,
 participant_ordinal INTEGER NOT NULL,
 card_record_id TEXT NOT NULL,
 contact_id TEXT NOT NULL,
 source_revision INTEGER NOT NULL CHECK(source_revision>0),
 card_revision INTEGER NOT NULL CHECK(card_revision>0),
 PRIMARY KEY(record_id,participant_ordinal,card_record_id),
 FOREIGN KEY(record_id,participant_ordinal) REFERENCES source_participant_identifiers(record_id,ordinal) ON DELETE CASCADE,
 FOREIGN KEY(card_record_id,contact_id) REFERENCES contact_source_cards(record_id,contact_id) ON DELETE CASCADE
);
CREATE INDEX idx_source_participant_contacts_contact ON source_participant_contacts(contact_id,record_id);

-- Durable account walk state, independent of keyword and semantic recipes.
CREATE TABLE contact_projection_progress (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 connection_generation INTEGER NOT NULL CHECK(connection_generation>=0),
 after_record_id TEXT NOT NULL DEFAULT '',
 enumerated INTEGER NOT NULL DEFAULT 0 CHECK(enumerated IN (0,1)),
 last_success_at INTEGER
);

CREATE TABLE contact_identifier_reconcile (
 kind TEXT NOT NULL CHECK(kind IN ('email','phone')),
 normalized_value TEXT NOT NULL,
 after_record_id TEXT NOT NULL DEFAULT '',
 queued_at INTEGER NOT NULL,
 PRIMARY KEY(kind,normalized_value)
);

INSERT INTO schema_migrations(version,applied_at) VALUES(24,unixepoch()*1000);
