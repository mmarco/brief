# Sources: the shared model — detail AGENTS.md points to

See also: [the source contract](../designs/new-model-source-contract.md), [attachment filenames](../designs/attachment-filenames.md), [reader media](../designs/reader-media.md).

Per-source detail: [Gmail](gmail.md), [Google sign-in, Calendar and Contacts](google.md),
[Google Drive](google-drive.md), [Microsoft sign-in](microsoft.md), [Outlook Mail](outlook-mail.md), [Teams](teams.md),
[Apple Mail](apple-mail.md), [Apple Notes](apple-notes.md), [Apple Contacts](apple-contacts.md),
[Apple Calendar](apple-calendar.md), [iMessage](imessage.md), [WhatsApp](whatsapp.md),
[Obsidian](obsidian.md), [Slack](slack.md).

Thirteen sources are read, read-only, into per-source SQLite tables: Gmail, Google
Calendar, Google Contacts, Apple Mail, Apple Notes, Apple Contacts, Apple
Calendar, iMessage, WhatsApp, Obsidian vaults, Google Drive, Slack and Outlook
Mail (`SOURCE_KINDS` in `src/source/kinds.ts`).
Content (`/content`) inspects them per source; Search and Ask share one engine
(`src/db/rag/`); Contacts are people consolidated from every source
(`src/db/contacts/contactClustering.ts`); Ask's calendar range and a Contact's
Next event read both calendars (`src/db/source/sourceCalendar.ts`,
`src/db/contacts/contactUpcomingEvents.ts`).

## Sources: the shared model

- **Activation is explicit.** A stored credential, a macOS grant, a saved
  permission preference or retained records never enable a source account;
  only Connect or Reimport does. Boot resumes only accounts the user enabled
  (`bootConnectorPlan`, `src/main/bootConnectors.ts`). Apple Contacts also needs
  the native binding loaded and `permissions.contacts === 'granted'`
  (`addressBookConnected`); without both, an enabled account does not resume.
- **Absence is never deletion.** Each source marks a record deleted only on
  its own explicit evidence (below). Empty, partial, refused or fenced walks
  change nothing.
- **Source deletion keeps and marks; only Brief's own Delete removes**
  (retain-deleted-source-records). A record a source proves deleted keeps every
  acquired version and held copy, labelled Deleted at source in Search, Content
  and Ask and absent from active views. Delete from Brief, or account Delete,
  removes it and its Ask source evidence; an individually deleted identity is
  suppressed against sync, Reimport and reconnect. See
  source record lifecycle.
- **Read-only acquisition.** Acquisition never writes to a provider or to a
  local store; every local store (Messages, the Obsidian vault) is opened
  read-only, and a browser-session import never marks mail read. Brief writes
  to a provider only through a separate writer that the user's explicit action
  starts: mail compose (Gmail, Outlook Mail, Apple Mail), Slack and WhatsApp
  sending and reactions, Messages sending, and message stars. Each writer is
  separate from acquisition ([gmail.md](gmail.md), [outlook-mail.md](outlook-mail.md)).
  Disconnect ends nothing at the provider.
