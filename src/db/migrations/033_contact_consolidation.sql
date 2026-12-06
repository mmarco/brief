-- Consolidated Contacts (openspec canonical-contact-dedup, user decision
-- 2026-09-22). A Contact becomes a person rather than a card: card identifiers
-- and the participants of every other source record gather into one Contact on
-- stated evidence, and the user can take any of it apart.
--
-- Everything here is derived from the source records EXCEPT contact_decisions
-- and contact_identity_kinds, which are the user's own choices. No source
-- table, account, checkpoint, credential or private file is written by this
-- feature. Additive only; there is no down migration.

-- Cards may now share a Contact (the landline rule is reversed by user
-- decision 2026-09-22), so `contact_source_cards.contact_id` loses its UNIQUE
-- key and keeps everything else, including the UNIQUE(record_id,contact_id)
-- that source_participant_contacts references. Documented table rebuild;
-- the migration runs with foreign keys off and is foreign-key checked before
-- it commits. Rows are carried over untouched: this is not a re-import.
CREATE TABLE contact_source_cards_new (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 source TEXT NOT NULL CHECK(source IN ('apple-contacts','google-contacts')),
 contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
 projected_name TEXT NOT NULL,
 source_revision INTEGER NOT NULL CHECK(source_revision>0),
 connection_generation INTEGER NOT NULL CHECK(connection_generation>=0),
 updated_at INTEGER NOT NULL,
 UNIQUE(record_id,contact_id)
);
INSERT INTO contact_source_cards_new SELECT record_id,account_id,source,contact_id,projected_name,
 source_revision,connection_generation,updated_at FROM contact_source_cards;
DROP TABLE contact_source_cards;
ALTER TABLE contact_source_cards_new RENAME TO contact_source_cards;
CREATE INDEX idx_contact_source_cards_account ON contact_source_cards(account_id,record_id);
CREATE INDEX idx_contact_source_cards_contact ON contact_source_cards(contact_id);

-- The node of consolidation. A card identity ('card', <card record id>) exists
-- so a card holding no email or phone still has one. A participant and a card
-- identifier with the same normalized value are the SAME identity, which is
-- why matching is membership here rather than a separate join.
CREATE TABLE contact_identities (
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('email','phone','handle','card')),
 identity_value TEXT NOT NULL CHECK(length(identity_value)>0),
 -- RESTRICT, like contact_source_cards: a Contact this projection holds is
 -- never collateral of a legacy wipe (see ORPHANED_CONTACT_SQL).
 contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
 -- NULL display_name is a Contact with no known name, titled by its own
 -- identity until an import supplies one.
 display_name TEXT,
 name_source TEXT NOT NULL DEFAULT 'none' CHECK(name_source IN ('card','record','none')),
 -- The folded name usable as merge evidence, or NULL when it is not (fewer
 -- than two tokens, generic, a service, or derived from the address).
 name_key TEXT,
 entity_kind TEXT NOT NULL DEFAULT 'person' CHECK(entity_kind IN ('person','service')),
 entity_reason TEXT NOT NULL DEFAULT 'person'
  CHECK(entity_reason IN ('card','address-pattern','one-way-bulk','person','user')),
 -- The whole explanation surface: which rule attached this identity to its
 -- Contact, and to which other identity. 'root' is the identity the Contact
 -- was built around.
 attached_rule TEXT NOT NULL DEFAULT 'root'
  CHECK(attached_rule IN ('root','same-card','shared-email','shared-phone','same-name','user-merge')),
 attached_to_kind TEXT,
 attached_to_value TEXT,
 first_seen_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 CHECK((attached_rule='root')=(attached_to_kind IS NULL)),
 CHECK((attached_to_kind IS NULL)=(attached_to_value IS NULL)),
 PRIMARY KEY(identity_kind,identity_value)
);
CREATE INDEX idx_contact_identities_contact ON contact_identities(contact_id);
CREATE INDEX idx_contact_identities_name ON contact_identities(name_key) WHERE name_key IS NOT NULL;

-- The user's decisions. Deliberately NOT foreign-keyed to contact_identities:
-- a decision outlives a disconnect that removes the identity and applies again
-- when the identity comes back. Pairs are stored in canonical order.
CREATE TABLE contact_decisions (
 a_kind TEXT NOT NULL CHECK(a_kind IN ('email','phone','handle','card')),
 a_value TEXT NOT NULL,
 b_kind TEXT NOT NULL CHECK(b_kind IN ('email','phone','handle','card')),
 b_value TEXT NOT NULL,
 decision TEXT NOT NULL CHECK(decision IN ('merge','split')),
 created_at INTEGER NOT NULL,
 CHECK(a_kind<b_kind OR (a_kind=b_kind AND a_value<b_value)),
 PRIMARY KEY(a_kind,a_value,b_kind,b_value)
);
CREATE INDEX idx_contact_decisions_b ON contact_decisions(b_kind,b_value);

-- A kind the user set, which outranks every guess and survives later merges
-- and splits. Same no-foreign-key rule as the decisions above.
CREATE TABLE contact_identity_kinds (
 identity_kind TEXT NOT NULL CHECK(identity_kind IN ('email','phone','handle','card')),
 identity_value TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('person','service')),
 set_at INTEGER NOT NULL,
 PRIMARY KEY(identity_kind,identity_value)
);

-- Where a Contact went when it lost a merge, so an existing citation, saved
-- Brief or link still opens the surviving Contact.
CREATE TABLE contact_id_redirects (
 old_contact_id TEXT PRIMARY KEY,
 contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
 created_at INTEGER NOT NULL,
 CHECK(old_contact_id<>contact_id)
);
CREATE INDEX idx_contact_id_redirects_target ON contact_id_redirects(contact_id);

-- One row. `dirty` gates the clustering pass so an unchanged graph costs one
-- read; `refused` records a graph over the node cap, which leaves the previous
-- clustering in place rather than holding a long write transaction.
CREATE TABLE contact_cluster_state (
 id INTEGER PRIMARY KEY CHECK(id=1),
 dirty INTEGER NOT NULL DEFAULT 1 CHECK(dirty IN (0,1)),
 node_count INTEGER NOT NULL DEFAULT 0,
 refused INTEGER NOT NULL DEFAULT 0 CHECK(refused IN (0,1)),
 last_run_at INTEGER,
 last_ms INTEGER
);
INSERT INTO contact_cluster_state(id) VALUES(1);

-- The projection dropped the display name every source already carries
-- (RetrievalIdentifier.name). It is what names a Contact with no card.
ALTER TABLE source_participant_identifiers ADD COLUMN display_name TEXT;

-- The identity this party belongs to, resolved once at projection time.
-- `normalized_value` stays exactly as it was (email and phone only, read by
-- the card match and the retrieval filters); these two carry the handle case
-- as well, so history, pruning and consolidation join on one exact key.
ALTER TABLE source_participant_identifiers ADD COLUMN identity_kind TEXT;
ALTER TABLE source_participant_identifiers ADD COLUMN identity_value TEXT;
CREATE INDEX idx_source_participant_identity ON source_participant_identifiers(identity_kind,identity_value)
 WHERE identity_kind IS NOT NULL AND self=0 AND resource=0;

INSERT INTO schema_migrations(version,applied_at) VALUES(33,unixepoch()*1000);
