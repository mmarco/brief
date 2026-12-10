# Apple Notes — detail AGENTS.md points to

See also: [Apple Notes design](../designs/notes-source-storage.md) (it records the earlier local path) and
[browser-session sources](../designs/browser-session-sources.md).

### Apple Notes

- `IcloudNotesSourceConnector` (`src/connectors/apple-notes/browser/connector.ts`), `appleNotesRepository`
  (`src/db/apple/appleNotes.ts`) and `src/main/appleNotesSourceDriver.ts`, migration 016. Brief reads iCloud Notes in
  the Brief-owned Chrome only. Task 17.10 of `add-browser-session-sources` removed the local reader of
  `NoteStore.sqlite`.
- 1 Apple Account sign-in in Chrome connects Apple Mail, Apple Contacts, Apple Calendar and Apple Notes (D12). Brief
  can connect only 1 Apple Account. No Full Disk Access or other macOS grant is necessary.
- With Advanced Data Protection on, the Apple sources stop.
- At the upgrade, Brief shows a notice, then removes the records that it read on this Mac through the existing
  source-scoped deletion (D9, step 5). The apps on the Mac and the data at Apple do not change.
- **Walks.** Reads use the CloudKit zone sync of the `Notes` zone with body decoding (`notedata.ts`). The first walk
  starts with no sync token and reads every record; each later walk reads only what changed after the committed token.
  A walk commits 1 page at a time with the token after it; a page over the byte limit (`APPLE_NOTES_BATCH_BYTES`) is
  split, and a single note never is.
- **Deletion.** Only the zone sync's own proof removes a held note: a record that the sync gives as deleted, or a note
  moved to Recently Deleted. The note is marked Deleted at source and its acquired content is kept
  (retain-deleted-source-records). A note that a page does not name stays held: absence is never evidence.
- Preview never substitutes for a body; body statuses and null dates stay truthful. A note with a table or a drawing
  decodes in part, and its text is stored (record).
- **Open link.** The open-in-source link of a note is `https://www.icloud.com/notes/note/<token>` (`icloudNoteLink`).
  The token is standard base64, with its padding and not percent-encoded, of `Private::Notes::currentUser::<record
  name>`. The link opens in the user's own browser, where the user must be signed in to iCloud. In the hidden probe the
  link selected a note of the folder that the app opens first, and no note of another folder
  (record). A note imported before this
  link keeps the link to the Notes app until the note changes or the user runs Reimport.
- **Fixture.** `BRIEF_APPLE_NOTES_FIXTURE=1` selects the fixture iCloud Notes pages
  (`src/connectors/apple-notes/browser/__fixtures__/notesWeb.ts`) in the test Chromium (D10).

- **Set-aside notes** (make-source-imports-resilient group 14; `browser/client.ts`, `connector.ts`). Apple Notes sets
  aside 1 `note` at a time. It has no container kind: notes are read from 1 zone.
  - A record with a per-record error, a record of another form, a note with no content field, a field that is not
    `ENCRYPTED_BYTES`, and a body asset that iCloud refuses set that note aside (`apple-notes-note-unreadable`). A body
    asset that answers 5xx after the retries sets it aside as `apple-notes-note-unavailable`. The page commits with the
    other notes and the sync token after it.
  - Many notes of another form stop the account. 5 dead note bodies in a row end the run as `icloud-unavailable`. A zone
    answer or a folder of another form still stops the account.
  - Retry unit: a record lookup. A note that reads is stored and leaves the list. A key that iCloud no longer finds
    leaves the list and deletes nothing.
  - A failed run no longer writes the error phase. The phase stays importing or complete.
