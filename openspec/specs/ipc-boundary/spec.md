# IPC Boundary Specification

## Purpose
The one typed, validated request surface between the renderer and the main process: every request and event is declared once, arguments are checked before a handler runs, and a request from anything but a Brief window showing Brief's own renderer is refused.

## Requirements

### Requirement: One declared request surface
Every request the window can make to the main process, and every event the main process sends to the window, SHALL be declared once, with its argument and result shapes. The window's API and the main process's handlers SHALL both be derived from that declaration. Every declared request SHALL have exactly one handler. Every handler SHALL answer only a declared request, and every event the window listens for SHALL have a sender. A request that only end-to-end tests use SHALL be marked as a test hook in the declaration.

#### Scenario: A declared request with no handler
- **WHEN** a request is declared but no handler is registered for it
- **THEN** the project's checks fail before the build ships, rather than the window receiving "no handler registered" at runtime

#### Scenario: An event nobody sends
- **WHEN** the window subscribes to an event that nothing in the main process sends
- **THEN** the project's checks fail and name the event

### Requirement: Arguments are validated before any work
The main process SHALL validate each request's arguments against their declared shape before reading or writing anything. A request with missing, extra-typed, oversized or malformed arguments SHALL be answered with an error that names the request and the invalid field, and SHALL have no effect. Validation SHALL NOT log argument values that can contain record text, identifiers or credentials.

#### Scenario: Malformed paging request
- **WHEN** the window asks for a Contacts page with a negative limit or a cursor that is not a string
- **THEN** the request fails with an invalid-argument error, no query runs, and the Contacts page shows its error state

#### Scenario: Malformed Contact decision
- **WHEN** a split or merge request carries an identity with an unknown kind
- **THEN** it is refused with an invalid-argument error and no decision is stored or re-clustered

#### Scenario: Valid request
- **WHEN** a request's arguments match its declared shape
- **THEN** it behaves exactly as it did before this requirement

### Requirement: Only Brief's renderer may call
The main process SHALL answer requests only from the top frame of a Brief window whose document is Brief's own renderer, judged by origin and path. The in-app route (the part after `#`) SHALL NOT affect the decision. A request from any other frame or origin SHALL be refused without effect. This SHALL NOT change which external links open: those still go only through the allowlisted external-URL rule.

#### Scenario: Request from a foreign frame
- **WHEN** a frame whose origin is not Brief's renderer invokes a request
- **THEN** the request is refused and nothing is read, written or opened

#### Scenario: Brief's own window after navigation and reload
- **WHEN** the user navigates to Contacts, Ask or Settings, or reloads the window while on such a page, and it makes requests
- **THEN** they are answered normally

### Requirement: Files are named by stored identity only
Attachment and file requests SHALL identify files only by IDs that Brief stored. The main process SHALL resolve the owning source and the file's location itself. A request SHALL NOT be able to supply a file-system path or a source name. Preview requests SHALL accept only stored identities, scoped authority/cancellation tokens and bounded image/page selectors, never converter commands or output paths. File paths and file byte buffers SHALL NOT cross renderer IPC. Authorized live Content media SHALL be consumable by the renderer's media decoders only through the scoped local-resource boundary; verified PDFs SHALL be consumable only through a separate document boundary bound to their dedicated viewer window. These exceptions SHALL NOT permit arbitrary files, byte exports through IPC or external uploads.

#### Scenario: A path in a file request
- **WHEN** a file request carries a file-system path or a source name instead of a stored file ID
- **THEN** it is refused as invalid and no file is revealed, copied, retried or read

#### Scenario: Reveal a stored copy
- **WHEN** the user clicks Reveal on a Gmail attachment Brief copied
- **THEN** main resolves the stored ID to that copy and reveals it, as before

#### Scenario: Media decoder access
- **WHEN** a trusted live detail requests media for its stored record
- **THEN** main resolves that record's current attachments and grants scoped local resource URLs without returning filesystem paths or byte buffers through IPC

#### Scenario: Converter input cannot be selected by the window
- **WHEN** a window requests a preview using an unrelated attachment, invalid page, arbitrary command, path or source selector
- **THEN** the request is refused before conversion and no unrelated input is read or output created

