# Google Drive files Specification

## Purpose

Make files accessible through a connected Google account findable in Brief without keeping their contents or copies on disk, with truthful online matching and optional, short-lived previews.

## Requirements

### Requirement: Read-only Drive access is an explicit source choice
Brief SHALL connect Google Drive per verified Google account only after the user grants the read-only Drive scope on Google's consent screen, which every Google consent asks for beside Gmail, Calendar and Contacts and where the user may decline it. Settings SHALL explain on the Drive row that metadata is stored locally, that Search automatically sends typed search words to Google for online file-content matching while Drive is connected, and that Ask can read a file's text when the user asks about that file, keeping that text until the file changes or the user deletes it from Brief. All Drive account connection, reconnection and disconnection controls SHALL live in the unified Settings screen; Content MAY link there when an account needs attention. A declined, missing or revoked grant SHALL not start acquisition, online search or a file read, and SHALL not affect that account's other Google sources or another account.

#### Scenario: Existing Google account adds Drive
- **WHEN** a user grants access to all for an existing connected Google account and approves Drive
- **THEN** that account's Drive source is enabled and begins importing metadata, and its existing Google sources keep running

#### Scenario: Access denied or revoked
- **WHEN** the Drive scope is declined, missing or later revoked
- **THEN** Brief shows an actionable access state, stops Drive acquisition, remote search and file reads for that account, and keeps any retained metadata and read text subject to the user's retention choice

#### Scenario: Disclosure names reads
- **WHEN** the user views a connected Drive row in Settings
- **THEN** it states that metadata is stored, that Search sends typed words to Google, and that Ask reads and keeps a file's text only when asked about that file

### Requirement: All accessible files have metadata records and only requested text
Brief SHALL acquire metadata for files the account can access in My Drive, Shared with me and shared drives. Each record SHALL preserve account-scoped file identity, name, MIME type, description when present, owner and parent information when available, whether the account owns the file when Google reports it, relevant created and modified times, size when available, the provider's file version, browser link and a truthful availability state. Acquisition SHALL store neither file text, exported Google Workspace documents, binary contents nor preview image bytes; a file's body SHALL report not imported until an explicit read stores its text. Text SHALL be stored only by an explicit read of that file, and only as sanitized text: never the original file, an export file or preview bytes. Metadata acquisition SHALL be paged and resumable; only an authoritative provider removal, trash state or loss-of-access signal SHALL make a record ineligible. An incomplete or failed scan SHALL not turn missing rows into deletions or access loss.

#### Scenario: Shared file and shared-drive file
- **WHEN** an account can access a file shared directly and a file in a shared drive
- **THEN** both appear as account-owned Drive records with their available metadata, without either file's contents being saved

#### Scenario: Interrupted import
- **WHEN** a page fetch fails after earlier pages committed
- **THEN** committed files remain browsable, progress says import is incomplete, and absent files are not treated as removed

#### Scenario: Explicit removal
- **WHEN** Google reports that a file the account owns was removed, trashed or is no longer found
- **THEN** it is retained as Deleted at source under source-record-lifecycle, without removing another account's independent record of the same file

#### Scenario: Shared file no longer reachable
- **WHEN** Google reports that a file the account does not own, or a shared-drive file, was removed and then confirms it is not found or not permitted
- **THEN** it becomes Access lost under source-record-lifecycle, not Deleted at source

### Requirement: Drive changes keep metadata current
Brief SHALL check enabled Drive accounts for changes while open and after restart, using durable continuation state. It SHALL update changed metadata and process explicit removals without downloading file content. A change that reports a new provider file version SHALL return the record's current body to not imported, keeping previously read text only in the version that holds it. A change for a file currently Access lost that Google reports reachable again SHALL restore it as current with metadata only. An expired continuation or incomplete coverage SHALL trigger a safe rescan and report freshness until coverage is restored. A failed account SHALL not block another account's checks. Offline operation, an expired or refused login, a timeout or any failed request SHALL NOT be treated as removal, deletion or access loss.

#### Scenario: Rename after Brief was closed
- **WHEN** a file is renamed while Brief is closed and the account is still connected
- **THEN** a subsequent successful check updates its stored title and local index without duplicating it

#### Scenario: Continuation expires
- **WHEN** Google rejects a saved change continuation
- **THEN** Brief rescans metadata, retains prior records until authoritative results reconcile them, and reports that coverage is being rebuilt

#### Scenario: Edited after a read
- **WHEN** Brief read a file's text and Google later reports a newer version of the file
- **THEN** Search and new Ask no longer use the old text as current, the record says its text was not imported, and existing citations still show the text they used

#### Scenario: Unchanged file keeps its read text
- **WHEN** a change arrives for a file whose provider version equals the version Brief read
- **THEN** the read text stays the record's current text

