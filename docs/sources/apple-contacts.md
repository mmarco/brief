# Apple Contacts — detail AGENTS.md points to

See also: [Apple Contacts design](../designs/contact-card-source-storage.md).

The existing Contacts grant also reads native Groups and member identifiers.
The native snapshot is byte-bounded, streams member IDs with bounded cancellation
points, and reports partial enumeration explicitly. Only a verified complete
snapshot replaces imported membership; source cards and native keys stay distinct.
Group names, membership and deletion remain read-only in Brief, with a separate
local attention preference. Validation.

### Apple Contacts

- `AppleContactsSourceConnector` and `src/main/appleContactsSourceDriver.ts`,
  migration 018's `apple_contacts_*` tables, through the `Contacts.framework`
  binding (`src/connectors/apple-contacts/native/`).
- The account is the unified local Contacts store, not an Apple ID. A card's
  identity is its exact native CNContact identifier within that account; a
  replacement native key is a new source card, and source cards are never
  merged with each other (people are consolidated above them, see "Contacts").
- Verified, nonempty, stable full-store snapshots publish atomically
  (`source-snapshot.ts`); empty, partial, changed, unauthorized and over-limit
  reads preserve the previous cards. A card absent from a verified snapshot is
  kept as a historical card, marked Deleted at source, and withdrawn from
  current card recognition, imported Group membership and Known status
  (retain-deleted-source-records). Cards appear on `/apple-contacts`.
- The Contact-only sources (`'apple-contacts'`, `'google-contacts'`) are
  excluded from `RowContentSource` in `src/shared/web/types/contacts.ts`: they never appear in
  a Content row list. A source that emits both kinds is listed in both types.
- **The `.mm` binding is sectioned** (§1 helpers, §2 readers, §3 reserved for
  writers, §4 keys, §5 predicates, §6 entry points, §7 Init). Every reader
  checks `isKeyAvailable:` first: reading a key missing from `AllReadableKeys()`
  raises `CNPropertyNotFetchedException` and ends the whole fetch, which no
  fixture can catch.