### Requirement: Window reads do not hold the window's thread

The window's local database reads for displaying data throughout the app SHALL be answered by separate read-only processes, not by the main process. This includes Today, Content coverage/lists/details, People/Contacts/Groups/Identities, all Inbox views, provider Chat catalogs/details/histories/local preparation, saved Ask history and live/frozen Ask source readers. The existing specialized Search/retrieval and Settings database-fact owners SHALL remain off main; acquisition, media byte delivery, main-owned preferences/credentials/in-memory status, bounded authorization checks and writes SHALL retain their existing owners. No screen SHALL route its data-display queries through the main process merely because it is outside Inbox.

Answering a database read SHALL NOT change stored data. Domain arguments, results, membership, ordering, pagination and refusals SHALL remain unchanged. People pages SHALL retain their existing first-page/requested-count behavior. Sender checks and argument validation SHALL run in main before dispatch. Main SHALL retain live-state overlays, authorization/retention checks, verified file actions and scoped media grants. Each reader lane SHALL start lazily and restart independently after failure on its next request.

#### Scenario: Scrolling while coverage loads
- **WHEN** the user opens Inbox or Content on a large profile and scrolls or selects a record while coverage loads
- **THEN** the window remains responsive and counts appear when their read finishes

#### Scenario: People and a Contact page
- **WHEN** the user pages through People or opens a Contact with extensive history
- **THEN** database reads execute off main and return the same composition, history, filters and order

#### Scenario: People counts on later pages
- **WHEN** the user moves from People page 1 to page 2, or restores page 3 by Back without held counts
- **THEN** page 1 carries counts, page 2 keeps the held counts, and the restored page asks for missing counts

#### Scenario: Today on a busy day
- **WHEN** Today loads many events and their attendees
- **THEN** database reads execute off main and the existing account-access overlay remains authoritative

#### Scenario: Content and saved Ask details outside Inbox
- **WHEN** the user opens a Content detail, saved Ask conversation, saved source or cited live thread
- **THEN** its data-display database reads use the foreground reader and retain the current live or frozen evidence semantics

#### Scenario: The reader fails or hangs
- **WHEN** one lane's reader exits or its active read receives no reply within the existing deadline
- **THEN** that lane's pending reads fail with existing view error states and its next read starts a fresh reader
- **AND** the other lane continues normally

#### Scenario: One read passes its deadline
- **WHEN** one read passes its own deadline while its lane continues answering reads
- **THEN** only that request fails and other reads continue on the same reader

#### Scenario: Database not open
- **WHEN** a window read arrives before the database is open
- **THEN** it is refused as today and neither reader starts for that request

#### Scenario: A read that would write
- **WHEN** code executing on either reader attempts a database write
- **THEN** the write and request fail without changing stored data

### Requirement: A handler that blocks the main thread is reported
The main process SHALL log each request whose handler's synchronous part (from the call until it returns a value or a promise) holds the main thread for more than 100 ms, naming the request and the time held. The log line SHALL NOT include argument values, results, record text, identifiers or credentials. Time a handler spends waiting on another process SHALL NOT count as holding the main thread.

#### Scenario: A slow synchronous read
- **WHEN** a handler runs a read in the main process that takes 400 ms
- **THEN** `main.log` gets one line naming that request and about 400 ms, and nothing from its arguments or result

#### Scenario: A read answered by the reader
- **WHEN** a handler awaits the reader for 2 s but spends under 100 ms on the main thread
- **THEN** nothing is logged for it

### Requirement: Local media resources are scoped and revocable
Local media access SHALL be granted only to Brief's trusted renderer for stored live record and attachment identities. Resource requests SHALL validate the issued grant, current record/attachment ownership, local file safety and current availability, including the original ownership/version behind a derivative. Resource URLs SHALL NOT accept an arbitrary path, remote destination, source name or source-provided URL. Access SHALL be revoked on view release, renderer destruction, file replacement, record removal, provider tombstone or pending account deletion. Audio and video resource delivery SHALL support bounded byte ranges for seeking without buffering an entire file in main or transferring it over IPC. This boundary SHALL preserve content security policy and SHALL NOT become an external networking or general file-serving endpoint. Image/audio/video resources SHALL remain decoder-only: generic renderer fetch, document delivery, foreign windows and child frames SHALL NOT gain access through this boundary.

