-- add-multiple-google-accounts: the user's own addresses (every Google
-- account Brief holds, src/db/ownAddresses.ts) are never Contacts. This table
-- is the set the Contact projection last applied; each pass compares it with
-- the current set and re-projects the records that mention an address that
-- joined or left it, then rewrites it. Derived state only: a full
-- re-enumeration republishes every record with the current set anyway.
--
-- A new table and nothing else: no precheck, and foreign keys stay on. It
-- starts empty, so an upgraded profile's first Contact pass re-projects every
-- record that mentions the user's existing Google address, which is how that
-- address stops being a Contact.
CREATE TABLE contact_own_addresses (
  address TEXT PRIMARY KEY
) WITHOUT ROWID;

INSERT INTO schema_migrations(version, applied_at) VALUES (40, unixepoch() * 1000);