#### Scenario: Offline or expired login
- **WHEN** a check fails because the Mac is offline or the login expired
- **THEN** no record becomes Deleted at source or Access lost and the account reports its access state

#### Scenario: Access regained
- **WHEN** a file that became Access lost is shared again and a check reports it
- **THEN** it returns to current metadata-only state and its old citations keep their evidence

### Requirement: Automatic online file-content matches join Content quietly
For a nonempty Search query, Brief SHALL continue returning local results promptly. After a longer typing pause, it SHALL send the query to Google's Drive search API for each enabled Drive account with valid access. A quoted phrase in the query SHALL be sent to Google as one exact-phrase condition and every other word as its own condition, all required, so Google's matches meet the phrase. It SHALL show the returned files as rows of the Content group, in the same two-line form as local rows, not in a separate section. The query text leaves the device for this purpose regardless of a record's privacy context. Brief SHALL avoid stale or superseded responses, and SHALL bound requests and result pages.

A returned file that is already a local Content row for the same account and file SHALL update that row, marking it as also matched inside the file, and SHALL NOT add a second row. Other returned files SHALL be added after the local rows, in Google's order, without moving any row already shown. An online-only row SHALL show its title and, on the second line, "Google Drive", its owners and its modified date. Where the first line would show an excerpt, it SHALL say "Matched inside the file · no preview".

Brief SHALL NOT show a loading line or a "no online matches" line. While at least one Drive account is connected, Search SHALL show one persistent line saying Drive matches come from Google. When the Mac is offline, Google returns incomplete coverage, an account fails, or access is denied, that line SHALL name the affected coverage, and local results SHALL remain usable. An online match SHALL NOT display or imply a file-content excerpt or claim that Brief read the file. Brief SHALL NOT run this online leg from Ask or the local MCP tools, or from the Mail, Messages, Calendar or Notes tabs.

#### Scenario: Fast typing and an online match
- **WHEN** a user types several characters quickly and pauses on a query whose words occur inside a Drive file but not its stored metadata
- **THEN** local results update as usual, only the settled query is sent to Google, and the matching file appears at the end of Content as an online match without an invented snippet

#### Scenario: Quoted phrase sent to Google
- **WHEN** the user searches `"budget review" plan` under All or Drive
- **THEN** Google receives `budget review` as one exact phrase and `plan` as a separate required word, and a file containing the words only apart is not returned by that request

#### Scenario: No spinner, no empty line
- **WHEN** the online request is still running, or returns no files
- **THEN** Content shows only local rows and the "Drive matches come from Google" line, with no loading or no-match text

#### Scenario: File matched both ways
- **WHEN** a Drive file is a local row by name and Google also matches its contents
- **THEN** it appears once, in its local position, marked as also matched inside the file

#### Scenario: Rows never jump
- **WHEN** online matches arrive while the user has the pointer or keyboard highlight on the third local row
- **THEN** the third row stays the third row and the new rows appear after the local rows

#### Scenario: Offline or partial response
- **WHEN** the Mac is offline, Google returns incomplete search coverage, or one of two accounts fails
- **THEN** local metadata matches remain usable and the Drive line names the affected coverage rather than saying there are no matching files

#### Scenario: Drive not connected
- **WHEN** no Drive account is connected
- **THEN** no request goes to Google and Search shows no Drive line

#### Scenario: Query changes during a request
- **WHEN** an online response for an earlier query arrives after the user has entered a later query
- **THEN** the earlier response never replaces or appears among the later query's results

#### Scenario: Other source tabs
- **WHEN** the user searches under Mail, Messages, Calendar or Notes
- **THEN** no Drive request is made

#### Scenario: Switching to Ask
- **WHEN** the user switches from Search to Ask with a Drive account connected
- **THEN** Ask's question goes only to the chosen Ask backend and no Drive search request is made for it

### Requirement: File detail offers transient preview and browser opening
Drive detail SHALL show the stored metadata and an Open in Google Drive action built from the verified record's stored browser link. On explicit detail opening, Brief SHALL attempt a bounded preview held only in memory for that view: a provider thumbnail when available, the first slide for Google Slides, or a bounded range of cells from the first tab for Google Sheets. Preview absence or failure SHALL show a clear fallback to browser opening and SHALL not change the file's imported body status. Brief SHALL never persist preview data, expose OAuth tokens or arbitrary provider URLs to the renderer, or treat a preview as the complete file. Open SHALL refuse an unsafe or missing browser link and report failure.

#### Scenario: First slide and first tab
- **WHEN** a user opens details for a Slides deck or Sheet with access
- **THEN** Brief shows a transient first-slide image or bounded first-tab cell snapshot when the provider supplies it, labelled as a preview

#### Scenario: No supported preview
- **WHEN** a Docs file has no usable thumbnail, or a preview request fails
- **THEN** metadata remains visible and Open in Google Drive remains available when its stored link is safe

