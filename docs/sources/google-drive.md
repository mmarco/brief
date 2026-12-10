# Google Drive — detail AGENTS.md points to

See also: [Search and Ask chats](../designs/search-ask-chats.md).

**Keep and Delete** (WS-09 contract reconciliation). Disconnect stops online
Search, acquisition and new file reads and invalidates active previews. Keep
preserves metadata, explicitly read sanitized text and all source-owned cited
versions across restart under their existing lifecycle rules; Access lost
remains excluded from new Search/Ask and tool replay. Delete purges that
account's text, versions and source-bearing Ask evidence while preserving
generated answers with Deleted from Brief citations. Neither choice retains
the original binary or transient preview bytes. See lifecycle evidence.

Drive stores names, descriptions, ownership, dates and links, never local file
copies. A file's text enters Brief only through an explicit read (below); until
then local Search and Ask see its metadata only. While Search
is open (the dropdown or `/search`), it automatically sends the typed query to
Google for connected Drive accounts after a 300 ms pause, so Google can match
file contents. Online matches join the Content rows with no excerpt, beside one
line saying Drive matches come from Google (search-ask-together, D111); that
line is the disclosure and must stay visible. Content can request a
temporary provider thumbnail; its Open action opens the original in the
browser. The first-slide image and the first-tab cells have no recorded web-app
call yet, so the preview shows the file's thumbnail
(`src/connectors/google-drive/browser/liveClient.ts`). The Google sign-in
connects Drive with Gmail, Calendar and Contacts (add-browser-session-sources
D13). The notice before the sign-in has the Drive disclosure, and the Drive row
in Settings carries the remote-search disclosure. Keep this remote-query
exception visible when changing Search privacy copy or tests.

**Removal and Access lost** (complete-uat-ws05-search-drive, REV-28, migration
085). A change Google reports removed is checked with `getFile`. A file the
account still reaches but trashed stays a `delete` (Deleted at source). A file
confirmed not found or forbidden becomes an `access-lost` mutation; ingestion
asks the Drive repository (`unreachableState`): the account's own file
(`owned_by_me`, or for files acquired before 085 the account's address among
the stored owners) is Deleted at source, anything else (shared with the
account, or in a shared drive) is **Access lost**. Google cannot tell an
owner's deletion of a shared file from unsharing; Access lost is the accepted,
privacy-preferring reading (user decision 2026-10-23). Access lost keeps the
record and its versions but leaves Search, Ask's tools and replay into later
model requests; citations and Content detail still show it, labelled. Offline,
an expired login, a rate limit or any other failure throws and changes nothing.
Regained access restores the record as current.

**Explicit reads** (complete-uat-ws05-search-drive, REV-17/18, migration 085).
When the user asks Ask about a Drive file's contents, the model may call
`get_record` with `read_files: true`. Main (`src/main/google/googleDriveReadFile.ts`,
reached through `ToolDeps.readDriveFile`) checks the record is a current, live
Drive record of an enabled, idle account, reads its metadata, then fetches the
current text read-only in the account's page: Docs and Slides exported as
`text/plain`, Sheets as `text/csv` (the first tab, always partial), and
`text/*`, JSON, XML, YAML and CSV downloaded. An export or a download is a
browser download to Google's own export or download address: the page reads
the body in memory and cancels the navigation, so Chrome writes no file. Any
other type is `unsupported` and nothing is fetched. Text is capped at `DRIVE_READ_MAX_BYTES` (2 MiB, `partial` when cut);
Google's export-size refusal is `too-large`. If the file's `version` moved
during the read, nothing is stored (`changed`). The text and its metadata are
committed as one upsert through ordinary single-record `SourceIngestion`, like
an online hit (`resolveDriveHit`), so the record gains an acquired version and
is re-indexed. The text is kept (`google_drive_files.read_body`, bound to
`read_provider_revision`) only while Drive reports that version: the
repository's `carryForward` keeps it for a same-version delivery, and any newer
version (a rename too, `gstack-shortcut(dec-drive-version-staleness)`) drops it
from the current record while the version that held it keeps it for citations.
No original file, export file or preview bytes are kept. Tool activity says
"Read from Google Drive · sent to <model>", and the Settings Drive row
discloses reads. A failed, offline or refused read stores nothing and changes
no lifecycle. Deleted at source and Access lost records are never fetched
again.

## How Drive reads

Drive reads through the account's signed-in Drive page (add-browser-session-sources D5, D15; `src/connectors/google-drive/browser/client.ts`). Reference: [browser-session sources](../designs/browser-session-sources.md).

- The client observes 1 call of the Drive app to its own service, and reads the Drive API v3 in the page with the same session headers. The header values never leave the page. Each request is checked against `GOOGLE_DRIVE_READ_CALLS` or `GOOGLE_DRIVE_MEDIA_CALLS`.
- Changes come from the change list with its tokens and its removals. A change token of an earlier browser form answers `page-expired`, and the connector walks the corpus again.
- Online search, preview, the file read for Ask, hit resolution and access checks also run in the account's page (D15, `src/main/google/googleDriveBrowserLive.ts`).
- Drive has no history window: Brief reads the metadata of every file that the account can access. On the real account that was 29,568 files (record).
- A file whose owner turned off downloads gives `permission-denied`. Google's virus-scan warning for a large file gives `unavailable`. A quota 403 gives `rate-limited`. A Sheets export is not proven on a real account.

## Set-aside files and shared drives

Make-source-imports-resilient 7.2 to 7.5 (`source-connector.ts`, `src/main/googleDriveSourceDriver.ts`):

- A file with an empty name is imported as "Untitled file".
- A file entry or a change of another form, and a change with no file id, is set aside as 1 file. The other entries of the page are stored. Many entries of another form in 1 run still stop the account as a changed page.
- A removed file whose read Google does not answer after the retries is set aside, and the change page commits. 5 in a row end the run as `google-drive-unavailable`.
- A shared drive whose lists Google refuses (a 403 that is not a quota, or a 404) or does not answer is set aside as 1 shared drive. My Drive and the other shared drives are still read at every run, and the check completes. A refusal of My Drive or of the whole Drive stays `google-drive-permission-denied`, which blocks the Drive schedule until the user acts.
- Retry: each run first reads the due files again by id. These retries run only in the My Drive corpus. A file that Google no longer gives or refuses goes into the access-lost path above. A set-aside shared drive is not read before its wait ends; then its walk is its retry. A shared drive that the drive list no longer gives leaves the list.
- The Drive row reads a failure from the sync status and the catalog of failure texts. It keeps no failure note in memory.
