# Apple Notes — detail AGENTS.md points to

See also: [Apple Notes design](../designs/notes-source-storage.md).

### Apple Notes

- `AppleNotesSourceConnector`, `appleNotesRepository` (`src/db/apple/appleNotes.ts`)
  and `src/main/appleNotesSourceDriver.ts`, migration 016.
- **NoteStore.sqlite is opened READ-ONLY** (`src/connectors/apple-notes/notestore.ts`,
  `readonly: true, fileMustExist: true`). If a feature ever needs to write, copy
  the file first.
- Native store/account/note identity, bounded keyset pages; a note is marked
  Deleted at source, its acquired content kept, only on an explicit verified
  deletion flag (retain-deleted-source-records). Preview never substitutes for a
  body; all six body statuses and null dates stay truthful. See
  [design and evidence](../designs/notes-source-storage.md).
- **A scheduled check of an unchanged store reads no note**
  (stop-unchanged-source-rewrites D3). Each walk records a store stamp in its
  checkpoint when it begins: size, mtime and inode of `NoteStore.sqlite` and
  its `-wal` file, taken by `stat` without opening either
  (`noteStoreStamp`, `source-reader.ts`). A scheduled check passes
  `skipWhenUnchanged`; when every account's last walk completed and the stamp
  still matches, it reports each account completed without beginning an
  operation or reading a note, recording every account's check in one
  transaction. Boot resume, Connect and Reimport always walk. Notes' own WAL
  activity (iCloud, checkpoints) only causes extra walks. Such a check does
  not notice a revoked Full Disk Access grant while the store is unchanged;
  the FDA watcher, the next boot resume (which always walks) and any store
  change surface it, and an unchanged store has nothing new to miss.
- A walk commits one read page of up to 20 notes per envelope, so one
  transaction, receipt and checkpoint per page; a page over the byte limit
  (`APPLE_NOTES_BATCH_BYTES`) is split in halves, and a single note never is.