#### Scenario: Retention and closing detail
- **WHEN** the detail closes, the account disconnects or the app restarts
- **THEN** no cached preview file remains and no stale preview grant is usable

### Requirement: Explicit Drive file reads for Ask
Brief SHALL fetch a Drive file's text only when Ask's whole-record tool is called with an explicit read request for that eligible, current Drive record, which the tool's guidance limits to files the user asks to read or asks about the contents of. Brief SHALL authorize the read against the record, the account's enabled state, generation and Drive grant, and SHALL store the text only through its ordinary source ingestion, with the same account, local-purge and version fences as any acquired record; a record that stopped being current before the commit SHALL NOT be stored or restored by the read. Google Docs and Slides SHALL be read as plain text and Google Sheets as text of the first tab, marked partial when other tabs exist or cannot be ruled out; plain-text file types SHALL be read up to a fixed size bound, marked partial when cut; other types SHALL be reported unsupported without fetching contents. The stored text SHALL be sanitized like other record bodies and captured as a new source-owned version of that record, bound to the provider file version it was read from; Search and new Ask SHALL use it while that version is current. Brief SHALL NOT keep the original file, an export file or preview bytes. A record that is Deleted at source or Access lost SHALL NOT be fetched again; its retained text and status SHALL be returned instead. A failed, refused, offline or stale read SHALL store nothing, change no lifecycle state and say so truthfully. Each read SHALL be shown in Ask's tool activity as read from Google Drive and sent to the selected Ask backend.

#### Scenario: Read a Google Doc on request
- **WHEN** the user asks Ask what a named Google Doc says and the model reads that file
- **THEN** Brief fetches its current text, the answer can cite it, the activity says it was read from Google Drive and sent to the selected backend, and the record's text is searchable afterwards

#### Scenario: Unsupported file
- **WHEN** a read is requested for a PDF or image file
- **THEN** no contents are fetched or stored, the tool reports the file type is not readable, and metadata stays available

#### Scenario: Large file
- **WHEN** a plain-text file exceeds the read bound or Google refuses an export as too large
- **THEN** the stored text is marked partial, or nothing is stored and the result says the file is too large

#### Scenario: Read fails
- **WHEN** the read fails because the Mac is offline, the login expired or Google returns an error
- **THEN** nothing is stored, the record keeps its lifecycle state and the result says the file could not be read now

#### Scenario: File changed during the read
- **WHEN** Drive reports a newer file version before the fetched text is stored
- **THEN** the text is not stored as current and the result says the file changed

#### Scenario: Ask edits the file twice
- **WHEN** a file is read, edited in Drive, and read again after the change is checked
- **THEN** the first answer's citation shows the first text, the second shows the second, and Search uses the second

#### Scenario: Metadata-only question
- **WHEN** the user asks which Drive files mention a project by name
- **THEN** Ask uses the imported metadata and does not read any file's contents

#### Scenario: Delete from Brief after a read
- **WHEN** the user deletes a read Drive record from Brief
- **THEN** every stored text version is purged and its citations say Deleted from Brief

### Requirement: Access lost for files no longer shared
A Drive file the account does not own, or a shared-drive file, SHALL become Access lost only after Google reports it removed from the account's view and a direct check confirms it is not found or not permitted. Access lost SHALL exclude the record from Search, Ask's tools and replay into later model requests while keeping its metadata, retained text versions and existing citations inspectable, labelled Access lost. A file the account owns SHALL instead follow Deleted at source. When ownership was never recorded, the account's address among the stored owners SHALL count as ownership. Offline operation, an expired login, a timeout or any other failed request SHALL NOT establish Access lost.

#### Scenario: Owner stops sharing
- **WHEN** another person unshares a file whose text Brief read for this account
- **THEN** after the next successful check it is Access lost: new Search and a fresh Ask question do not return it, and the old answer's citation still opens its exact text labelled Access lost

#### Scenario: Owned file deleted
- **WHEN** the account's own file is permanently deleted
- **THEN** it is Deleted at source and remains in Search and new Ask with that label

#### Scenario: Expired login during a check
- **WHEN** a check fails with an expired login
- **THEN** no record becomes Access lost

### Requirement: A shared drive's own change does not stop the check

Brief SHALL ask Google Drive for the type of each change in a change list. Brief SHALL skip a change of the shared drive itself, which names no file, and SHALL read the file changes of the same page. Brief SHALL continue to refuse a file change that has no file ID.

#### Scenario: Shared drive renamed
- **WHEN** a Drive check reads a change page that holds a change of the shared drive itself and a file change
- **THEN** Brief applies the file change, skips the drive's own change, and the check completes

#### Scenario: Malformed file change
- **WHEN** a Drive check reads a file change that has no file ID
- **THEN** the check stops with `google-drive-invalid-response` and changes no record
