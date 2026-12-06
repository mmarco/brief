-- read-contacts-through-identities: every reader associates a record's parties
-- with Contacts through their identities (src/db/contactRelations.ts), card or
-- not, read live. The stored card-match table, which held a row only when a
-- card carried the party's address, and the queue that kept it current have
-- no reader and no writer left.
--
-- Derived tables only: dropping them changes no source record, card,
-- identity, decision, redirect or chat. source_participant_contacts is a child
-- table nothing references and contact_identifier_reconcile references
-- nothing, so no precheck is needed and foreign keys stay on. Their indexes go
-- with them.
DROP TABLE source_participant_contacts;
DROP TABLE contact_identifier_reconcile;

INSERT INTO schema_migrations(version, applied_at) VALUES (43, unixepoch() * 1000);
