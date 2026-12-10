# Apple Contacts — detail AGENTS.md points to

See also: [Apple Contacts design](../designs/contact-card-source-storage.md) and
[browser-session sources](../designs/browser-session-sources.md).

### Apple Contacts

- `IcloudContactsSourceConnector` (`src/connectors/apple-contacts/browser/connector.ts`) and
  `src/main/appleContactsSourceDriver.ts`, migration 018's `apple_contacts_*` tables. Brief reads the iCloud address
  book in the Brief-owned Chrome only. Task 17.10 of `add-browser-session-sources` removed the local
  `Contacts.framework` reader and its native binding.
- 1 Apple Account sign-in in Chrome connects Apple Mail, Apple Contacts, Apple Calendar and Apple Notes (D12). Brief
  can connect only 1 Apple Account. No Contacts or other macOS grant is necessary.
- With Advanced Data Protection on, the Apple sources stop.
- At the upgrade, Brief shows a notice, then removes the records that it read on this Mac through the existing
  source-scoped deletion (D9, step 5). The apps on the Mac and the data at Apple do not change.
- The iCloud client builds each card from its vCard in the shape of `rawContact.ts`, which keeps the names of
  `Contacts.framework` (CNContact, CNGroup) because the stored payload kept them. `source-mapper.ts` maps it into the
  source contract.
- A card's identity is its iCloud contact id within the account; source cards are never merged with each other (people
  are consolidated above them, see "Contacts"). Cards appear on `/apple-contacts`.
- **Reads** use the iCloud `addressbook` call. Each run reads every card and commits it in pages of upserts, up to
  `CONTACTS_SNAPSHOT_MAX_CARDS` cards and `CONTACTS_SNAPSHOT_MAX_BYTES`.
- **Removals** come only from the change set's deletes after the committed sync token. A complete read is not snapshot
  authority: a short or incomplete list deletes nothing. A removed card is kept as a historical card, marked Deleted at
  source, and withdrawn from current card recognition and Known status (retain-deleted-source-records). Removals are
  not proven: no real removal was available (task 15.9).
- **Groups.** Brief imports iCloud contact groups, their memberships and reported deletions. It applies those changes to the stored groups and saves the resulting group list before advancing the import checkpoint. If a group is malformed, Brief preserves the stored facts for that group.
- The Contact-only sources (`'apple-contacts'`, `'google-contacts'`) are excluded from `RowContentSource` in
  `src/shared/web/types/contacts.ts`: they never appear in a Content row list. A source that emits both kinds is listed
  in both types.
- **Fixture.** `BRIEF_CONTACTS_FIXTURE=1` selects the fixture iCloud Contacts pages
  (`src/connectors/apple-contacts/browser/__fixtures__/contactsWeb.ts`) in the test Chromium (D10).

- **Set-aside contacts** (make-source-imports-resilient group 12; `browser/client.ts`, `shapes.ts`). Apple Contacts
  sets aside 1 `contact` at a time. It has no container kind: an address book has no parts.
  - Each card of a card page is checked on its own. A card of another form, for example an IM entry with no user name,
    is set aside as 1 contact (`apple-contacts-card-unreadable`), and the other cards are stored. Many such cards in 1
    read still stop the account as a changed page.
  - A card id that the address book lists and that the card pages do not give is set aside
    (`apple-contacts-card-missing`) when the sync token is the same before and after the read. A changed sync token
    keeps the retry of the whole read.
  - Retry unit: the next full read of the cards. A due contact that the read gives in its normal form is stored and
    leaves the list. A due contact that the address book no longer lists leaves the list with no change.
  - A card page that fails for ever stays a failure of the source.
  - A scheduled run commits at most 25 pages of 100 cards. The checkpoint keeps the read position with the sync token of
    its read, so the next run with the same token goes on from that position. A changed token starts the read again.
