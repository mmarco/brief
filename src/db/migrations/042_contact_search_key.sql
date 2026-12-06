-- read-contacts-through-identities: each identity's folded search words, the
-- text the people resolver (src/db/personResolution.ts) matches typed names,
-- addresses and phone digits against. Written in JS by `searchKeyFor`
-- (src/db/contactIdentityNames.ts, the one owner of the folding rule) whenever
-- an identity is recorded or renamed.
--
-- It lives on the identity, not the Contact, so a split, merge or undo never
-- rewrites it: the resolver joins to the current Contact at query time.
--
-- A new nullable column and its partial index, nothing else: no precheck, foreign keys stay on,
-- no row changes. An upgraded profile starts with every key NULL; the Contact
-- pass in the backfill worker fills them in bounded pages, and until a key is
-- filled the resolver matches that Contact's display name as Search did
-- before. A later change to the folding rule resets the keys to NULL in a new
-- numbered migration, and the same fill runs again.
ALTER TABLE contact_identities ADD COLUMN search_key TEXT;
-- The rows the fill still has to write, so the fill and the projection's
-- pending count find them without scanning every identity. Empty once filled.
CREATE INDEX idx_contact_identities_unkeyed ON contact_identities(identity_kind,identity_value) WHERE search_key IS NULL;

INSERT INTO schema_migrations(version, applied_at) VALUES (42, unixepoch() * 1000);