- **Continuous sync** (`src/main/sourceSyncScheduler.ts`, migration 026): finite,
  resumable checks run while Brief is open, coordinated with boot, Connect,
  Reimport, Retry, file batches and Disconnect. A completed check is not
  attachment or Search/Contact projection completion; Settings and Content show
  those separately. Obsidian and Apple Notes are checked about every minute
  and Slack about every 30 s (`src/main/sourceSyncCadence.ts`); each vault runs on its own
  `obsidian` lane, and Outlook Mail accounts share one `microsoft` lane. A check that could not run yet (Slack paused by Slack)
  returns `deferred { notBefore }`: only the next time moves, with no failure
  count or success change. Scheduled runs commit up to `SCHEDULED_COMMITTED_PAGES` (25,
  `src/main/sourceWorkBudget.ts`) pages per dispatch. **A run without progress
  is ended** (refactoring-roadmap-2026-10 D9): a backfill run that reports
  nothing for `BACKFILL_PROGRESS_DEADLINE_MS` (10 min,
  `src/main/workers/backfill-client.ts`; `BRIEF_BACKFILL_PROGRESS_DEADLINE_MS` may
  only lower it) fails with `run-stalled`, its committed pages stand and the
  existing backoff plans the next check (see "Native bindings, Electron and
  helpers", `UtilityClient`). Suspend/resume and quit
  fence work. No daemon, provider write or permission prompt; native change
  notifications are deferred. A re-delivered live record whose input hash,
  normalization version and payload hash are all unchanged writes no record
  row and moves no attention generation; its sighting is still recorded
  (`src/index/sourceIngestion.ts`, stop-unchanged-source-rewrites D1). Source changes refresh mounted views but never
  rewrite a saved Ask copy. Evidence: `docs/validation/continuous-source-ingestion.md`.
- **Private file copies** live in `<userData>/source-files/<source>/<account>/`
  (Obsidian is the exception: it keeps none, and its embedded media is
  displayed from the vault through `sourceFileSafety.ts`'s vault mode, D104),
  driven by durable file jobs, one at a time in the backfill worker, with no
  application size cutoff. Bytes never cross renderer IPC and the renderer never
  names a path: stored IDs resolve Reveal paths. The narrow decoder exception
  is `brief-media://content/<ephemeral-grant>/<opaque-resource-id>`: main
  resolves a verified descriptor, bound to the issuing trusted top frame and
  selected live record, and streams local bytes with bounded ranges directly
  to Electron's image/audio/video decoder. Raster/audio/video derivatives
  use the same authority; raw SVG/PDF have no decoder URL. A PDF's separate
  window/session has one verified document capability and hash-pinned local
  assets. Media jobs reserve a 2 GiB disposable cache budget, enforce finite
  input/pixel/page/output/time/thread limits and monitor owned native/PDF RSS
  against an aggregate 1 GiB target (250 ms sampling, not a V8 allocation cap).
  Last-lease release and deletion terminate/await owned children before cleanup.
  Cache bytes never replace originals. URLs/paths/bytes never enter Ask, Search
  or saved copies. No byte buffer crosses IPC. An owner-bound preparation token
  cancels pending legacy verification on reader cleanup; refresh hints coalesce.
  Grants are released on reader
  cleanup and revoked on deletion/replacement/window loss; retained copies
  remain readable after keep-disconnect. Shared mechanics:
  `src/main/storage/sourceFileStore.ts` (`publishSourceFiles`). Copies use safe readable
  filenames directly in the account folder, without attachment subfolders.
  `src/shared/node/sourceFileName.ts` owns sanitizing, extensions and duplicate
  suffixes: source message local minute (`YYYY-MM-DD HH-mm`), then a short
  attachment ID only on another collision. Durable reservations in
  `src/db/source/sourceFileNames.ts` freeze names across retries/timezone changes;
  exclusive hard-link publication cannot overwrite an existing file. Retired
  collision keys remain reserved until account deletion, so stale work cannot
  reuse a name. Original source names and bytes remain unchanged.
  Generic iMessage `.pluginPayloadAttachment` and inconclusive extensionless
  names use bounded PNG/JPEG/ICO header evidence (`sourceFileType.ts`), never
  conversion or general-purpose parsing; unknown payload suffixes stay intact.
  Main's `sourceFileNaming.ts` gives legacy opaque copies readable names on
  first Reveal, including retained disconnected accounts, without acquisition.
  Its durable relocation journal retains the old verified copy through commit;
  main recovers only unfinished journal entries at boot, in bounded batches.
  File cleanup checks reservation inode/device ownership and current paths.
  A copy with no byte
  progress for five minutes fails for Retry (`src/main/storage/sourceFileProgress.ts`);
  one interrupted by quit or Cancel returns to pending. Retry starts a new
  transfer (no byte-range resume). Document extraction and OCR are deferred.
- **Import windows:** where the user picks how far back the first import reaches
  (3, 6, 12 or 24 months), the choices come from the one module
  `src/shared/web/backfillWindow.ts`; Gmail, iMessage, Apple Mail, WhatsApp,
  Slack and Outlook Mail store theirs in `gmail-config.json` /
  `imessage-config.json` / `apple-mail-config.json` / `whatsapp-config.json` /
  `slack-config.json` / `outlook-mail-config.json` (`connectors/*/config.ts`).
- **A body over the 32 MiB source envelope budget** is marked and skipped, keeping
  its private copy (`mail-body-envelope-limit`), so later bodies still hydrate.
- **Content detail views are per source.** `InspectionDetail`
  (`src/shared/web/sourceInspection.ts`) is a union with one type per source, and
  `src/renderer/src/components/content-detail/SourceDetailView.tsx` picks the
  source's own view through an exhaustive switch. Shared parts (`DetailParts.tsx`)
  hold no source rules. Never add a field to every detail, or an empty
  `[]`/`null` to fit one shape; a new source adds its own detail type, reader and
  view. The list row (`InspectionItem`) stays common. `/content/:id` ids are
  percent-encoded through `src/renderer/src/lib/openContent.ts`, the one owner of
  that route shape.
  `ReceiverParties.tsx` groups stored To/Cc/Bcc values for mail and message
  readers into comma-separated rows with a measured two-line disclosure
  (focus on a clipped Contact link opens it); calendar, notes and Obsidian
  retain the generic `Parties` renderer. Every party renders through
  `PartyName` (`DetailParts.tsx`): a verified Contact's name linking to it,
  the user as "Me", each with the recorded identity on hover. The
  full-page title sticks flush below top-bar Search, while the Inbox title
  sticks below its own reader toolbar.
- **Keep/delete Disconnect.** Disconnect requires an explicit
  `retention: 'keep' | 'delete'`; a missing or unknown choice never deletes
  (`DisconnectDialog`). Both modes disable the account first (generation++),
  atomically with a retention-operation journal (the whole Google group in
  one transaction), cancel and settle the run, and release the account's
  local state. Keep retains records, versions, copies, Ask source evidence and checkpoints. Delete marks accounts `deleting` and
  removes records, retained versions and their Ask source evidence page by page in the backfill worker (`delete-source-data`),
  cleans journaled files and resets checkpoints; every stage is journaled and
  boot replays it. Content hides accounts whose deletion is pending, and
  reconnect is refused until it finishes. `brief:deleteSourceData` deletes
  retained data later. Every source goes through `src/main/sourceRetention.ts` +
  `src/db/source/sourceRetention.ts` (`MIGRATED_SOURCES`, all thirteen); each module
  (`src/main/sources/`) supplies its own quiesce, release, file cleanup and, for
  Apple Contacts, the `settle` stage that waits for the Contact projection.
  `RETENTION_POLICIES` add what a source needs at begin and finish: Apple Mail
  and Notes advance their store's control generation, and `adoptLegacyDeletions`
  finishes an older build's Contacts journal at boot. A source with several
  accounts (Apple Calendar, Mail, Notes, WhatsApp, Slack, Outlook Mail) may disconnect one; the others keep
  importing. A local stage failure leaves the accepted operation pending; boot
  continues unrelated sources and replays the original choice. Database failures
  propagate to the startup error handler. Settings exposes pending keep separately
  from pending delete; `brief:retrySourceRetention` takes only the saved operation
  id. Pending operations fence conflicting Connect/Reimport and Google sign-in;
  independent Apple accounts remain usable. A pending Google operation fences
  only its own Google account, and a pending operation of every other source,
  Apple's included, only its own account, by id or key (`retentionConflict`),
  so a sibling account keeps connecting. The
  four Google sources of ONE Google account disconnect together
  (`disconnectSources` with `{ accountKey }`; a Google Disconnect without an
  account is refused with `account-required`), and other Google accounts keep
  importing. The retention `release` port receives the operation's
  `RetentionScope` (`accountKeys` from every member). Only Gmail's release
  clears the Google account's live row state, and only when
  `googleSiblingEnabled(db, key)` finds no enabled sibling app of that Google
  account (`src/main/sources/google/retention.ts`). No token exists to revoke.
  A Microsoft source's Disconnect must name its account (`account-required`)
  and revokes nothing at Microsoft ([Microsoft sign-in](microsoft.md)). When no
  other account of a provider stays connected, Disconnect removes the
  provider's site data from the Brief-owned Chrome profile
  ([browser-session sources](../designs/browser-session-sources.md#disconnect-and-the-upgrade)).
- **Saved chats keep their questions and answers through Disconnect**; Delete
  removes the account's Ask source evidence and citations show Deleted from
  Brief (replacing D50's surviving copies): see "Ask".

## Browser-session path

11 sources sign in, read and write through 1 Brief-owned Google Chrome profile: Gmail, Google Calendar, Google Contacts, Google Drive, Outlook Mail, Slack, WhatsApp, Apple Mail, Apple Contacts, Apple Calendar and Apple Notes. iMessage and Obsidian do not use it. Task group 17 of `add-browser-session-sources` removed every earlier path of these sources. Each source page below describes its browser-session reads, writes and limits. Reference: [browser-session sources](../designs/browser-session-sources.md).