#### Scenario: Foreign or ungranted request
- **WHEN** a foreign frame, unrelated origin or ungranted request attempts to access media
- **THEN** no private file bytes are served

#### Scenario: Guessed identity and path escape
- **WHEN** a request guesses another attachment ID or carries a traversal path, symlink escape or arbitrary URL
- **THEN** it is refused without reading an unrelated source or file

#### Scenario: Seek and cancellation
- **WHEN** the user seeks an authorized video or leaves the reader during a range response
- **THEN** only the requested valid byte range is streamed and released access stops the response promptly

#### Scenario: Kept copies and deleting accounts
- **WHEN** a disconnected account retains a verified copy, or another account has begun deletion
- **THEN** the kept copy remains accessible through a current trusted grant without reconnecting
- **AND** the deleting account's copies cannot be granted or requested

#### Scenario: Derivative authority and audio ranges
- **WHEN** an authorized audio or converted video requests a valid byte range
- **THEN** only that range is served after checking the derivative and its current original ownership
- **AND** changing the original or releasing the view revokes the resource even if cached bytes remain on disk

#### Scenario: Main-renderer fetch remains refused
- **WHEN** the main reader, an embedded child frame or a PDF viewer tries to fetch an image/audio/video resource as general bytes
- **THEN** the decoder-only boundary refuses it without widening its requester policy

### Requirement: Local PDFs have separate window-scoped authority
An explicit View PDF action from a trusted live detail SHALL open a dedicated local document viewer with no access to Brief's renderer IPC bridge, Node APIs or arbitrary files. Document authority SHALL identify exactly one current verified attachment and SHALL be bound to that viewer window and its originating live detail. The document boundary SHALL allow only the local viewer's necessary asset/document requests and bounded document streaming; it SHALL reject foreign frames/origins, other windows, guessed grants, arbitrary paths and unissued identities. The viewer SHALL NOT execute PDF scripting, launch embedded attachments, load remote resources automatically or navigate to source-supplied destinations. External links SHALL require explicit activation through the existing external-URL rule. Main-renderer fetch permission and Markdown authority SHALL remain unchanged. Closing or leaving the originating detail, viewer destruction, original replacement, tombstone or account deletion SHALL close the affected viewer and revoke document streams and authority.

#### Scenario: Open one verified PDF
- **WHEN** the user activates View PDF for a current verified local attachment
- **THEN** a separate supplied viewer reads only that authorized document through its window-scoped boundary without filesystem paths or byte buffers crossing IPC
- **AND** no document window opens merely because a detail is rendered

#### Scenario: Foreign document request
- **WHEN** the main reader, another PDF window, a child frame or a foreign origin reuses a PDF capability or requests a path or unissued document
- **THEN** no private document bytes are served and no unrelated file is read

#### Scenario: Active or remote PDF content
- **WHEN** an authorized PDF contains scripts, embedded files, automatic actions or external resources
- **THEN** these cause no execution, embedded-file launch or automatic remote fetch
- **AND** a supported external link opens only on explicit activation under the existing URL policy

#### Scenario: Document release during streaming
- **WHEN** the originating detail is left or its attachment/account is removed while the PDF window is reading
- **THEN** the affected window closes and outstanding and subsequent document reads lose authority promptly

#### Scenario: Document failure
- **WHEN** a PDF is malformed, encrypted or exceeds a viewing limit
- **THEN** the supplied viewer or reader reports the applicable password, error or limitation state without blocking the body or changing the original's acquisition state
- **AND** any password remains session-only and the original's applicable Reveal action remains available

### Requirement: Window reads are scheduled fairly

Foreground and background window reads SHALL use independent read-only processes and independent queues. Within each lane, identical queued reads with the same name and arguments SHALL share one execution; a read already dispatched SHALL NOT be joined. A page, detail or history read SHALL precede a queued count/summary, except that a count waiting two seconds SHALL enter page arrival order. Existing per-request and active-worker thirty-second deadlines SHALL apply separately to each lane. A read's failure or a silent worker's termination SHALL NOT settle requests belonging to the other lane. No read SHALL change stored data.

