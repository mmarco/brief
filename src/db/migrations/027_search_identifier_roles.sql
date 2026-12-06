-- Increment 12 (metadata-aware retrieval): participant filters compare the one
-- shared normalized value (src/shared/node/identifiers.ts) and can match the
-- importing account's own party. Both retrieval legs constrain through this
-- table. Existing rows keep a NULL normalized_value until
-- upgradeSearchIdentifiers (src/db/sourceSearchIndex.ts) rewrites them in
-- place; there is deliberately no recipe bump, which would blank keyword
-- search until a rebuild. Derived data only, no source change.
ALTER TABLE search_identifiers ADD COLUMN normalized_value TEXT;
ALTER TABLE search_identifiers ADD COLUMN self INTEGER NOT NULL DEFAULT 0 CHECK(self IN (0,1));
ALTER TABLE search_identifiers ADD COLUMN resource INTEGER NOT NULL DEFAULT 0 CHECK(resource IN (0,1));
CREATE INDEX search_identifiers_normalized ON search_identifiers(kind,normalized_value,role,record_id);
CREATE INDEX search_identifiers_self ON search_identifiers(role,record_id) WHERE self=1;
INSERT INTO schema_migrations(version,applied_at) VALUES(27,unixepoch()*1000);
