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
temporary first slide, first tab or provider thumbnail; its Open action opens
the original in the browser. Slides and Sheets previews require their APIs
enabled in the same Cloud project as Drive. Consent uses the restricted
`drive.readonly` scope per account, asked for in the one Google consent beside
Gmail, Calendar and Contacts (google-grant-access-to-all); the Drive row in
Settings carries the remote-search disclosure. Google Workspace administrators may also
have to allow the OAuth client in API controls. Keep this remote-query exception
visible when changing Search privacy copy or tests.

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
current text read-only: Docs and Slides exported as `text/plain`, Sheets as
`text/csv` (the first tab, always partial), `text/*`, JSON, XML, YAML and CSV
downloaded with `alt=media`; any other type is `unsupported` and nothing is
fetched. Text is capped at `DRIVE_READ_MAX_BYTES` (2 MiB, `partial` when cut);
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