#### Scenario: Two views ask for the same counts
- **WHEN** two consumers request identical counts in the same lane before dispatch
- **THEN** one read answers both consumers and produces one execution log

#### Scenario: Equal reads in different lanes
- **WHEN** a foreground request matches an already queued or executing background request
- **THEN** the foreground request is dispatched independently and does not wait for or join the background request

#### Scenario: A page behind a count
- **WHEN** a count is queued and the user requests a page in the same lane before the count has waited two seconds
- **THEN** the page is answered first and the count follows

#### Scenario: Counts are not starved
- **WHEN** a count has waited two seconds in its lane
- **THEN** it participates in page arrival order without borrowing the other lane's queue

#### Scenario: One slow read
- **WHEN** a request passes its deadline while its lane keeps answering other reads
- **THEN** only that request fails with the existing error state

#### Scenario: An unresponsive reader
- **WHEN** one lane's active reader answers nothing within thirty seconds
- **THEN** that reader is ended, its pending reads fail and its next request starts a new reader
- **AND** the other lane is neither stopped nor restarted

### Requirement: Foreground reading is isolated throughout the app

Initial screen loads, record selections, explicit paging/expansion, Back restoration and user-activated Retry/Refresh SHALL use the foreground read lane throughout the app. Warm-page refills, timers and change/resume-triggered revalidation after usable data is displayed SHALL use the background lane. An automatic retry required to produce the first usable screen SHALL remain foreground. Classification SHALL depend on the request's purpose, not its screen, source, privacy context or page/count tag. Background work already executing SHALL NOT occupy the foreground reader. This isolation SHALL NOT promise immunity from shared CPU, disk or filesystem load.

#### Scenario: Background work is already running
- **WHEN** a background list read is held in progress and the user opens Content, a Contact, an Inbox message, a provider Chat or an Ask source
- **THEN** the foreground read can finish and populate its view before the background read is released

#### Scenario: Explicit paging and quiet refresh use the same query
- **WHEN** a user pages or explicitly refreshes a list whose quiet refresh uses the same query
- **THEN** the user action uses foreground and the quiet refresh uses background

#### Scenario: Initial load has not produced data
- **WHEN** an initial read fails and the existing automatic retry runs while the view still has no usable data
- **THEN** the retry stays foreground and retains existing loading/error presentation

#### Scenario: Availability changes during a read
- **WHEN** an account loses access, starts deletion or removes the selected record while either lane is reading
- **THEN** existing authorization and generation checks prevent stale or disallowed data from appearing
- **AND** retained readable data and truthful unavailable/Retry states remain as before

#### Scenario: Background replies arrive after navigation
- **WHEN** the user changes selection or restores another visit before a background reply returns
- **THEN** existing selection, visit and generation checks prevent the reply from replacing the active destination or reading anchor

#### Scenario: Search and indexing run beside reading
- **WHEN** Search retrieval or indexing runs while a local detail opens
- **THEN** those operations retain their specialized owners and do not join the background window-read queue

### Requirement: Read intent is validated without granting authority

The renderer SHALL be able to mark declared reads as background without changing their domain arguments or results. Ordinary calls SHALL default to foreground. Main SHALL validate the read intent and existing domain argument shape after validating the sender and before dispatch. Intent SHALL select scheduling only; it SHALL NOT allow an undeclared operation, mutation, arbitrary query/path, broader account scope or bypass of existing authorizations. Concurrent asynchronous requests SHALL retain their own intent through every reader call they await.

#### Scenario: Invalid intent or mutation
- **WHEN** a caller supplies an invalid read intent or tries to mark a write/file action as a background read
- **THEN** main refuses the request before dispatch and nothing is read, written or opened

#### Scenario: Foreground and background calls overlap
- **WHEN** two validated requests with different intent interleave asynchronous file verification and further reader calls
- **THEN** every read remains in its originating request's lane

#### Scenario: Invalid arguments or foreign frame
- **WHEN** an intent-marked request has malformed arguments or comes from an untrusted frame
- **THEN** it receives the same argument/sender refusal as an ordinary request without starting a worker or logging private values
