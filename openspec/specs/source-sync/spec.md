# Source sync Specification

## Purpose

Make connector changes replayable and account-scoped, with explicit deletion authority, durable checkpoints and protection against stale operations.

## Requirements

### Requirement: Atomic replay and checkpoint acknowledgment
The new ingestion contract SHALL acknowledge a checkpoint only after all batch source changes and derived changes or durable projection work commit. Replay of a committed batch SHALL be idempotent. Reuse of a batch identity with different contents SHALL fail. Failed writes MUST NOT advance committed progress.

#### Scenario: Crash between commit and acknowledgment
- **WHEN** a committed batch is replayed after the process exits before delivering acknowledgment
- **THEN** records, revisions and projection work are not duplicated and the same committed checkpoint is returned

#### Scenario: Transaction failure
- **WHEN** a repository or durable projection write fails inside a batch
- **THEN** no part of that batch or its checkpoint commits and the connector can retry from its previous committed progress

### Requirement: Restart-safe ingestion operation ownership
An account SHALL have at most one current ingestion operation, identified independently from connection/disconnect operations and tied to a stream and connection generation. A resumable operation SHALL retain its identity and committed progress across process restart. A completed current operation SHALL still return a matching committed acknowledgment but MUST reject new writes. Generation changes, abandonment or explicit replacement SHALL reject the old operation before returning any acknowledgment. Receipt compaction MUST preserve the current operation's recoverable acknowledgments and SHALL occur only after the old operation is permanently fenced.

#### Scenario: Terminal commit before lost acknowledgment
- **WHEN** the terminal batch commits and completes its operation, then the process exits before acknowledgment
- **THEN** replay under the unchanged enabled connection and current operation returns the original committed result without applying mutations again
- **AND** a previously unseen batch for that completed operation is rejected

#### Scenario: Resume an active operation
- **WHEN** the process restarts during an eligible resumable operation without a connection-generation change
- **THEN** it resumes the same operation and stream from durable progress, with receipt replay preventing duplicate effects

#### Scenario: Connection and ingestion operations remain independent
- **WHEN** a connection operation changes the account generation or an explicit replacement installs a new ingestion operation
- **THEN** old ingestion batches and acknowledgments are rejected even if their saved receipts still exist
- **AND** connection operation identifiers cannot be used as ingestion identifiers

#### Scenario: Crash during receipt compaction
- **WHEN** the process exits after permanently fencing an old operation but before finishing receipt cleanup
- **THEN** cleanup can resume without changing committed stream progress and old batches are rejected whether or not their receipts remain

### Requirement: Explicit snapshot authority

A snapshot SHALL declare a fixed source/account and either complete-account or bounded membership scope. Only an explicit authoritative completion SHALL authorize reconciliation of unseen records in that scope. End of iteration, partial coverage, cancellation and failure MUST NOT imply completion. An explicitly complete empty snapshot SHALL reconcile its declared scope.

#### Scenario: Interrupted snapshot

- **WHEN** a snapshot imports a page then fails or ends without authoritative completion
- **THEN** unseen records are retained and no complete-snapshot checkpoint is acknowledged

#### Scenario: Complete empty bounded snapshot

- **WHEN** a snapshot explicitly completes with zero records for one account and a declared time window
- **THEN** only previously imported unseen records in that account and window are marked Deleted at source with their acquired versions retained under source-record-lifecycle
- **AND** records outside the window, in other accounts or in other sources remain

#### Scenario: Invalid completion

- **WHEN** completion names a different scope, stale generation or missing page sequence
- **THEN** reconciliation is rejected without deleting unseen records or advancing completion progress

### Requirement: Complete-before-publish snapshots
Each snapshot SHALL declare whether records are published per page or only on authoritative completion. A complete-before-publish snapshot SHALL leave published source data, canonical Contact identity, derived work and committed ingestion progress unchanged while collecting pages. It SHALL buffer within explicit record and byte limits, publish the complete snapshot and terminal checkpoint atomically, and refetch after interruption. Progress notifications MUST NOT be presented as committed page acknowledgments. Source policies requiring whole-snapshot identity decisions SHALL use complete-before-publish behavior.

#### Scenario: Shared identifier arrives on a later page
- **WHEN** separate cards sharing a phone number arrive on different pages of a complete-before-publish snapshot
- **THEN** no card changes published identity before completion and the completed snapshot resolves identity using all its cards
- **AND** identity decisions do not depend on page order

#### Scenario: Buffer overflow or cancellation
- **WHEN** the snapshot exceeds its record or byte limit, loses permission, is cancelled, or loses its connection generation before publication
- **THEN** it fails with the corresponding reason, discards unpublished pages, and changes no published records, identities, derived work or committed checkpoint
- **AND** it does not fall back to page-by-page publication

#### Scenario: Restart and terminal acknowledgment recovery
- **WHEN** the process exits before publication, or after publication commits but before terminal acknowledgment
- **THEN** an unpublished snapshot is refetched under a new operation, while a committed snapshot returns its saved terminal acknowledgment under the operation ownership rules without requiring the old buffer

#### Scenario: Publication rollback
- **WHEN** any record, identity, reconciliation, derived-work or terminal-checkpoint write fails during publication
- **THEN** the entire publication rolls back and the previous published snapshot remains intact

#### Scenario: Duplicate buffered page
- **WHEN** a page repeats with the same identity and contents, or repeats with conflicting contents
- **THEN** an identical repeat has no additional effect or buffer charge, while a conflicting repeat is rejected without publication

### Requirement: Explicit deletions are source-scoped

A source-deletion observation SHALL identify an existing source/account/native key and be applied under the same transaction, replay and generation rules as an upsert. A missing record in an incremental batch MUST NOT be interpreted as deletion. Repeated deletion SHALL be harmless and MUST NOT recreate a record. Only original-source evidence accepted by the owning source policy SHALL authorize source-driven deletion.

#### Scenario: Deletion replay and isolation

- **WHEN** an explicit deletion is delivered twice for one account
- **THEN** that record retains its last acquired version labelled Deleted at source under source-record-lifecycle without affecting an identical native key in another account

#### Scenario: Incremental absence

- **WHEN** an incremental batch contains only recently changed records
- **THEN** previously imported records absent from that batch remain intact

#### Scenario: Individually purged key is delivered

- **WHEN** an ordinary upsert, deletion or authoritative snapshot later includes an individually suppressed source/account/native key
- **THEN** progress and receipt replay remain valid without recreating its payload, retained versions, files or Ask evidence

### Requirement: Independent connection state and generation fencing
New-model acquisition SHALL require explicit enabled connection state, valid operation generation and available permissions. Retained records, checkpoints or permission grants MUST NOT enable a source. Disabling a connection SHALL advance its generation; stale source writes, reconciliation, projection commits and checkpoint acknowledgments MUST be rejected. Missing lifecycle state SHALL default to disabled.

#### Scenario: Late write after disconnect
- **WHEN** an operation from an older generation tries to commit after disabling an account
- **THEN** its write and checkpoint are rejected even if credentials, records or OS grants still exist

#### Scenario: Permission denied or source unavailable
- **WHEN** an enabled source loses permission or becomes unavailable mid-snapshot
- **THEN** ingestion reports the corresponding failure, preserves committed data/progress and does not reconcile unseen records or affect another source

#### Scenario: Retained data after restart
- **WHEN** a disabled account retains imported records and checkpoints across restart
- **THEN** it remains disabled until explicit reconnect and permitted reads of retained local data do not themselves restart acquisition

### Requirement: Shared source acceptance suite
The source contract SHALL provide repeatable isolated acceptance tests reusable by each new repository, covering identity, replay, atomic failure, snapshot authority, explicit deletion and generation fencing. These tests MUST NOT acquire real source data or modify the shared profile or dev bundle.

#### Scenario: New source integration
- **WHEN** an increment supplies a repository and its test fixture to the acceptance suite
- **THEN** the same lifecycle assertions run against that repository without a bespoke interpretation of snapshot completion or checkpoint safety

### Requirement: Gmail read-only acquisition boundary
Gmail acquisition SHALL use the existing pinned gog helper under read-only, no-send, noninteractive and exact-command restrictions. Brief SHALL retain OAuth consent and encrypted credential persistence. Acquisition SHALL use the credential's read access only; the compose grant a credential may also hold SHALL be used only by the separate draft write path that gmail-compose defines, never by acquisition, and that path SHALL NOT import or change records. Helper access tokens MUST travel only through the minimal child environment; other application secrets, raw message content and credentials MUST NOT be exposed in diagnostics. Missing helpers, malformed responses, permission loss and exhausted retries SHALL be observable failures, not empty successful imports.

#### Scenario: Permission loss and helper failure
- **WHEN** refresh credentials are revoked, access is denied, the helper is absent or its output is invalid
- **THEN** the operation reports permission-denied or unavailable as appropriate, preserves committed records/progress and does not authorize deletion
- **AND** invalid-grant refresh failures are terminal instead of repeatedly retried

#### Scenario: Pinned command contract
- **WHEN** a paginated import invokes the installed helper
- **THEN** its arguments match that pinned version's schema, pagination metadata remains available, and no authorization or mailbox mutation command is reachable

#### Scenario: Acquisition with a compose-capable credential
- **WHEN** an account's credential holds both read and compose grants and a Gmail check runs
- **THEN** the helper still runs under read-only and no-send restrictions with only the acquisition commands reachable, and no draft or send command can run in that check

### Requirement: Gmail committed backfill progress
Gmail backfill SHALL use a fixed configured time window and query for each walk, bounded pages and fetch concurrency, and durable database checkpoints acknowledged only with committed source changes and projection work. Cancellation, malformed or omitted responses and process exit MUST NOT advance progress beyond committed records. A query change or invalid provider page token SHALL restart enumeration safely without deleting unseen records. An empty, successfully validated final page SHALL record completion; iterator termination alone SHALL NOT.

#### Scenario: Process dies around a page commit
- **WHEN** the worker is terminated before commit or after commit before acknowledgment
- **THEN** restart resumes from durable state without losing or duplicating message effects
- **AND** the legacy JSON cursor cannot cause a new-model import to skip records

#### Scenario: Window and pagination boundaries
- **WHEN** messages fall immediately before, at or after the captured lower time boundary, a page repeats its continuation token, or the requested history window widens
- **THEN** exact timestamp filtering enforces the declared window, a repeated token fails visibly, and widening starts an idempotent new walk
- **AND** shrinking a window does not delete previously imported records merely because they are outside it

### Requirement: Gmail history and source deletion policy

An explicitly invoked Gmail catch-up SHALL process message additions, deletions and label changes across all history pages before advancing the final history watermark. It SHALL refetch changed message IDs to resolve their current state and retain a provider history anchor captured before initial enumeration so changes during backfill remain recoverable. History IDs SHALL be treated as opaque decimal strings without conversion to floating-point numbers. Enabled accounts SHALL also run through the shared continuous scheduler while Brief is running and awake.

The initial backfill SHALL exclude spam and trash. A later move of an already imported message into spam or trash SHALL update its labels and retain the imported message; only an explicit provider deletion or a validated not-found response for that exact message in the verified mailbox SHALL authorize deletion. New messages currently in spam or trash SHALL not be imported. Missing search results, label changes, transport failures and expired history SHALL NOT alone authorize deletion.

#### Scenario: Changes during backfill and paginated catch-up

- **WHEN** messages are added, relabeled or deleted during enumeration and changes span several history pages
- **THEN** catch-up from the saved pre-enumeration anchor converges on current message state and commits the final watermark only after all relevant changes commit

#### Scenario: Trash versus permanent deletion

- **WHEN** an imported message moves to trash and later becomes permanently unavailable with verified deletion evidence
- **THEN** the label change retains its identity and the later deletion retains that account's imported message and acquired versions labelled Deleted at source, available to Search and new Ask but outside active Inbox
- **AND** Ask references its exact source-owned version; explicit local deletion also purges that evidence

#### Scenario: Expired history

- **WHEN** the provider rejects an expired history anchor
- **THEN** acquisition performs a new bounded walk and revalidates retained imported IDs using exact reads before deleting any of them
- **AND** unavailable or interrupted verification retains unverified records and does not report recovery complete

### Requirement: Gmail worker fencing and transition isolation
The new Gmail path SHALL run normal Gmail acquisition and bulk persistence off the main process under the shared source/account lifecycle. Account, request and connection generation SHALL fence both record delivery and credential-update notifications. Disabled accounts SHALL remain disabled after restart even if tokens or checkpoints exist. A staged explicit Gmail reimport SHALL switch existing installations without translating legacy rows, enabling simultaneous legacy/new Gmail acquisition or resetting other sources. Tests SHALL use isolated profiles. Automatic background Brief generation SHALL remain disabled.

#### Scenario: Disconnect during fetch or refresh
- **WHEN** the account is disabled or replaced while a helper request or token refresh is pending
- **THEN** late writes, acknowledgments and token updates from the old generation are rejected
- **AND** helper processes are cancelled, committed records remain available under keep semantics, and another account's work is unaffected

#### Scenario: Real process and concurrent connection evidence
- **WHEN** acceptance exercises abrupt worker termination and disable/delete races from a second database connection
- **THEN** durable recovery and generation fencing are demonstrated through the real process boundary, rather than only exception injection or orderly reopen

#### Scenario: Existing profile upgrade
- **WHEN** the additive Gmail schema is installed on a legacy profile
- **THEN** legacy rows, credentials and cursors remain intact and no new-model source becomes enabled automatically
- **AND** the user is offered explicit Gmail reimport to activate the new path, without claiming QMD replacement, continuous sync or full increment-3 completion

### Requirement: Gmail source-scoped cutover without legacy compatibility

Normal Gmail Connect and resumed enabled ingestion SHALL use the new source tables. Content SHALL read these tables directly without legacy Content/QMD projection or fallback. Compatibility with existing Gmail search, Ask and other legacy consumers is explicitly deferred. Reimport SHALL persist its progress and retire verified legacy Gmail copies only after new message acquisition completes; a partial or failed reimport SHALL retain previous copies without promising legacy consumer functionality. Generated Ask answer prose, other sources and original Gmail messages MUST remain untouched; source evidence follows source-record-lifecycle when the user explicitly chooses Delete. Disconnect SHALL follow the migrated-source keep/delete requirement rather than deleting imported data unconditionally.

#### Scenario: Explicit reimport succeeds or fails

- **WHEN** an existing installation starts Gmail reimport and fails partway or completes message acquisition
- **THEN** Content shows committed new records with truthful coverage in both cases, failure retains previous copies, and completion schedules verified legacy-copy retirement
- **AND** restart resumes the persisted transition without running both acquisition paths or waiting for search/Ask compatibility

#### Scenario: Accepted legacy E2E failures

- **WHEN** new Gmail ingestion and Content checks pass but old Gmail search, Ask or other consumer E2E assertions fail because they still use legacy storage
- **THEN** those attributable failures are recorded with evidence and later-increment owners and do not block this change
- **AND** ingestion, attachment, Content, privacy and recovery failures remain blocking; unrelated failures are not covered by this exception

#### Scenario: Disconnect keeps Gmail data by default

- **WHEN** the user disconnects Gmail without choosing deletion
- **THEN** acquisition is disabled and fenced, local tokens are removed with best-effort remote revocation, and the account's messages, downloaded attachments and checkpoints remain browsable as retained data
- **AND** no cleanup of source rows, files or legacy copies runs

#### Scenario: Disconnect with deletion

- **WHEN** the user disconnects Gmail with deletion chosen, or deletes its retained data later
- **THEN** acquisition is disabled and fenced first, and account source rows, attachments and applicable legacy/derived copies are durably removed before cleanup is reported complete
- **AND** failed cleanup remains pending/retryable, generated Ask answers survive with affected citations marked Deleted from Brief and cancelled downloads cannot resurrect removed files

#### Scenario: Disconnect before retention UI exists

- **WHEN** a profile accepted a Gmail Disconnect under the earlier always-delete behavior and its cleanup was still pending when this version first launches
- **THEN** that accepted deletion completes through the same durable cleanup and retry, and is not converted into a keep
- **AND** no Disconnect after upgrade deletes data unless deletion is explicitly chosen

### Requirement: Gmail attachment acquisition and recovery
Message ingestion SHALL commit attachment metadata and durable download work without waiting for all file bytes. Enabled Gmail acquisition SHALL download attachment files locally without a configured file-size ceiling. File work SHALL have bounded concurrency, explicit cancellation, retryable failures and restart recovery. File failures MUST NOT lose committed messages or falsely report complete attachment coverage. Read-only OAuth and source/account/generation checks SHALL apply to downloads and publication. No attachment bytes SHALL be uploaded for extraction or inference.

#### Scenario: Interrupted or failed download
- **WHEN** a download is interrupted, runs out of disk space, encounters a provider error or cannot complete with available machine resources
- **THEN** its incomplete bytes are not exposed as a downloaded file, the message remains committed, and the download reports an actionable retry/cancel state
- **AND** restart safely retries or resumes the job without a hidden size cutoff or reimporting duplicate messages

#### Scenario: Commit and file publication crash
- **WHEN** the worker exits between writing bytes, publishing the file and acknowledging completion
- **THEN** recovery verifies the file before reporting downloaded and reclaims orphaned temporary or unreferenced files
- **AND** a repeated download cannot overwrite another account's or attachment's file

#### Scenario: Disabled source or deleted message
- **WHEN** acquisition is disabled or a message/account is deleted during download
- **THEN** late publication is fenced and incomplete downloads are cancelled
- **AND** keep mode retains verified files, while message deletion or delete mode durably schedules and retries removal of the affected files only

### Requirement: Apple Mail read-only acquisition and permissions
Apple Mail acquisition SHALL read local index, message and attachment data without modifying original applications or files and without initiating provider downloads. Full Disk Access denial or revocation SHALL report permission-denied; missing sources and unsupported schema SHALL report unavailable. These failures MUST NOT become successful empty imports or authorize deletion. Heavy acquisition and persistence SHALL run off main through the existing worker ownership boundary.

#### Scenario: Permission lost during file work
- **WHEN** access is revoked during index enumeration or body/attachment acquisition
- **THEN** work stops with permission-denied, committed data survives and progress cannot advance for uncommitted work

#### Scenario: Missing file versus missing source
- **WHEN** an individual body/attachment is absent but the index is readable, or the entire source is unavailable
- **THEN** the former reports not-downloaded while the latter fails acquisition visibly without deleting retained records

### Requirement: Apple Mail bounded committed progress and deletion policy

Apple Mail SHALL retain the current 90/180/365/730-day received-date choices with 365 default, include Sent/Drafts and exclude new Junk/Spam/Bulk/deleted records. Each walk SHALL fix its account/store binding and bounds, use bounded pages without a total-row ceiling and persist progress only with committed records. Repeated enabled acquisition SHALL refresh the selected window; automatic repeated acquisition SHALL use the shared continuous scheduler while Brief is running and awake. Narrowed windows, folder changes that keep the native row and interrupted scans MUST NOT delete retained records. Only verified deletion evidence for a matching retained native key SHALL authorize source-driven deletion; out-of-window retained keys SHALL also be checked for that evidence. Verified deletion evidence SHALL be either the native row carrying Mail's deleted flag, or the native row no longer existing while the bound store is the same file, the record's Mail account is still present in that store, Mail's message table has advanced past that key without reusing keys, and Mail's message id for the record no longer exists in that account outside its Trash mailbox. A missing row without all of that evidence, a message Mail reinserted outside Trash, an unavailable store or a vanished account MUST NOT delete retained records.

#### Scenario: Equal timestamps, large corpus and restart

- **WHEN** an import exceeds 100,000 records, has many equal timestamps or restarts between a commit and acknowledgment
- **THEN** stable pagination and committed checkpoints prevent omissions or duplicate effects, and the configured window stays fixed for that walk

#### Scenario: Incomplete enumeration

- **WHEN** acquisition is cancelled, malformed data is encountered, an oversized record cannot be processed or an iterator stops without validated completion
- **THEN** committed pages remain browsable, completion remains false and unseen records survive

#### Scenario: Deletion and exclusions

- **WHEN** a retained record has a verified deletion flag, moves to an excluded folder, ages outside the window or disappears without verified evidence
- **THEN** only verified deletion marks it Deleted at source, retaining acquired content and versions for Search and new Ask, repeated deletion is harmless and other accounts are unaffected

#### Scenario: Mail removes a deleted message's row

- **WHEN** the user deletes a retained message or draft in Mail and Mail removes its row, outright or by reinserting the message under a new row in Trash, while the store and account remain available
- **THEN** the next check marks the retained record Deleted at source with its acquired content and versions retained, and a reinserted row in an imported mailbox is imported as its own record

#### Scenario: Mail moves a message by reinserting it

- **WHEN** a retained message's row is removed because Mail, a server rule or another client moved the message to a folder other than Trash under a new row
- **THEN** the retained record stays current, and the reinserted row in an imported mailbox is imported as its own record

#### Scenario: Missing row without deletion evidence

- **WHEN** a retained record's row is missing because the Mail account is no longer in the store, the store is unavailable or replaced, or the store's message keys could be reused
- **THEN** the record stays current; a vanished account or unavailable store fails that account's check visibly and a replaced store requires reimport, rather than the check completing with deletions

### Requirement: Apple Mail activation and transition
Normal Apple Mail Connect and enabled resume SHALL write source tables exclusively. Previous config, grants or retained data MUST NOT enable acquisition. Existing installations SHALL require explicit Reimport Apple Mail; old and new acquisition MUST NOT run together. Content SHALL read new storage without fallback or compatibility projections. Legacy retirement SHALL require completed source-wide reimport and SHALL remain retryable; partial acquisition MUST retain previous copies. New Apple Mail Search/Ask and legacy consumer compatibility is deferred to the master-plan owners. Background Brief generation SHALL remain suspended.

#### Scenario: Upgrade and partial reimport
- **WHEN** an existing profile opens or reimport fails after committed pages
- **THEN** explicit reimport is required on upgrade, committed new rows are inspectable after partial import, previous copies survive and restart uses persisted transition state

#### Scenario: Account isolation and legacy retirement
- **WHEN** one account fails or a single-account retry succeeds
- **THEN** it cannot authorize source-wide retirement of legacy rows lacking account provenance
- **AND** successful source-wide transition cleans only Apple Mail's previous-import copies while preserving other sources and saved chats

#### Scenario: Accepted consumer regressions
- **WHEN** old Apple Mail consumer tests fail solely because new records use source storage
- **THEN** exact failures and later-increment owners are recorded under the master transition allowance
- **AND** ingestion, Content, attachment, privacy, recovery and unrelated failures remain blocking

### Requirement: Apple Mail attachment acquisition and recovery
Message ingestion SHALL commit attachment metadata and durable file work independently of byte acquisition. Enabled acquisition SHALL copy locally available files with bounded concurrency, cancellation, retry and crash recovery, without an application size ceiling. Each publication SHALL validate current account generation, message/part identity and source bytes. Retry SHALL begin a new transfer; byte-range resume is not promised. Selected body resources SHALL hydrate through central sanitization; ordinary attachments MUST NOT replace the main body. Document extraction/OCR and cloud uploads are excluded.

#### Scenario: Crash and changing source file
- **WHEN** a worker exits before or after file publication, or Mail replaces/moves the source file during copying
- **THEN** recovery verifies identity and bytes before reporting ready and safely retries or cleans incomplete/unreferenced copies
- **AND** stale results cannot publish against a replacement part

#### Scenario: Cancel, retry and local availability
- **WHEN** a user cancels file work or retries after downloading the missing resource in Mail
- **THEN** committed messages remain intact and retry rechecks local metadata/bytes before copying
- **AND** disabled acquisition requires reconnect, while already verified copies remain readable until deletion

#### Scenario: Independent completion and body hydration
- **WHEN** message enumeration completes while files fail or remain missing, or a selected text/HTML body resource finishes
- **THEN** message completion and attachment readiness are reported independently, and only the selected body resource can update the centrally sanitized body

### Requirement: Apple Mail disconnect and crash fencing

Current destructive Disconnect SHALL disable all affected Apple Mail connections and advance their generations before cancelling work and deleting Brief-owned data. Pending deletion SHALL exclude data from inspection, and source/file/legacy-search cleanup SHALL survive crashes and retry before reporting complete. Original Mail stores, other sources and generated Ask answers MUST remain untouched, while affected source evidence follows source-record-lifecycle.

#### Scenario: Late worker after disconnect

- **WHEN** an old worker or file transfer returns after a separate connection has disabled the source
- **THEN** its source writes, file publication and checkpoint acknowledgment are rejected and deleted data cannot reappear

#### Scenario: Cleanup failure and restart

- **WHEN** cleanup fails or the process exits between source deletion and file/search cleanup
- **THEN** restart continues durable cleanup without reactivating acquisition or losing the cleanup targets
- **AND** the UI reports cleanup pending until it succeeds

### Requirement: iMessage read-only acquisition boundary
iMessage acquisition SHALL use the pinned imsg helper with only its read capability. The helper SHALL read the same Messages store whose access Brief probed. Chat enumeration SHALL pass an explicit limit instead of relying on the helper's default of 20 chats. No send, react, edit, unsend or chat-mutation method SHALL be reachable. Loss of Full Disk Access SHALL be reported as permission-denied. A missing helper, malformed response, response for the wrong chat, or stalled request SHALL be reported as unavailable, not as an empty successful import. Diagnostics MUST NOT contain message text or attachment bytes.

#### Scenario: Permission loss and helper failure
- **WHEN** Full Disk Access is revoked, the helper binary is absent, or a history row lacks a required field
- **THEN** the operation reports permission-denied or unavailable as appropriate and preserves committed records and progress
- **AND** it does not authorize deletion of any stored message

#### Scenario: Chat enumeration and framing
- **WHEN** the Mac holds more than 20 chats and a message contains a Unicode line or paragraph separator
- **THEN** every chat is enumerated, and the separator does not split the helper's response or stall the request

### Requirement: iMessage committed backfill progress
iMessage backfill SHALL capture a fixed lower time bound when a walk starts, from the configured window (90, 180, 365 or 730 days, default 365). It SHALL enumerate every chat and page each chat's history until the window is exhausted. A response at the page limit MUST NOT be treated as the end of the chat. A page whose boundary cannot advance SHALL fail visibly. Progress SHALL live in the database and be acknowledged only with committed source changes and projection work. The legacy JSON cursor file SHALL NOT drive or skip new-model acquisition. Chats with no messages in the window SHALL still commit progress. A walk SHALL be recorded complete only after every enumerated chat has been processed.

#### Scenario: Chat larger than one page
- **WHEN** one chat holds more messages inside the window than a single helper response returns
- **THEN** every message in the window is imported exactly once, and none is dropped at a page boundary

#### Scenario: Process dies around a page commit
- **WHEN** the worker is terminated before a page commits, or after commit but before acknowledgment
- **THEN** restart resumes from durable state without losing or duplicating message effects

#### Scenario: Window boundaries and changes
- **WHEN** messages fall just before, at or after the captured lower bound, or the user later widens or narrows the window
- **THEN** the declared window is enforced exactly, widening starts an idempotent new walk, and narrowing deletes nothing

#### Scenario: Stalled page
- **WHEN** a full page returns messages that all share its boundary timestamp, so paging cannot advance
- **THEN** the operation fails with a visible error and keeps its committed progress, without claiming completion

### Requirement: iMessage catch-up and deletion policy
After a complete walk, each explicitly invoked run (Connect, boot resume of an enabled account, or Reimport) SHALL perform a catch-up. The catch-up SHALL include chats new since the last walk. For each chat active since its newest stored message or reaction, meaning its last message time (which a new message or a tapback moves) is newer than both, it SHALL re-read a fixed overlap before its newest stored message. A chat whose last message time is not newer than its newest stored message or reaction SHALL NOT be re-read by catch-up; the reconciliation below covers it. Messages that changed SHALL update in place, and unchanged ones SHALL produce no revision. The shared continuous scheduler SHALL also run catch-up and a resumable complete selected-window reconciliation that visits inactive chats, updates helper-exposed changed messages and preserves the same deletion restrictions. The helper provides no deletion evidence, so absence from a history response, a chat disappearing, a message aging out of the window, and a narrowed window MUST NOT delete a stored message. Imported messages SHALL leave Brief only through an explicit user deletion.

#### Scenario: Message deleted in Messages
- **WHEN** a stored message is deleted in Messages.app or removed by its keep-messages setting, and a catch-up runs
- **THEN** Brief keeps its stored copy unchanged until the user deletes imported data

#### Scenario: Recent changes and late arrivals
- **WHEN** within the overlap of an active chat a message is edited or unsent, a reaction changes, or an older message arrives late through sync
- **THEN** catch-up updates or adds that record under the same identity rules, and a new chat's messages inside the window are imported

#### Scenario: Quiet chat with a late or changed older message
- **WHEN** a chat's last message time is not newer than its newest stored message or reaction, and one of its older messages arrives late or is edited without moving that time
- **THEN** catch-up does not re-read the chat, and the next complete selected-window reconciliation updates or adds that record

#### Scenario: Tapback on a message older than the overlap
- **WHEN** a tapback is added to a stored message older than the catch-up overlap but inside the selected window
- **THEN** catch-up re-reads the chat's overlap without reaching that message, and the next complete selected-window reconciliation stores the reaction, after which catch-up skips the chat again; a tapback on a stored message outside the selected window, or a removed tapback, leaves the chat re-read by catch-up until its next new message, and writes nothing

#### Scenario: Unchanged chats between checks
- **WHEN** scheduled catch-ups run while no chat's last message time is newer than its newest stored message or reaction
- **THEN** no chat history is requested from the helper and no record is written

### Requirement: iMessage worker fencing and transition isolation
Normal iMessage acquisition and bulk persistence SHALL run off the main process under the shared source/account lifecycle. The fixture helper SHALL exercise the same worker path. Account, request and connection generation SHALL fence record delivery and attachment-copy publication. A disabled account SHALL remain disabled across restart even if a legacy cursor, retained records or a Full Disk Access grant exist. Boot SHALL resume only accounts whose connection is enabled. The legacy iMessage writer SHALL NOT run. Automatic background Brief generation SHALL remain disabled.

#### Scenario: Disconnect during fetch or copy
- **WHEN** the account is disabled while a history request or attachment copy is in flight
- **THEN** the helper and copy are cancelled, and late writes, acknowledgments and file publications from the old generation are rejected
- **AND** another source's work is unaffected

#### Scenario: Real process and concurrent connection evidence
- **WHEN** acceptance kills the actual utility worker around commits and publications, and races disable/delete from a second database connection
- **THEN** durable recovery and generation fencing hold across the real process boundary, not only through exception injection or orderly reopen

#### Scenario: Existing profile upgrade
- **WHEN** the iMessage schema is installed on a profile with legacy iMessage rows and a legacy cursor
- **THEN** legacy rows, the cursor and the saved window remain intact, no iMessage account is enabled automatically, and no legacy acquisition runs at boot
- **AND** the user is offered an explicit Reimport Messages action, without any claim of search, continuous sync or QMD replacement

### Requirement: iMessage source-scoped cutover without legacy compatibility
Normal iMessage Connect and resumed enabled ingestion SHALL use the new source tables. Content SHALL read these tables directly, without a legacy Content or QMD projection or fallback. Compatibility with Search, Ask, Today, Contact pages, contact documents and Briefs is explicitly deferred. Reimport SHALL use the saved window, persist its progress, and retire legacy iMessage copies only after a complete walk, and only when the completed account reads the same default store the legacy import used. A partial or failed reimport SHALL retain legacy copies. Retirement SHALL remove Contacts that only legacy iMessage rows supported. It SHALL keep Contacts that an Address Book card or another source supports. Saved-chat snapshots, other sources and original Messages data MUST remain untouched.

#### Scenario: Reimport succeeds or fails
- **WHEN** an existing installation starts Reimport Messages and it fails partway or completes its walk
- **THEN** Content shows committed new records with truthful coverage in both cases, a failure retains legacy copies, and completion schedules durable retirement with retry
- **AND** restart resumes the persisted transition without running both acquisition paths

#### Scenario: Unverifiable legacy ownership
- **WHEN** the completed account reads a dev override store or the fixture store
- **THEN** legacy iMessage copies are kept and retirement is reported pending instead of guessing

#### Scenario: Accepted legacy E2E failures
- **WHEN** iMessage ingestion and Content checks pass but old search, Ask, contact or contact-document assertions fail because they read legacy iMessage storage
- **THEN** those attributable failures are recorded with evidence and later-increment owners and do not block this change
- **AND** ingestion, attachment, Content, disconnect, privacy and recovery failures remain blocking

### Requirement: iMessage attachment copy acquisition and recovery
Message ingestion SHALL commit attachment metadata and durable copy work without waiting for file bytes. Enabled iMessage acquisition SHALL copy attachments whose original is present, with no size ceiling and one copy at a time. It SHALL read originals only inside the Messages attachments directory, reject symlinks or paths that escape it, and never modify them. Copy work SHALL have explicit cancellation, retryable failures and restart recovery. Failures MUST NOT lose committed messages or falsely report complete attachment coverage. Copy bytes SHALL NOT cross renderer IPC or be uploaded.

#### Scenario: Interrupted or failed copy
- **WHEN** a copy is interrupted, runs out of disk space, or its original disappears mid-copy
- **THEN** incomplete bytes are never exposed as a copied file, the message stays committed, and the copy reports an actionable retry or cancel state

#### Scenario: Crash around publication
- **WHEN** the worker exits between writing bytes, publishing the file and acknowledging completion
- **THEN** recovery verifies the file before reporting it copied and reclaims orphaned temporary or unreferenced files

#### Scenario: Unsafe original path
- **WHEN** a reported attachment path resolves outside the Messages attachments directory or through a symlink
- **THEN** no bytes are read, and the attachment reports a failed copy with a safe error code

### Requirement: Migrated-source Disconnect keeps data unless deletion is chosen

For Gmail, Google Calendar, Google Contacts, Outlook Mail, iMessage, WhatsApp, Apple Calendar, Apple Mail, Apple Notes and Apple Contacts, Disconnect SHALL name the source and account and offer a "Delete imported data from Brief" choice that is off every time the dialog opens.

- **One Google connection per Google account.** Gmail, Google Calendar and Google Contacts of one Google account share that account's credential. Disconnect from any Google source for one Google account SHALL name that Google account and all three Google sources. It SHALL disconnect all three for that account only, and SHALL apply the one deletion choice to that account's imported data in all three Google sources. Every other Google account SHALL keep its credential, enabled state, generation and imports.
- **One Microsoft connection per Microsoft account.** The Microsoft sources of one Microsoft account (in this release, Outlook Mail) share that account's credential. Disconnect from any Microsoft source for one Microsoft account SHALL name that account and every Microsoft source it holds, disconnect them for that account only, and apply the one deletion choice to all of them. It SHALL delete Brief's stored credential for that account without asking Microsoft to revoke anything, and SHALL say where the user can remove Brief's access at Microsoft. Every other Microsoft account SHALL keep its credential, enabled state, generation and imports.
- **WhatsApp accounts are separate.** Each WhatsApp account SHALL be disconnected and deleted on its own, without affecting another WhatsApp account or any other source. Releasing a WhatsApp account's helper SHALL unlink its linked device and delete its whole helper store (session keys, mirror and media) in both modes.
- **Apple Calendar accounts are separate.** Each calendar account the local store exposes SHALL be disconnected and deleted on its own, without affecting another calendar account, Apple Calendar's macOS grant or any other source.
- **Cancel** SHALL change neither the connection nor any data.
- **Both choices** SHALL durably disable acquisition and advance the connection generation, for every source account they disconnect, before cancelling in-flight work. They SHALL release helper processes and the disconnected account's local credentials. They SHALL leave original stores, Google-side data, Microsoft-side data, WhatsApp-side messages and macOS grants unchanged; unlinking a WhatsApp device removes only Brief's own linked device.
- **Keep** SHALL retain source records, copied or downloaded files, checkpoints and any legacy copies.
- **Delete** SHALL also remove each disconnected account's source records, files, pending jobs and legacy copies, through durable cleanup that survives a restart. While cleanup is pending, those records SHALL be excluded from all live Search, Ask hydration, Content, Contacts associations and Today reads. Identity-only registry tombstones SHALL remain for stable reimport; source payloads and derived text/identifiers SHALL be removed.
- **Deleting later.** A disconnected source account with retained data SHALL offer the same deletion later, for that source and that account alone, without reconnecting.
- **The saved-chat notice.** Before explicit local deletion, Brief SHALL state: "All retained source versions and Ask source evidence in this scope will be deleted. Saved questions and answers remain; citations will show Deleted from Brief."

An omitted or invalid choice MUST NOT delete. Apple Mail and Apple Notes SHALL act on explicitly selected accounts; Apple Contacts SHALL act on its unified local-store account; the Google sources SHALL act on one explicitly selected Google account; the Microsoft sources SHALL act on one explicitly selected Microsoft account; WhatsApp SHALL act on one explicitly selected WhatsApp account.

#### Scenario: Default keep through restart

- **WHEN** the user disconnects iMessage without changing the deletion choice and restarts Brief
- **THEN** its messages and copies remain browsable in Content as disconnected with retained data, and no acquisition resumes until explicit reconnect

#### Scenario: Disconnecting the Google connection

- **WHEN** the user disconnects `me@gmail.com` from the Google Calendar row, with its Gmail also connected, and leaves deletion off
- **THEN** the dialog names `me@gmail.com` and Gmail, Google Calendar and Google Contacts, and that account's three Google source accounts are disabled and fenced
- **AND** that account's credential is removed with best-effort remote revocation, and its records in all three Google sources stay browsable as retained data
- **AND** the user can later delete that account's Google Calendar retained data alone, leaving its Gmail retained data in place

#### Scenario: Disconnecting one of two Google accounts

- **WHEN** `me@gmail.com` and `me@work.com` are both connected and the user disconnects `me@work.com` with deletion on
- **THEN** only `me@work.com`'s Gmail, Google Calendar and Google Contacts are disabled, and only their records are removed
- **AND** only `me@work.com`'s credential is revoked and removed
- **AND** `me@gmail.com` keeps its credential and imports throughout, and its records never disappear from Content, Search or Today

#### Scenario: Disconnecting one of two Microsoft accounts

- **WHEN** `me@outlook.com` and `me@contoso.com` are both connected and the user disconnects `me@contoso.com` from its Outlook Mail row with deletion on
- **THEN** the dialog names `me@contoso.com` and Outlook Mail, only that account's Outlook Mail is disabled and only its records and attachment copies are removed
- **AND** only `me@contoso.com`'s credential is deleted from this Mac, no revocation request is sent to Microsoft, and the dialog says where to remove Brief's access at Microsoft
- **AND** `me@outlook.com` keeps its credential and imports throughout, and its records never disappear from Content, Search or Inbox

#### Scenario: Disconnecting one of two WhatsApp accounts

- **WHEN** a personal and a work WhatsApp account are both connected and the user disconnects the work account with deletion on
- **THEN** only the work account is disabled and fenced, its device is unlinked and its helper store deleted, and only its records and copies are removed
- **AND** the personal account keeps importing, and its records never disappear from Content, Search or Contacts

#### Scenario: Disconnecting one calendar account

- **WHEN** the user disconnects the work Exchange calendar account while an iCloud calendar account stays connected
- **THEN** the dialog names that calendar account alone, only its acquisition is disabled and fenced, and the iCloud account keeps importing
- **AND** choosing deletion removes only that account's occurrences, series, calendars and legacy Apple Calendar rows, and the macOS calendar grant is left in place

#### Scenario: Delete choice, cancellation and later deletion

- **WHEN** the user turns deletion on and cancels, or later deletes a disconnected source's retained data
- **THEN** cancelling changes nothing and the next dialog starts with deletion off, while confirmed deletion shows the saved-chat notice and removes only that account's data for the sources being deleted

#### Scenario: Crash or failed cleanup

- **WHEN** Brief exits or a file removal fails after deletion is confirmed
- **THEN** the account stays disabled, its records stay hidden from Content, Settings reports cleanup pending with retry, and restart resumes cleanup without claiming early success

#### Scenario: Offline or permission-denied disconnect

- **WHEN** Google or Microsoft is unreachable, or Full Disk Access or calendar access was revoked, when the user disconnects
- **THEN** the local disconnect and the chosen retention complete without source access, and a failed remote token revocation is reported apart from local cleanup

#### Scenario: Reconnect after keep or after delete

- **WHEN** the user reconnects a source whose data was kept, or one whose deletion completed
- **THEN** kept records keep their identities and update idempotently, while a deleted source starts a fresh import rather than treating the deleted corpus as complete
- **AND** reconnect waits for any pending cleanup instead of racing it

#### Scenario: Retention preserves privacy context

- **WHEN** retained personal, work or ambiguous records, or saved-chat copies of them, are used after disconnect
- **THEN** each keeps its stored context, and routing follows the unchanged policy for that context

#### Scenario: Google Contacts retention isolation

- **WHEN** the user disconnects a Google account from Google Contacts with keep, then deletes only that account's retained cards
- **THEN** all of that account's Google acquisition is disabled and fenced, while other Google accounts keep importing
- **AND** its Gmail and Calendar retained data survive the later Contacts-only cleanup
- **AND** Apple cards, other accounts' Google cards, independently supported canonical Contacts, original Google contacts and saved chats remain unchanged, and only that account's Google-card-derived associations are removed

#### Scenario: Apple source keep and delete

- **WHEN** the user keeps Apple Mail, Notes or Contacts data on disconnect and later deletes only that retained source/account
- **THEN** keep preserves readable records and files without reacquisition, and delete removes only its owned data and derived associations while preserving other sources and generated Ask answers, with affected source evidence purged

#### Scenario: Snapshot survives deletion and reimport

- **WHEN** a source used by a saved chat is deleted and its same native identity is later reimported
- **THEN** the saved copy remains unchanged, the live link is unavailable during deletion, and completed reimport can restore the live link without rewriting the snapshot

### Requirement: Apple Notes bounded committed progress and deletion authority

Apple Notes SHALL acquire bounded pages with committed checkpoints, stable store/account binding, idempotent replay and generation fencing. Repeated enabled acquisition SHALL refresh edits without a total-note ceiling. Only verified explicit source deletion evidence SHALL mark retained notes Deleted at source, preserving acquired content and versions under source-record-lifecycle; missing rows, access errors and incomplete scans MUST NOT. Automatic repeated acquisition SHALL use the shared continuous scheduler while Brief is running and awake. A scheduled check SHALL skip the walk when the last walk completed and the store's database and write-ahead log files have the same size, modification time and file identity as when that walk began; any committed change to the store changes them and makes the next scheduled check walk again. Boot resume, Connect and Reimport SHALL always walk.

#### Scenario: Large corpus and equal timestamps

- **WHEN** a store has more than 100,000 notes or changes share a modification timestamp
- **THEN** bounded keyset enumeration and later refresh do not silently omit them or load the entire corpus into memory

#### Scenario: Explicit deletion versus absence

- **WHEN** a retained note has a verified deletion flag while other notes disappear without proof
- **THEN** only the explicitly deleted matching source/account key is marked Deleted at source and retained for Search and new Ask and absent records remain last-imported copies

#### Scenario: Real worker interruption

- **WHEN** a source worker exits before commit or after commit before acknowledgment
- **THEN** restart uses durable state without losing committed notes or duplicating effects and reports incomplete coverage until a validated terminal result

#### Scenario: Unchanged store between scheduled checks

- **WHEN** a scheduled check runs after a complete walk and the store files are unchanged since that walk began
- **THEN** no note is read or written, and the check counts as a successful check

#### Scenario: Edit during or after a walk

- **WHEN** a note is edited while a walk runs or after it completes
- **THEN** the store files differ from those recorded when the walk began, and the next scheduled check walks again and picks up the edit

### Requirement: Apple Notes read-only access and activation
Apple Notes acquisition SHALL preserve read-only source access and Full Disk Access handling. Typed source storage SHALL require explicit Connect/Reimport and resume only persisted enabled accounts; previous grants, legacy rows or boot defaults MUST NOT activate it. Missing/unsupported stores SHALL report unavailable; denied or revoked access SHALL report permission-denied. Legacy retirement SHALL require completed source-wide acquisition under the verified binding.

#### Scenario: Upgrade without reimport
- **WHEN** an existing installation opens with legacy Apple Notes data and a valid FDA grant
- **THEN** it offers explicit Reimport without silently enabling typed acquisition or rewriting original Notes data

#### Scenario: Revocation and partial transition
- **WHEN** permission is lost after some pages commit or one selected account fails reimport
- **THEN** committed new notes remain inspectable, legacy copies are retained and the partial account result cannot authorize source-wide legacy cleanup

### Requirement: Apple Notes disconnect and recovery

Disconnect SHALL disable and fence selected Apple Notes accounts before cancelling work and applying the current product's cleanup policy. Pending cleanup SHALL remain durable/retryable and excluded from inspection until complete. It MUST preserve other sources, original Notes, grants, canonical Contacts and independent saved chats. Retained data MUST NOT reconnect itself.

#### Scenario: Late work and restart

- **WHEN** a worker returns after Disconnect or the process exits during cleanup
- **THEN** stale writes cannot resurrect removed data, restart retries cleanup, and acquisition remains disabled

#### Scenario: Other source isolation

- **WHEN** Apple Notes is disconnected and its imported copies are deleted
- **THEN** Gmail, Apple Mail, other sources and generated Ask answers survive with affected citations marked Deleted from Brief unchanged

### Requirement: Shared Google sign-in for Gmail and Google Calendar
Gmail, Google Calendar and Google Contacts of one Google account SHALL share that account's one Google credential. Brief SHALL hold one credential per Google account and any number of Google accounts, as the `google-accounts` capability specifies.

- **Consent.** A sign-in SHALL request read-only Gmail, Calendar and Contacts service scopes plus the minimal OpenID/email identity scopes, and no write scope; it MUST NOT request include_granted_scopes. It SHALL verify the Google account, then enable that account's sources whose scope Google reports as granted. It MUST NOT disable any other Google account's sources.
- **A scope not granted.** A source whose scope was not granted SHALL report, for that Google account, that its access was not granted and offer to add it. Other granted sources and other Google accounts SHALL keep working.
- **Adding a scope.** Adding a missing scope to a Google account's credential SHALL request that same Google account, keep the scopes it already granted, and leave its running sources and their data unaffected. If that consent returns a different Google account, Brief SHALL reject it, discard the new grant, and leave every stored credential and all sources unchanged.
- **Storage.** Each credential SHALL persist only through the operating system's encrypted storage.
- **Refreshes.** A refreshed token from any Google source's operation SHALL be stored only as its own Google account's credential. It SHALL be stored only while that source account is enabled at the operation's generation, and only if that account's stored credential is still the one the refresh began from.
- **Revocation.** A revoked or expired credential SHALL put that Google account's three sources into reconnect-needed, without retry loops, while their committed records are kept. Other Google accounts SHALL be unaffected.

#### Scenario: Fresh sign-in with both scopes granted
- **WHEN** a user with no Google credential connects from either the Gmail or the Google Calendar row and grants both scopes
- **THEN** the verified account's credential is stored once, both granted sources are enabled for it, and each starts its own import

#### Scenario: Calendar left unchecked on the consent screen
- **WHEN** the user grants Gmail but not Calendar
- **THEN** Gmail is enabled and imports, while Google Calendar reports that Calendar access was not granted for that account, offers to add it and sends no Calendar requests for it

#### Scenario: Existing Gmail user adds Google Calendar
- **WHEN** a user whose credential for an account holds only the Gmail scope chooses to add Google Calendar for that account and grants it for the same account
- **THEN** Google Calendar is enabled for that account and imports, while Gmail keeps its account, records, progress and run state

#### Scenario: Different account while adding Calendar
- **WHEN** the consent for adding Calendar to one Google account returns another Google account
- **THEN** Brief says so, discards and revokes the new grant as far as it can, and leaves every stored credential, Gmail and Google Calendar unchanged

#### Scenario: Late refresh after disconnect
- **WHEN** an operation started before a Google account's Disconnect finishes a token refresh afterwards
- **THEN** the refreshed token is not stored and cannot recreate that account's removed credential

#### Scenario: Revoked credential
- **WHEN** Google rejects a Google account's refresh credential as revoked or expired
- **THEN** that account's three Google sources show that reconnecting is needed, their committed records remain, and no deletion or cancellation is inferred
- **AND** other Google accounts keep importing

#### Scenario: Contacts-only access
- **WHEN** the user grants Contacts and identity access but declines Gmail and Calendar
- **THEN** Brief verifies the account without calling the declined service APIs, enables Contacts only for that account, and shows missing access for the other services.

#### Scenario: Existing Google connection on upgrade
- **WHEN** an existing Gmail or Calendar credential has no enabled Contacts account
- **THEN** boot does not enable Contacts or start consent, and Settings offers Add Google Contacts for that account; explicit consent for the verified account can activate it.

#### Scenario: All service scopes granted
- **WHEN** consent from any Google source grants all three service scopes with verified identity
- **THEN** all three sources are enabled for that account and run their own imports, using that account's one stored credential.

#### Scenario: Identity unavailable or add-scope grant loses existing access
- **WHEN** a Contacts-only credential cannot establish verified account identity, or add-scope consent omits an already granted service scope
- **THEN** the new grant is not installed, the user sees the verification or consent failure, and existing local credentials, source state and data are preserved.

### Requirement: Google Calendar read-only acquisition boundary
Google Calendar acquisition SHALL send only read requests to Google's Calendar API for the verified account: listing calendars, listing events, reading a series' recurrence rules, and reading the account's primary calendar identity. It MUST NOT create, modify, delete, move or respond to events, and MUST NOT change calendar lists, subscriptions or sharing. Responses SHALL be validated strictly.

The following SHALL each be an observable permission-denied, unavailable or error state, never an empty successful import:

- a malformed or missing response
- lost access: the scope revoked, or the Calendar API not enabled for Brief's Google client
- a rate limit that exhausts its bounded retries
- a timeout or network failure

Each of these SHALL preserve committed records and progress, and SHALL NOT authorize deletion or cancellation. Access tokens and event content MUST NOT appear in diagnostics.

#### Scenario: Calendar API unavailable to the client
- **WHEN** Google answers that the Calendar API is not enabled for Brief's client, or that the token lacks Calendar access
- **THEN** Google Calendar reports a specific permission-denied or unavailable state with committed records intact, and Gmail is unaffected

#### Scenario: Rate limit and transient failure
- **WHEN** Google rate-limits requests or returns server errors
- **THEN** acquisition backs off and retries within a fixed bound, then fails visibly without advancing progress past committed records

#### Scenario: Malformed page
- **WHEN** a page of events fails validation
- **THEN** nothing from that page commits and the import reports an error instead of skipping the page

#### Scenario: One calendar becomes inaccessible
- **WHEN** one calendar in the list returns not-found or forbidden while others succeed
- **THEN** that calendar is reported unavailable with its records retained, and the other calendars continue importing

### Requirement: Google Calendar bounded committed progress
The first import of each calendar SHALL walk a fixed declared window, from 730 days before the walk started to 365 days after it. Recurring events SHALL be expanded into occurrences by Google within that window. Pages SHALL be bounded, and checkpoints SHALL be durable and commit together with the records they cover. Cancellation, malformed responses and process exit MUST NOT advance progress beyond committed records.

- **Completion** SHALL be recorded only after the final validated page of every listed calendar. The end of iteration alone SHALL NOT count as completion.
- **The future edge** SHALL move forward at each later catch-up, so that new occurrences of unchanged series enter as time passes. The past edge SHALL stay where the first walk set it.
- **New records** SHALL be created only for occurrences that start inside the covered window.
- **The calendar list:** a calendar that newly appears SHALL be walked. A calendar that leaves the list SHALL keep its records and stop being refreshed.

Coverage SHALL be recorded per account: the window's edges, the calendars and their state, whether the walk is complete, and the last success.

#### Scenario: Process dies around a page commit
- **WHEN** the worker is terminated before a page commits or after it commits but before acknowledgment
- **THEN** restart resumes from durable state without losing or duplicating occurrence effects

#### Scenario: Window edges and endless series
- **WHEN** occurrences start just before the past edge, exactly at it, and just before the future edge, and a weekly series has no end date
- **THEN** only occurrences inside the window are imported, and the endless series yields occurrences only up to the future edge

#### Scenario: Future edge moves forward
- **WHEN** weeks pass and a catch-up runs for an unchanged weekly series
- **THEN** the occurrences that have entered the window are imported, and existing occurrences are not duplicated

#### Scenario: Invalid page token or repeated page
- **WHEN** Google rejects a saved page token, or a page repeats its continuation
- **THEN** that calendar's walk restarts idempotently or fails visibly, and no stored occurrence is deleted

#### Scenario: Calendar list changes
- **WHEN** a calendar is added to the account's list and another is removed
- **THEN** the added calendar is walked, while the removed calendar's occurrences remain stored, marked as no longer listed and no longer refreshed

### Requirement: Google Calendar catch-up and cancellation policy
An explicitly started catch-up (at launch for an enabled account, and on Connect) SHALL request every change Google reports since the last committed sync point, with a small overlap, across all pages. It SHALL commit the new sync point only after every change commits. Before a calendar's first walk, a sync point SHALL be captured, so that changes made during the walk are picked up by the next catch-up. Changes to an imported occurrence SHALL update it in place, including a move to another time inside the covered window. An occurrence moved outside the covered window SHALL keep its last imported state.

**Cancellation.** When Google reports an imported occurrence as cancelled (a deleted single event, an occurrence removed from its series, or the user removed from an invitation), Brief SHALL:

- keep the record, marked cancelled, with the time Brief learned of it;
- retain its last known details;
- present it as cancelled.

A later report of the same occurrence as confirmed or tentative SHALL clear the mark. A cancellation report for an occurrence Brief never imported SHALL NOT create a record.

**Nothing else changes a stored occurrence.** Absence from a listing, a calendar leaving the list, a narrower window, a transport failure or an expired change query SHALL NOT delete, cancel or otherwise change it. When Google refuses a change query as too old, the catch-up SHALL walk the window again without deleting anything.

Imported occurrences SHALL leave Brief only when the user deletes that source's data. Enabled accounts SHALL also run through the shared continuous scheduler while Brief is running and awake.

#### Scenario: Imported occurrence cancelled
- **WHEN** an organizer cancels a meeting that Brief imported, and Google's cancelled entry carries only its identifier and status
- **THEN** the record keeps its identity, title, times and participants, is marked cancelled with the time Brief learned of it, and remains listed in Content

#### Scenario: Cancelled occurrence reinstated
- **WHEN** Google later reports the same occurrence as confirmed
- **THEN** the cancelled mark is cleared on the same record in a new revision

#### Scenario: Cancelled before import
- **WHEN** a catch-up reports an occurrence as cancelled that Brief never imported
- **THEN** no record is created for it

#### Scenario: Changes during the first walk
- **WHEN** an event is edited and another cancelled while the first walk is still paging
- **THEN** the next catch-up applies both, using the sync point captured before the walk began

#### Scenario: Expired change query
- **WHEN** Google refuses a change query because the saved sync point is too old
- **THEN** the catch-up walks the window again, updates the occurrences it sees, and leaves unseen stored occurrences unchanged rather than deleted or cancelled

#### Scenario: Occurrence stops appearing
- **WHEN** an imported occurrence is absent from a complete listing without a cancellation report
- **THEN** its stored state, including any earlier cancelled mark, is unchanged

### Requirement: Google Calendar worker fencing and activation
Google Calendar acquisition and bulk persistence SHALL run off the main process under the shared source/account lifecycle. The account, request and connection generation SHALL fence both record delivery and credential updates.

- **Enabling.** Only a sign-in that grants Calendar, or an explicit Connect, SHALL enable the account.
- **Restart** SHALL resume only an enabled account whose credential holds the Calendar scope. A credential, a Gmail connection, retained records or checkpoints alone SHALL never enable it.
- **Cancel** SHALL stop a Google Calendar sign-in or import, disable Calendar acquisition until an explicit Connect, keep committed records and leave Gmail unaffected unless the sign-in itself is cancelled.

Google Calendar data SHALL be absent from Search, Ask, Today, meeting Briefs, contact pages and contact documents. Apple Calendar's consumers are no longer unchanged: its own source cutover retires the legacy Content rows those surfaces read, so NEITHER calendar source reaches them until their later increments. Tests SHALL use isolated profiles, and automatic background Brief generation SHALL remain disabled.

#### Scenario: Disconnect during fetch or refresh
- **WHEN** the account is disabled while a Calendar request or token refresh is pending
- **THEN** late writes, acknowledgments and token updates from the old generation are rejected, and committed records remain under keep semantics

#### Scenario: Real process evidence
- **WHEN** acceptance terminates the backfill worker abruptly during a walk, and races a disable against it from a second database connection
- **THEN** restart resumes from the committed checkpoint without duplicates, and the disable fences every later write

#### Scenario: Existing profile upgrade
- **WHEN** a profile with a Gmail credential that lacks the Calendar scope first launches this version
- **THEN** no Google Calendar account exists or is enabled, Gmail resumes as before, and Settings offers to add Google Calendar

#### Scenario: Restart after Cancel
- **WHEN** the user cancels a Google Calendar import and restarts Brief
- **THEN** Google Calendar stays disabled with its committed occurrences browsable, and Gmail resumes normally

#### Scenario: Consumers unchanged
- **WHEN** a Google Calendar occurrence falls today, and an Apple Calendar account has completed its reimport
- **THEN** neither source's occurrences reach Today, meeting Briefs or search, and Today shows its empty state rather than an error

### Requirement: Bounded Apple Contacts snapshot authority
Apple Contacts SHALL enumerate the local unified store read-only under declared card/byte bounds and publish only after a complete, stable, unrestricted, nonempty account snapshot. Begin/pages MUST NOT publish individual cards. Empty, limited, unknown, denied, changed, interrupted or over-limit reads MUST retain the prior published snapshot and report a truthful failure. A valid completion SHALL reconcile missing cards only within that Apple source account, atomically with its surviving cards and checkpoint.

#### Scenario: Partial or empty fetch
- **WHEN** enumeration fails, changes during read, exceeds a bound or returns zero cards
- **THEN** no source card is added or removed and the user can retry.

#### Scenario: Complete reconciliation
- **WHEN** a stable authorized snapshot omits a previously stored card
- **THEN** that account's missing source card is tombstoned, another account and canonical Contacts remain unchanged, and failed publication rolls back the entire snapshot.

### Requirement: Explicit activation and worker ownership
Normal Contacts Connect/Reimport and enabled-account boot resume SHALL use the typed worker path. A saved TCC grant, legacy rows or preferences MUST NOT activate it. Main owns permission prompts; the worker owns acquisition and bulk persistence. Fixture mode SHALL use the same protocol. Generation changes MUST fence late results. Enabled accounts SHALL refresh through the shared continuous scheduler while Brief is running and awake. Background Brief generation SHALL remain disabled.

#### Scenario: Upgrade and boot
- **WHEN** Brief starts with legacy Contacts and a grant but no enabled Apple source account
- **THEN** it offers Reimport Contacts and performs no Contacts acquisition until explicit user action.

#### Scenario: Worker crash or stale result
- **WHEN** a worker dies before publication or its generation is disabled by Disconnect
- **THEN** the old attempt cannot publish; a later retry refetches, while a committed terminal receipt replays idempotently.

### Requirement: Source-scoped Disconnect
Disconnect SHALL disable and fence Apple Contacts acquisition before deleting only Brief-owned Apple source rows. Pending deletion SHALL be restartable, hide cards and block reconnect. Original Contacts.app records, macOS grants, legacy canonical Contacts, other sources and saved chats MUST remain untouched; the UI SHALL disclose saved-chat retention.

#### Scenario: Offline deletion and restart
- **WHEN** source permission is revoked or cleanup is interrupted
- **THEN** local cleanup can resume without permission, late worker results cannot restore cards, and unrelated data is preserved.

### Requirement: Google Contacts read-only coverage and real-account acceptance
Google Contacts SHALL read the signed-in user's saved contacts, excluding Other Contacts, directory people and profile enrichment. Provider acquisition MUST NOT create, update, merge or delete remote cards. Acceptance SHALL include the user's real Google account in an isolated Brief profile; fake API tests alone MUST NOT establish real-data success. Test-only doubles SHALL NOT become a product fixture mode.

#### Scenario: Real account import
- **WHEN** the user authorizes read-only Contacts access and imports from their Google account
- **THEN** real saved cards appear with verified account attribution and measured coverage; neither original cards nor the normal Brief profile is changed by the test.

#### Scenario: Scope denied or API unavailable
- **WHEN** Contacts scope is declined, People API is disabled, the network fails or a quota is exhausted
- **THEN** Brief distinguishes missing access, unavailable service and retryable failure, preserves committed cards and avoids unbounded retries or requests to unrelated APIs.

### Requirement: Google Contacts paging and explicit deletion

Google Contacts SHALL publish validated bounded batches with atomic source changes and durable checkpoints. Full and incremental walks SHALL retain their original query contract across pages, commit a next sync token only at terminal completion and reject malformed or non-progressing responses. Only explicit provider deletion for an imported key SHALL mark a card Deleted at source while retaining acquired versions for historical Search and Ask; that archived card SHALL cease to establish current Contact-card recognition or source-owned Group membership; absence, empty responses and expired cursors MUST NOT prove deletion. Enabled accounts SHALL refresh through the shared continuous scheduler while Brief is running and awake.

#### Scenario: Interrupted import and replay

- **WHEN** a paginated walk fails or the worker exits before or after batch commit
- **THEN** committed cards remain visible with incomplete coverage, recovery resumes or safely rereads, and replay does not duplicate cards or advance an uncommitted checkpoint.

#### Scenario: Expired sync token or empty full read

- **WHEN** Google expires a sync token or a full reread returns zero contacts
- **THEN** Brief rereads without deletion by absence, retains old cards, and distinguishes successful current acquisition from unverified removal coverage.

#### Scenario: Explicit deletion and stale worker

- **WHEN** an incremental response marks a known card deleted, repeats that deletion, or arrives after Disconnect
- **THEN** a current operation tombstones that account's card idempotently, unknown deleted keys do not create cards, and a stale operation changes neither cards nor progress.

#### Scenario: Oversized or conflicting page

- **WHEN** a response exceeds the declared page byte bound, repeats a pagination token or repeats a native key with conflicting data within a page
- **THEN** the page is rejected with a truthful error before publication, while earlier committed pages and unrelated sources survive.

### Requirement: Apple Calendar read-only acquisition boundary
Apple Calendar acquisition SHALL read the Mac's local Calendar data only, and SHALL never create, edit, delete or mark any event, calendar or account in the user's Calendar. It SHALL send no network request of its own. Acquisition SHALL proceed only with full calendar access; write-only, denied, restricted and not-determined access SHALL refuse before any read, report the actual access state, and leave stored records untouched. An empty result MUST NOT be accepted as evidence of access, because a process without access is answered with no events rather than an error. Acquisition SHALL run outside the main process, and event data MUST NOT be uploaded or sent to a model during ingestion.

#### Scenario: Access is not full
- **WHEN** calendar access is write-only, denied, restricted or not yet determined at the start of a run
- **THEN** the run refuses before reading, Settings and Content report that specific state with the raw status recorded for diagnosis, and previously imported occurrences remain browsable

#### Scenario: Access granted but the store returns nothing
- **WHEN** full access is reported and a window read returns no events at all
- **THEN** the run stores nothing, marks nothing removed, and reports the empty read rather than treating it as an authoritative empty calendar

#### Scenario: Originals are untouched
- **WHEN** a complete import runs against the user's real calendars
- **THEN** every event, calendar, account and alarm in the Mac's Calendar is unchanged afterwards, and no invitation response is sent

### Requirement: Apple Calendar bounded committed progress and catch-up
The first walk of an Apple Calendar account SHALL cover a fixed window: the 730 days before now and the 365 days after it. The walk SHALL proceed in bounded slices whose progress is committed with the records it produced, so an interrupted run resumes from committed progress instead of restarting. Each snapshot SHALL declare the account and the time window it covers, and absence outside that declared window MUST NOT be treated as removal. Later runs SHALL re-walk the window to pick up edits the local store does not report incrementally, and SHALL import the slice the moving future edge reaches. A failed slice MUST NOT advance progress, and a retried slice MUST be idempotent. Enabled accounts SHALL also refresh through the shared continuous scheduler while Brief is running and awake, preserving these window and reconciliation rules.

#### Scenario: Interrupted first walk
- **WHEN** Brief exits partway through the first walk of an account
- **THEN** the occurrences already committed remain with their identities, coverage reports the walk as incomplete, and the next launch resumes from committed progress without duplicating records

#### Scenario: The window moves forward
- **WHEN** a later run happens after time has passed since the first walk
- **THEN** occurrences newly inside the future edge are imported, occurrences that fall behind the past edge are retained rather than deleted, and coverage reports both edges

#### Scenario: Edited events found by re-walking
- **WHEN** an event inside the window was edited in Calendar since the previous run
- **THEN** the re-walk commits its new revision, and unchanged occurrences produce no revision and no duplicate work

### Requirement: Apple Calendar removal and cancellation policy
An imported occurrence that the local store reports as canceled SHALL be kept, marked canceled, and shown as canceled together with when Brief learned it. An imported occurrence that a verified, complete, non-empty read of its own account and window no longer contains SHALL be kept and marked as no longer on the calendar, with the time Brief learned it. An empty, partial, failed, refused or unauthorized read, an account that the store did not expose on that run, and any occurrence outside the read's declared window MUST NOT mark or remove anything. A canceled or removed occurrence Brief never imported SHALL NOT be stored. Occurrences SHALL leave Brief only when the user deletes that account's imported data.

#### Scenario: Event deleted in Calendar
- **WHEN** the user deletes a meeting in Calendar and a complete window read no longer contains it
- **THEN** the stored occurrence is kept, marked as no longer on the calendar with the time Brief learned it, and shown that way in Content

#### Scenario: Account temporarily unavailable
- **WHEN** an account's calendars fail to load, return nothing, or the run is interrupted before its window is completely read
- **THEN** no occurrence of that account is marked removed, and coverage reports the incomplete read

#### Scenario: Cancellation that was never imported
- **WHEN** a canceled occurrence appears in the window that Brief never imported
- **THEN** it is not stored, and no record is created solely to mark it canceled

### Requirement: Apple Calendar activation, worker fencing and legacy retirement
Normal Apple Calendar Connect, Reimport Calendar and resumed ingestion of an already enabled account SHALL use the new source tables. An existing macOS calendar grant, legacy Apple Calendar Content rows or a saved permission preference MUST NOT activate a source account on their own; the user SHALL explicitly reimport, and boot SHALL NOT enable a calendar account discovered for the first time. Content SHALL read these tables directly, with no legacy Content or QMD projection or fallback. Compatibility with Search, Ask, Today, meeting Briefs, contact pages and contact documents is explicitly deferred to their own increments. Acquisition SHALL run under the account's connection generation, SHALL stop at the first fenced check after the account is disabled, and a worker crash MUST NOT leave an operation owned or a partially published occurrence. Legacy Apple Calendar rows of a reimported account SHALL be retired only after that account's walk completes; a partial or failed reimport SHALL retain them. Retirement SHALL remove Contacts that only legacy Apple Calendar rows supported and SHALL keep Contacts an Address Book card or another source supports. Saved-chat snapshots, other sources and the Mac's own Calendar MUST remain untouched.

#### Scenario: Existing grant does not import
- **WHEN** a profile that already granted calendar access and holds legacy Apple Calendar rows launches on this version
- **THEN** no source account is enabled and no import starts, Settings and Content offer Reimport Calendar, and the legacy rows stay readable until a reimport completes

#### Scenario: Newly added calendar account
- **WHEN** the user adds a new calendar account in macOS and relaunches Brief
- **THEN** the account is offered as available to connect and nothing is imported from it until the user enables it

#### Scenario: Disconnect during a run
- **WHEN** the user disconnects a calendar account while its walk is running
- **THEN** the run stops at its next fenced check, no work from the previous generation publishes afterwards, and the account's stored state is consistent on the next launch

#### Scenario: Today and meeting Briefs after retirement
- **WHEN** an account's reimport completes and its legacy Apple Calendar rows retire
- **THEN** Today, meeting Briefs, Search, Ask and contact documents show no Apple Calendar data, Content shows every imported occurrence from the source tables, and the gap is recorded as deferred work for the consumer increments rather than reported as an error
- **AND** attributable failures of old assertions that read legacy Apple Calendar storage do not block this change, while ingestion, Content, disconnect, privacy and recovery failures remain blocking

### Requirement: Enabled sources refresh during application lifetime
Brief SHALL automatically check every supported source kind, including Slack, while its process runs and the device is awake, using only explicitly enabled accounts with valid permission, credential and connection state. Startup and wake SHALL catch up missed changes without creating one job per missed interval. A newly discovered account, retained data, old grant or saved credential MUST NOT activate ingestion. Quit and sleep SHALL NOT be represented as periods of continuous acquisition.

#### Scenario: Source changes while Brief stays open
- **WHEN** an enabled source exposes a supported new or changed record after the initial import
- **THEN** an automatic check imports it through that source's existing identity and deletion policy without requiring reconnect, and durable projections eventually refresh its searchable state

#### Scenario: Retained and new accounts
- **WHEN** one account is disconnected with data retained and another account is discovered in a local store
- **THEN** neither is automatically acquired, retained data stays searchable and the discovered account requires explicit Connect

#### Scenario: WhatsApp while the phone is offline
- **WHEN** an enabled WhatsApp account's check runs while the user's phone is offline
- **THEN** the check imports what WhatsApp's servers deliver, records any older-history request that went unanswered as pending rather than complete, and retries it on a later check

#### Scenario: Slack while offline or paused
- **WHEN** an enabled Slack workspace's check is due while the Mac is offline or the workspace is paused by Slack's rate limit
- **THEN** the check is skipped and reported as offline or paused, nothing is marked deleted, and the next check after the network returns or the pause ends catches up

#### Scenario: Sleep and closed window
- **WHEN** the window closes while the app remains running, or the Mac later sleeps and wakes
- **THEN** acquisition continues only while the process runs awake, wake schedules a coalesced catch-up, and last-check timestamps remain truthful

### Requirement: Shared run ownership and fair progress
Automatic checks, startup, Connect, Reimport and file Retry SHALL share execution ownership. No account SHALL have concurrent source-mutating operations, including body hydration. Store-scoped drivers SHALL preserve their stronger exclusion boundary. Automatic triggers SHALL coalesce; explicit activation and window-change intent MUST NOT be lost. Bounded resumable work SHALL allow other eligible sources to progress without waiting for an entire large import or file backlog.

#### Scenario: Timer races Reimport
- **WHEN** a timer fires while the user requests a changed import window
- **THEN** only one operation owns the affected account/store, the explicit window request is retained, and no stale completion overwrites its progress

#### Scenario: Large import and another source
- **WHEN** a long Mail import or attachment transfer is active and another source becomes due
- **THEN** the other source receives execution without waiting for that entire import or attachment backlog, and search requests remain responsive

#### Scenario: Interrupted full snapshot
- **WHEN** an atomic Contacts snapshot is interrupted before authoritative completion
- **THEN** scheduling neither publishes partial cards nor marks the source successfully checked, and recovery refetches or resumes according to its existing snapshot contract

### Requirement: Durable refresh health and bounded recovery
Each account SHALL expose persistent last-attempt, last-successful-check and retry/blocked state independently of acquisition checkpoints, file readiness and index coverage. Only complete validated checks SHALL advance successful-check time. Transient failures SHALL use bounded exponential backoff and provider retry delays. Permission loss and revoked credentials SHALL suspend affected acquisition without repeated consent prompts or hot retry loops. Worker exit SHALL release only affected ownership and resume from committed progress without duplicate effects.

#### Scenario: Empty delta versus failed request
- **WHEN** a validated delta contains no changes, or a request fails or yields before completion
- **THEN** only the complete validated delta advances successful-check time, and failure/yield preserves the prior success and committed checkpoint

#### Scenario: Shared Google credential revoked
- **WHEN** Google's shared credential is revoked during one source's request
- **THEN** dependent Google sources become reconnect-required, local sources can continue, committed records remain, and stale token refreshes cannot restore the old grant

#### Scenario: Native permission denied
- **WHEN** a scheduled read encounters revoked Full Disk Access, Contacts access or full Calendar access
- **THEN** the account reports permission-required, old records remain available, no deletion is inferred, and automatic checks do not repeatedly prompt

#### Scenario: Crash or backward clock change
- **WHEN** the worker crashes around a source commit or the system clock moves backward
- **THEN** recovery neither duplicates committed effects nor creates an immediate infinite retry loop, and other accounts retain their own status

#### Scenario: Boot failure replaces stale Gmail unavailability
- **WHEN** a current enabled Gmail metadata run at startup or manual retry fails with a retryable error while durable health is blocked by an older unavailable error
- **THEN** its attempt and failure are recorded, the stale block becomes a bounded automatic retry respecting provider delay, prior success and imported records are retained, and stale/cancelled/file-only work cannot change that health

### Requirement: Disconnect wins over every scheduled phase

Disconnect/cancel SHALL preserve existing enabled-state and keep/delete semantics, fence operations before settlement, remove pending automatic acquisition, and reject late source, checkpoint, file, credential and scheduling-state publication. Retained accounts SHALL remain disabled after restart. Pending deletions SHALL recover before affected acquisition resumes; unrelated accounts and generated Ask answers SHALL remain protected; affected source evidence SHALL be purged.

#### Scenario: Disconnect between check and file publication

- **WHEN** the user disconnects an account during an automatic check or file transfer
- **THEN** its old-generation work cannot publish, keep mode retains committed data, delete mode uses durable scoped cleanup, and neither mode schedules a reconnect

### Requirement: Freshness and derived readiness are separately visible
Settings and Content SHALL distinguish queued/checking, last successful check, retry delay, permission/reconnect required, unavailable and disconnected states. File readiness and keyword/semantic/Contact projection readiness SHALL remain separate. New committed data SHALL refresh relevant active views without a reconnect or navigation reset. Ask's reviewed and saved snapshots MUST NOT silently change or trigger an answer when live source data updates.

#### Scenario: Messages ready before files and embeddings
- **WHEN** message acquisition succeeds but attachments or search projections remain pending
- **THEN** users can inspect committed Content with its accurate body/file status and see both last-check time and incomplete derived readiness, rather than a false all-synced claim

#### Scenario: Source changes during Ask review
- **WHEN** an automatically refreshed source changes after being reviewed for Ask
- **THEN** existing Send-time revision checks require updated review and no background answer is generated

### Requirement: Continuous ingestion stays read-only and locally private
Scheduled runs SHALL reuse current read-only source access, credential protection, sanitization and scoped deletion authority. Personal, work and ambiguous Content SHALL follow the same local acquisition/projection path without cloud inference. No additional native grant or bundle identity SHALL be required. No background Brief generation, source-side mutation, new cloud transport or remote embedding SHALL be introduced. A source's own acquisition connection (the Google APIs, or a WhatsApp account's linked-device connection) is not a new transport; a WhatsApp check SHALL send only the traffic the WhatsApp Web protocol requires of a linked device, never a message, reaction, read receipt, chat-state change or available presence.

#### Scenario: All privacy contexts
- **WHEN** personal, work and ambiguous records are acquired automatically
- **THEN** they retain their stored contexts, source APIs receive only the existing read requests, and no content is sent to an answer model or remote embedding service

#### Scenario: WhatsApp checks stay silent to contacts
- **WHEN** scheduled WhatsApp checks import new incoming messages over several hours
- **THEN** senders see no read receipt, typing state or online presence caused by Brief, and the phone keeps showing the messages as unread

### Requirement: Real data and deterministic failure evidence
Acceptance SHALL exercise enabled real sources with private, independent expectations and report each source's observed no-op, update, restart and freshness evidence separately. Denied, unavailable, empty and not-observed cases MUST NOT count as passed update coverage. Crash, disconnect and destructive tests SHALL use owned isolated profiles/fixtures. Validation MUST preserve original applications, the normal profile, credentials, existing grants and the shared dev bundle signature. Committed evidence SHALL contain aggregate metrics and redacted codes only.

#### Scenario: No real edit observed
- **WHEN** an actual source is read successfully twice but no supported change occurs
- **THEN** evidence establishes real no-op/replay behavior only, while update coverage is marked not observed and deterministic fixtures supply separately labeled coverage

#### Scenario: Repeated unchanged checks
- **WHEN** multiple automatic cycles read unchanged source data
- **THEN** stable record identities, revisions and files remain unchanged, no redundant embeddings are enqueued, and request counts and CPU/latency costs are measured

### Requirement: WhatsApp read-only acquisition boundary

The backfill worker SHALL use WA-JS only inside the existing Brief Chrome session for direct and group chat reads. Checks SHALL preserve unread indicators, skip unsupported sources, use bounded history and reconcile missed events. Brief SHALL keep partial history distinct from a completed import and protect saved records on unavailable or incomplete reads. Diagnostics SHALL exclude message text, captions, media bytes and counterpart identifiers.

#### Scenario: Unread messages are available
- **WHEN** an unread chat has local messages
- **THEN** Brief imports eligible messages without opening the chat, sending a receipt or marking it read

#### Scenario: Incompatible page or wrong account
- **WHEN** the existing page cannot prove identity or expose the required capability
- **THEN** Brief defers or reports the issue without launching another browser, using another login or advancing progress

#### Scenario: Media and events
- **WHEN** a leased page reports changed messages or an eligible file
- **THEN** Brief reconciles them through ordinary ingestion and download limits and catches up after interruptions

#### Scenario: Schema drift
- **WHEN** a collection is incompatible
- **THEN** Brief shows an update requirement and preserves stored messages and progress

#### Scenario: Excluded chat kinds
- **WHEN** the list includes status broadcasts, channels or broadcast lists
- **THEN** Brief skips them and excludes calls, polls and locations without inferring deletions

#### Scenario: Offline Mac
- **WHEN** the connection is offline
- **THEN** Brief preserves committed data and resumes after connectivity returns

### Requirement: WhatsApp committed progress and reconciliation
WhatsApp acquisition SHALL fix a lower time bound when a walk starts, from the account's chosen window (3, 6, 12 or 24 months, default 12). New rows SHALL be found by a monotonic store-row cursor. Progress SHALL be committed in the database together with the records and projection work it covers. A cursor SHALL belong to one store epoch: a new or re-created store SHALL start a new walk, which updates or confirms existing records by identity. Each check SHALL reconcile every message in the window that the store marks deleted or edited against the stored records. Because in-place changes do not move the row cursor, a resumable reconciliation of the whole window SHALL also revisit every message in the window within a bounded number of scheduled dispatches. It SHALL update changed records, including reaction changes, and produce no revision for unchanged ones. Messages older than the window, messages aging out of it, and a narrowed window MUST NOT delete a stored record. A widened window SHALL start an idempotent new walk.

#### Scenario: Process dies around a page commit
- **WHEN** the worker is terminated before a page commits, or after the commit but before acknowledgment
- **THEN** restart resumes from durable state without losing or duplicating any message effect

#### Scenario: Reaction removed in place
- **WHEN** a reaction on a stored message is removed while no new row reaches the cursor
- **THEN** the whole-window reconciliation updates the message within its bounded cycle, and repeated checks of unchanged data create no revisions or embedding work

#### Scenario: Window boundaries
- **WHEN** messages fall just before, at or after the lower bound, or the user later narrows the window
- **THEN** the window is enforced exactly on import, and narrowing deletes nothing

### Requirement: WhatsApp deletion policy

Only an explicit tombstone accepted from the helper SHALL mark an imported WhatsApp message Deleted at source. Sender-for-everyone and user-for-self reasons SHALL remain distinguishable. Brief SHALL preserve its last acquired text, quote, reactions, attachment metadata and already-verified owned files under source-record-lifecycle even when the helper erased its own payload. Missing chats, helper pruning, leaving a group, a lost link or a narrowed window SHALL NOT prove deletion. An unseen tombstone SHALL not create an invented record. Proven deleted-at-source records SHALL remain in Content, keyword/semantic/Contact-expanded Search and unfiltered Ask reads/listings by their existing identity, with deletion provenance and honest acquisition coverage. Active Inbox, Unread and Threads SHALL exclude them. A late history response SHALL not clear deletion or supersede retained content. Explicit Delete from Brief SHALL purge all retained versions and source-bearing Ask evidence and suppress ordinary redelivery.

#### Scenario: Chat missing from the store

- **WHEN** a chat Brief imported no longer appears in the helper store without a tombstone
- **THEN** its records stay unchanged and browsable without a fabricated deletion label

#### Scenario: User deletes a message for themselves on the phone

- **WHEN** the helper proves the user deleted an imported message for themselves
- **THEN** Brief retains acquired text and files labelled Deleted at source with that reason, available to Search and new Ask

#### Scenario: Deleted revision fully indexed

- **WHEN** a provider tombstone commits and the retained record is reindexed or the index rebuilt
- **THEN** last acquired content remains searchable once current with deletion provenance, and unrelated records stay unchanged

#### Scenario: Known ID and listing after deletion

- **WHEN** Ask reads a source-deleted message by ID or the user inspects an older answer
- **THEN** new reads return labelled retained content and the older citation retains its exact evidence version

#### Scenario: Sender deletion with old chunks still present

- **WHEN** an explicit sender tombstone commits while old search chunks or an acquisition page remain pending
- **THEN** current lifecycle provenance marks eligible retained results Deleted at source, stale history cannot clear it, and a later local purge immediately excludes every stale result

#### Scenario: Stored inspection and saved answer copies

- **WHEN** a user inspects a source-deleted WhatsApp record or a saved answer that used it
- **THEN** the record shows retained acquired content with Deleted at source and the old answer resolves its exact source-owned evidence version; Delete from Brief purges both without changing generated prose

#### Scenario: Local purge after source deletion

- **WHEN** the user deletes that retained message from Brief
- **THEN** Search, tool reads, saved evidence and media are fenced immediately, durable cleanup removes every retained version, and old citations show Deleted from Brief

### Requirement: WhatsApp older history on request
Linking delivers only the history WhatsApp chooses to send. For each imported chat whose oldest stored message is newer than the window's lower bound, Brief SHALL ask the user's phone for older messages through the helper, one chat at a time. It SHALL use a bounded number of requests per scheduled dispatch, and SHALL resume across restarts. Each chat SHALL record whether it reached the window, the phone reported nothing older, or the request went unanswered. An unanswered request SHALL be retried on later checks with backoff. Older messages SHALL be imported through the same identity, fidelity and deletion rules. Brief SHALL report older-history coverage per account and SHALL NOT claim a complete window for a chat that has not reached it.

#### Scenario: Phone online
- **WHEN** a chat's oldest stored message is two months old and the window is twelve months
- **THEN** successive checks import older messages until the chat reaches twelve months or the phone has nothing older, and coverage then reports that chat complete

#### Scenario: Phone offline or unanswered
- **WHEN** the phone does not answer an older-history request
- **THEN** the chat reports older history pending, messages already imported are unaffected, and a later check retries

### Requirement: WhatsApp worker fencing and activation

WhatsApp acquisition, older-history requests, attachment downloads and explicit composer operations SHALL run off the main process under the shared source and account lifecycle. Mutating/session-owning helper turns SHALL serialize per account across sync, history, media retry, send, group creation and unlink. Lock-free media downloads SHALL retain their independent path. Explicit queued composer actions SHALL receive the next available safe turn with bounded fairness for acquisition, while independent accounts continue independently. An active or orphaned helper SHALL be stopped or settled before its store ownership is released, a replacement helper mutates that store, or retention deletes it. The fixture helper SHALL exercise the same worker path. Account, request and connection generation SHALL fence record delivery and file publication. A disabled account SHALL stay disabled across restart, even when its store, session or records remain. Boot SHALL resume only enabled accounts whose link is still valid. The shared continuous scheduler SHALL run each enabled account's checks, attributing the budget per account.

#### Scenario: Disconnect during sync or download

- **WHEN** a WhatsApp account is disabled while its sync, older-history request or download is running
- **THEN** the helper process is stopped, late source writes and file publications from the old generation are rejected; Keep may retain exact private outcome evidence through its quiesced receipt-mirroring stage without reactivating the account or publishing new records, while Delete rejects all late publication, and other accounts' work continues

#### Scenario: Retained store is not activation

- **WHEN** Brief starts with a paired store whose account the user disconnected with data kept before a crash interrupted the release
- **THEN** the store is removed by the replayed release, no sync runs, and the account stays disconnected with retained data

#### Scenario: Send waits for sync and status remains read-only

- **WHEN** Send is accepted during an active sync and recovery later checks its operation
- **THEN** the send gets a safe coordinated turn, acquisition is not starved, and status checks cannot dispatch another write

### Requirement: Responsive Settings source status
Opening Settings and refreshing its source status SHALL keep navigation and unrelated Settings controls usable while status data is loading, slow or unavailable. Preferences SHALL load independently of source status. Record, file and projection counts SHALL reflect committed local data and remain distinct from successful acquisition. Unknown counts MUST NOT be presented as zero, and a failed refresh MUST NOT present an old snapshot as current. Reading status MUST NOT activate a source, start an import, request permission, download a model or change records.

#### Scenario: Large import with slow status reads
- **WHEN** a user opens Settings on a profile with large imports and source status takes time to return
- **THEN** preferences and unrelated controls load independently, source status is visibly loading, and the user can navigate away before the status request completes

#### Scenario: Failure after a successful snapshot
- **WHEN** a source status refresh fails after Settings displayed a successful snapshot
- **THEN** the previous snapshot is identified as stale or unavailable, unrelated controls remain usable, and a later successful refresh restores current status

#### Scenario: First status read fails
- **WHEN** no successful status snapshot exists and its initial read fails or times out
- **THEN** Settings displays status unavailable without fabricating counts or a connected state, and recovery does not require restarting the app

#### Scenario: Permission and indexing states
- **WHEN** a source needs permission or reconnect, another is disconnected with retained data, and file or projection work remains pending
- **THEN** Settings preserves each source's actual state and reports acquisition, files and projection readiness separately, without prompting or acquiring data as a side effect of the status read

### Requirement: Bounded Settings status refresh
Each mounted Settings status surface SHALL have at most one outstanding read. Timer ticks and connector notifications during a pending read SHALL coalesce instead of queuing repeated reads. Polling SHALL resume after settlement, at its normal interval. A connector change during a read SHALL cause at most one follow-up refresh after that read settles. Replies from an unmounted or superseded page MUST NOT overwrite its successor's state.

#### Scenario: Slow poll across several intervals
- **WHEN** a source status read remains pending through several polling intervals
- **THEN** no additional read is dispatched for that surface, and one normal polling cycle resumes after the pending read settles

#### Scenario: Burst of connector changes
- **WHEN** several connector notifications arrive while Settings is refreshing connector status and WhatsApp history
- **THEN** the notifications coalesce into at most one follow-up refresh and its result eventually reflects the changed state

#### Scenario: Navigate away during a read
- **WHEN** a user leaves Settings before a status read returns and later reopens it
- **THEN** the old reply cannot change the reopened page and polling from the old page stops

#### Scenario: Status worker exits
- **WHEN** the process serving local status reads exits during a request
- **THEN** the request settles as unavailable, the UI remains usable, and a later read can recover without duplicating source operations

### Requirement: Obsidian read-only acquisition boundary
Obsidian acquisition SHALL:
- only list folders, read file metadata, read note files inside the connected vault, and read the one Obsidian settings file `.obsidian/app.json` for Excluded files;
- open any other vault file only to display an embed of a live note whose detail is open (content-media), never during a check;
- never write, create, rename or delete any file in the vault, including `.obsidian/`;
- skip folders and files whose names begin with a dot;
- not follow symbolic links;
- read nothing outside the vault folder;
- make no network request;
- not communicate with the Obsidian app, its plugins or its caches;
- work the same whether Obsidian is open or closed.

#### Scenario: Symbolic link out of the vault
- **WHEN** a vault contains a symbolic link to a folder outside it
- **THEN** Brief does not read anything through that link

#### Scenario: Hidden tool folders
- **WHEN** a vault contains `.obsidian/`, `.trash/` or other dot-folders created by tools
- **THEN** none of their files become notes or are read as notes

### Requirement: Obsidian's Excluded files are honored
Each check SHALL read the vault's Excluded files setting (`userIgnoreFilters` in `.obsidian/app.json`) and match it exactly as Obsidian does. Each entry is trimmed and empty entries are ignored. A note matching any entry SHALL NOT be imported:
- an entry longer than two characters written as `/pattern/` matches a note whose vault-relative path matches the regular expression, ignoring case;
- any other entry matches a note whose vault-relative path starts with it, ignoring case, with no folder boundary (`Arch` also matches `Archive/Plan.md`).

Brief SHALL treat an excluded note like a removed note, with the reason "excluded in Obsidian":
- a stored note that becomes excluded SHALL leave Search and every Ask tool result and stay readable in Content, marked with that reason;
- a note that stops being excluded SHALL return, or be imported if it never was.

An entry whose pattern is not a valid regular expression SHALL be skipped and reported in the vault's coverage, while the other entries still apply. A settings file that exists but cannot be read or parsed SHALL leave the last applied exclusions in force. A vault without the file or without the setting SHALL have no exclusions.

#### Scenario: Excluded templates folder
- **WHEN** the vault's Excluded files list contains `Templates/`
- **THEN** no note under `Templates/` appears in Content, Search or Ask

#### Scenario: Regular-expression entry
- **WHEN** the list contains `/\.excalidraw$/`
- **THEN** notes whose path matches it are not imported and other notes are

#### Scenario: Plain entry is a prefix, ignoring case
- **WHEN** the list contains `arch`
- **THEN** notes under `Archive/` and a note named `Arch notes.md` are not imported, as Obsidian hides them

#### Scenario: Exclusion added later
- **WHEN** the user adds `Archive/` to Excluded files after `Archive/` notes were imported
- **THEN** on the next check those notes leave Search and Ask and show "Excluded in Obsidian" in Content

#### Scenario: Exclusion removed
- **WHEN** the user removes an entry from Excluded files
- **THEN** the notes it excluded return to Search and Ask on the next check

#### Scenario: Unreadable settings file
- **WHEN** `.obsidian/app.json` exists but holds invalid JSON while Obsidian rewrites it
- **THEN** the previously applied exclusions stay in force and no note changes state because of it

#### Scenario: Invalid pattern
- **WHEN** one entry is `/[unclosed/`
- **THEN** that entry is skipped and shown in the vault's coverage, and the other entries still apply

### Requirement: Obsidian change detection by polled walk
Each Obsidian check SHALL walk the vault and read every file's size, modification time, change time and inode. It SHALL compare them with the values stored for that path, and read only files that are new or whose values differ. A read file whose content hash is unchanged SHALL NOT create a new revision.

A file whose size or times change during reading SHALL be skipped for that check and retried on the next one. A check SHALL be finite and resumable: a large first import SHALL commit in bounded pages across checks and resume where it stopped. A check that starts after Brief was closed SHALL detect every change made meanwhile, with no background process running while Brief is closed.

A completed check SHALL NOT be reported as Search or Contact projection completion.

#### Scenario: One note edited
- **WHEN** the user edits one note in a vault of thousands
- **THEN** the next check reads that note only and Search and Ask see the new text after the note's projection completes

#### Scenario: Touched but unchanged
- **WHEN** a sync tool rewrites a note with identical content
- **THEN** no new revision is created and nothing is re-indexed

#### Scenario: Edit preserving the modified time
- **WHEN** a tool writes a note but restores its previous modification time
- **THEN** the changed change time causes the note to be read, and its new text is stored

#### Scenario: Note caught mid-save
- **WHEN** Obsidian autosaves a note while Brief is reading it
- **THEN** that note is skipped for this check and stored complete on a later one

#### Scenario: Edits while Brief was closed
- **WHEN** the user edits, adds and deletes notes while Brief is not running
- **THEN** the first check after launch stores the edits and additions and marks the deletions removed

### Requirement: One-minute checks for local note sources
While Brief is open, each enabled Obsidian account and each enabled Apple Notes account SHALL be scheduled for a check about once a minute after its last completed check, using the scheduler's existing jitter, backoff and fairness. The interval of every other source SHALL be unchanged. A large vault's check SHALL NOT hold up checks of other sources.

#### Scenario: Apple Notes edit
- **WHEN** the user edits an Apple note while Brief is open
- **THEN** Brief starts a check that sees the edit within about a minute and a half of the previous check, rather than within five minutes

#### Scenario: Large vault beside other sources
- **WHEN** a 100,000-note vault is checked while Gmail and iMessage are enabled
- **THEN** Gmail and iMessage checks keep their own schedule

### Requirement: Receipts of a superseded ingestion operation are removed
When an account begins a new ingestion operation, Brief SHALL remove the batch receipts of that account's earlier operations in the same transaction that makes the new operation current. Brief SHALL keep every receipt of the current operation, so that a replayed batch of the current operation is still answered from its receipt. Removing receipts SHALL NOT change any source record, checkpoint or projection work.

#### Scenario: Earlier receipts go when a new operation begins
- **WHEN** an account that holds receipts from earlier operations begins a new operation
- **THEN** the account holds no receipt of any earlier operation, and its records and checkpoints are unchanged

#### Scenario: The current operation still replays
- **WHEN** a batch of the current operation is delivered a second time
- **THEN** Brief answers it from its receipt and does not apply it again

#### Scenario: Another account's receipts are untouched
- **WHEN** one account begins a new operation
- **THEN** every other account's receipts are unchanged

#### Scenario: A batch of a superseded operation is still refused
- **WHEN** a batch arrives for an operation that is no longer its account's current one
- **THEN** Brief refuses it as stale, as before

### Requirement: Slack acquisition detects changes and walks only what changed
Slack acquisition SHALL run in the backfill worker, one workspace at a time per lane. Each check SHALL first read the workspace's unread counts, and SHALL walk only selected conversations whose latest activity is newer than Brief's stored mark, plus threads whose latest reply is newer than stored. A walk SHALL fix a lower time bound when it starts, from the workspace's import window, and SHALL commit messages, threads, cards and checkpoints page by page so an interrupted walk resumes without re-reading committed pages. Each catch-up of a changed conversation SHALL re-read its last 48 hours so recent edits and late thread replies arrive. Replies to threads whose parent is older than that overlap SHALL arrive two other ways, in the first import and after it. Threads the user follows: a check SHALL read Slack's followed-threads view down to the newest reply it has already seen whenever Slack's unread counts report unread replies in followed threads of a selected conversation, and otherwise at least every 5 minutes (so replies the user already read in Slack still arrive), and SHALL read the replies of each followed thread in a selected conversation whose newest reply is newer than what Brief holds, from that point; each thread's follow state and read point SHALL be kept for the Inbox. Every other thread: each selected conversation SHALL be searched for thread replies at most every 15 minutes, a few conversations per check within the search pace, from its previous search (the last 48 hours the first time); Brief SHALL read the threads of replies it does not hold. A conversation Slack will not limit the search to SHALL be skipped until the catalog is read again; a failed search SHALL be retried at the next round. Neither way SHALL move a conversation's own walk marks. A first import SHALL import DMs and group DMs newest first before channels, so recent conversation appears early. Checks SHALL not block local sources or other workspaces.

#### Scenario: Quiet workspace
- **WHEN** a check runs and the unread counts show no selected conversation changed since the last check
- **THEN** no history request is made for that workspace

#### Scenario: Interrupted first import
- **WHEN** Brief quits halfway through a channel's first import and relaunches
- **THEN** the walk resumes after the last committed page, and no message is imported twice

#### Scenario: Late reply in an old followed thread
- **WHEN** a colleague replies today to a thread from last year that the user follows, in a selected channel with no other activity
- **THEN** the next check (within about 30 seconds while the reply is unread in Slack, within about 5 minutes once the user has read it there) reads that thread's new replies and the reply appears in Content, without the channel being walked again

#### Scenario: Late reply in an old thread nobody follows
- **WHEN** a colleague replies today to a month-old thread the user does not follow, in a selected channel
- **THEN** within about 15 minutes the channel's thread search finds the reply and Brief imports it

#### Scenario: Recent edit
- **WHEN** a message from yesterday is edited in Slack
- **THEN** the next check of its conversation records the edited text as a new revision of the same record

### Requirement: Slack provides no deletion evidence
Slack's history never reports a deleted message, so Brief SHALL NOT delete or mark an imported Slack message because it is missing from a walk, a narrowed window, a deselected conversation or a conversation the user left. An imported message deleted in Slack SHALL remain in Brief until the user deletes the workspace's data. A conversation archived in Slack SHALL keep its records and SHALL be marked archived in the catalog.

#### Scenario: Message deleted in Slack
- **WHEN** a colleague deletes a message Brief already imported
- **THEN** Brief keeps the message, and Settings' Slack help states that deletions in Slack are not reflected

#### Scenario: User leaves a channel
- **WHEN** the user leaves an imported channel
- **THEN** its imported messages remain, and no further messages from it are imported

### Requirement: A run without progress is ended
Every scheduled or explicit source run SHALL report progress to the main process as it commits pages or transfers bytes. A run that reports no progress for a bounded time (the progress deadline, measured from its last committed page or byte progress, not from its start) SHALL be ended by the main process with the reason `run-stalled`; the account SHALL show a failed check with that reason, its committed pages and checkpoint SHALL stand, and its next check SHALL be scheduled by the existing bounded backoff. Ending the run SHALL release only that run's ownership; other accounts' runs SHALL continue, and the next run on the ended account SHALL start a fresh worker if the stalled one did not exit. A slow but progressing run (a large first import, a long file transfer) SHALL NOT be ended while it keeps committing. File transfers keep their existing five-minute no-bytes rule.

#### Scenario: A driver stuck in a loop
- **WHEN** a source run commits a page and then makes no further progress for the deadline
- **THEN** the run is ended with `run-stalled`, the account's row shows that failure, the committed page remains, and the next scheduled check for that account runs a fresh run

#### Scenario: A large but healthy import
- **WHEN** a first Gmail import takes an hour but commits a page every few seconds
- **THEN** it is never ended for stalling

#### Scenario: Another account keeps importing
- **WHEN** one Slack workspace's run is ended for stalling while another workspace's run is committing
- **THEN** the second run is untouched and finishes normally

### Requirement: Unchanged re-delivered records write nothing
When a source delivers a record that Brief already holds unchanged (the same input fingerprint, the same normalization version, the same stored fingerprint, and still live), acquisition SHALL NOT rewrite the record and SHALL NOT change any derived counter or generation that depends on record changes. Facts a source records about having seen a record in the current walk, which its reconciliation uses to tell present records from absent ones, SHALL still be recorded in the same committed transaction as the delivery. A changed, revived or re-normalized record SHALL be written exactly as before.

#### Scenario: Reconciliation re-delivers an unchanged window
- **WHEN** a WhatsApp reconciliation or an Apple Calendar walk re-delivers thousands of records that have not changed
- **THEN** no record row is rewritten, no attention generation moves, and Apple Calendar still marks every re-delivered occurrence as seen in the current walk

#### Scenario: One record changes among unchanged ones
- **WHEN** a page re-delivers unchanged records and one edited record
- **THEN** only the edited record gains a revision and is written, and it is projected as before

#### Scenario: Normalization changes
- **WHEN** Brief's normalization version changes and a source re-delivers a record with the same input
- **THEN** the record is re-normalized and written

### Requirement: Outlook Mail acquisition is read-only
Outlook Mail acquisition SHALL send Microsoft only read requests for the account's own mailbox, for exactly these operations:
- reading the signed-in profile;
- listing mail folders and their changes;
- listing a folder's message changes;
- reading one message's metadata, body and headers;
- listing a message's attachments and reading one attachment's bytes.

It SHALL NOT send, move, delete, flag, categorize or mark any message, change any folder or setting, or read any other user's mailbox. A request outside these operations SHALL be refused inside Brief before it leaves the device.

#### Scenario: Reading changes nothing in Outlook
- **WHEN** Brief imports, marks read in Brief, stars in Brief and runs Mark all read on an Outlook account
- **THEN** Outlook shows the same read state, flags, folders and messages as before

### Requirement: Outlook Mail holds every folder except junk and trash
Outlook Mail SHALL import every mail folder of the account, including nested folders, except:
- Junk Email, Deleted Items and Sync Issues, together with their subfolders;
- the Outbox.

**Folder changes:**
- A folder that appears later SHALL be walked in its next check.
- A held folder that is deleted, or moved under an excluded folder, SHALL stop being walked. Its messages SHALL stay stored and SHALL be treated like any held message that left the held folders.
- Messages outside the held folders SHALL NOT be shown in Inbox, its filters, Content lists, Search or Ask. This mirrors Apple Mail, where mail in mailboxes Brief does not import is not shown.

#### Scenario: Junk is never fetched
- **WHEN** an account's Junk Email holds messages inside the import window
- **THEN** none of them is fetched or stored

#### Scenario: New folder
- **WHEN** the user creates a folder "Clients" in Outlook and files mail into it
- **THEN** the next check imports that folder's messages within the window

### Requirement: Outlook Mail walks a fixed window and catches up by change lists
Each Outlook Mail account SHALL keep its own import window, chosen at Connect from 3, 6, 12 or 24 months (default 12), and later Connects SHALL offer the next account's window without changing this one's.

**First walk of each held folder:**
- It SHALL list messages received on or after a lower bound fixed when the walk starts.
- It SHALL commit page by page, with a durable checkpoint acknowledged with each page, so an interrupted walk resumes after its last committed page.
- A message not yet held SHALL be skipped when it is older than the bound.

**Later checks:**
- Each later check SHALL ask Microsoft for each held folder's changes since its last committed change point.
- It SHALL apply the additions, updates and removals Microsoft reports before advancing that folder's change point.
- A held message SHALL keep being updated wherever it goes.

**Expired change point:** when Microsoft reports a folder's change point as expired, Brief SHALL walk that folder again within the window and then verify every retained message of the account in bounded pages. It SHALL delete nothing because of the re-walk itself, the same way Gmail recovers from expired history.

#### Scenario: Interrupted first import
- **WHEN** Brief quits halfway through an account's first walk of Inbox and is opened again
- **THEN** the walk resumes after its last committed page and no message is stored twice

#### Scenario: Expired change point
- **WHEN** Microsoft reports the Archive folder's change point expired
- **THEN** Brief re-walks Archive within the window, then verifies retained messages, and no held message is deleted unless Microsoft answers that it no longer exists

### Requirement: Outlook Mail deletes only on Microsoft's proof

Brief SHALL mark an imported Outlook message Deleted at source only when Microsoft proves it no longer exists. It SHALL retain acquired content and versions under source-record-lifecycle, including after an earlier unheld-folder transition. When a folder's changes report a held message removed from that folder, Brief SHALL read that message again and act on the answer:

- **No longer exists:** retain and label Deleted at source; make last acquired content available to Search and new Ask without asserting a current held folder.
- **Now in another held folder:** keep it, in its new folder.
- **Now in Deleted Items, Junk Email or another folder Brief does not import:** keep it with its new folder, and do not show it.
- **Any other outcome** (an error, throttling, a timeout or a refused request): change nothing; the message SHALL be checked again later.

Absence from a walk, a narrowed window, a removed folder or an empty response SHALL NOT delete or mark any message.

#### Scenario: Message deleted for good

- **WHEN** the user empties Deleted Items in Outlook and the next check finds a held message gone
- **THEN** Brief retains acquired content and owned files labelled Deleted at source for Search and new Ask, excludes active Inbox/current card evidence, and keeps old citations version-bound

#### Scenario: Message moved to Deleted Items

- **WHEN** the user deletes a held message in Outlook, which moves it to Deleted Items
- **THEN** Brief keeps the record, no longer shows it in Inbox, Content, Search or Ask, and shows it again if the user moves it back to a held folder

#### Scenario: Microsoft unreachable during verification

- **WHEN** a removal is reported and the follow-up read fails because the network drops
- **THEN** the message stays as it was and is verified again on a later check

### Requirement: Outlook Mail runs at Microsoft's pace off the main process
Outlook Mail acquisition, bulk persistence and attachment downloads SHALL run off the main process under the shared source and account lifecycle, with one current operation per account.

**Pace:**
- At most four requests SHALL be in flight per Microsoft account.
- When Microsoft asks Brief to slow down, Brief SHALL wait at least as long as Microsoft says before the next request to that account, without counting the wait as a failure.
- One Microsoft account's operation SHALL run at a time across accounts, so accounts share the pace.

**Credentials and cancellation:**
- An expired access token SHALL end the run after its last committed page and be renewed before the account's work continues, without counting as a failure.
- A renewal Microsoft refuses SHALL move the account to "Reconnect needed" (microsoft-accounts).
- The account's long-lived credential SHALL never leave the process that stores it, and a renewed credential SHALL be stored only for its own account.
- Cancel SHALL stop the account's run and leave it disabled with its credential kept, which reads as paused.

**Connect** SHALL return once the credential is saved, and the import SHALL continue in the background.

#### Scenario: Throttled first import
- **WHEN** Microsoft answers a request with a request to wait 30 seconds
- **THEN** that account's import pauses for at least 30 seconds, then continues where it was, and Settings shows it importing rather than failed

#### Scenario: Cancel pauses
- **WHEN** the user cancels a running Outlook Mail import
- **THEN** the account stops importing, keeps its records and credential, and resumes only when the user connects it again

### Requirement: Outlook Mail attachments download beside messages
Message import SHALL commit attachment metadata and durable download work without waiting for bytes. Enabled Outlook Mail accounts SHALL download pending file attachments and attached emails one at a time per account, on their own lane beside checks, with the same Retry, Cancel, no-progress and Reveal rules as Gmail. Cloud link attachments SHALL never be downloaded.

#### Scenario: Large attachment
- **WHEN** a held message carries a 40 MB attachment
- **THEN** the message is readable at once with the attachment shown as downloading, and the copy appears when its bytes arrive

### Requirement: Gmail failure diagnostics are exact and locally private
Gmail SHALL distinguish throttling from server unavailability and preserve validated status, helper exit, operation, closed reason and retry facts across worker IPC into local diagnostics. Both IPC sides SHALL drop unsafe fields. Diagnostics SHALL contain no credentials, identifiers, paths, URLs, provider text or bodies. Existing consent and no-replay rules SHALL remain unchanged.

#### Scenario: Retried Google server failure
- **WHEN** Gmail exhausts retries for HTTP503 rather than HTTP429 or a throttling403
- **THEN** Settings reports temporary Gmail unavailability, and local diagnostics retain status503 without claiming a rate limit

#### Scenario: Quota refusal with sensitive provider text
- **WHEN** a Gmail throttling response includes sensitive text and identifiers
- **THEN** only validated status, closed operation/reason, helper exit and retry counters/delay survive worker serialization and logging

### Requirement: Apple Mail roots are metadata rather than message mailboxes

Apple Mail acquisition SHALL recognize a safe account-root URL with an empty folder path, such as `ews://ACCOUNT/`, without failing discovery of concrete mailboxes. Root-only metadata SHALL NOT create or enable an acquisition account, prove account presence for deletion verification, or supply a message folder. Concrete mailboxes SHALL retain their exact decoded account authority. Invalid or unsafe URLs SHALL remain visible acquisition failures. Brief SHALL NOT silently skip a message whose mailbox lacks a supported concrete folder.

#### Scenario: Exchange root beside several accounts

- **WHEN** the readable Mail index contains concrete mailboxes for 3 accounts and an empty Exchange root for one account
- **THEN** discovery finds the 3 concrete accounts regardless of catalog order
- **AND** enabled accounts can import through their existing bindings without a root-derived `mail-account-unavailable` failure

#### Scenario: Root metadata does not activate an account

- **WHEN** a new authority appears only in a safe account-root entry without a concrete mailbox
- **THEN** Brief does not create or enable an acquisition account for that entry
- **AND** boot preserves the enabled state of every existing account

#### Scenario: A vanished account leaves its root

- **WHEN** an imported account loses every concrete mailbox and its retained message rows, but its account-root metadata remains
- **THEN** the account check reports unavailable and retains the imported records and acquired versions
- **AND** the root does not authorize deletion, successful empty coverage or source-wide legacy retirement

#### Scenario: Invalid authority remains a failure

- **WHEN** a mailbox URL has a missing authority, invalid encoding, an unsafe decoded authority or no slash delimiter
- **THEN** acquisition fails visibly and preserves committed records and progress
- **AND** Brief does not convert the invalid entry into ignored root metadata

#### Scenario: A message references a root-only entry

- **WHEN** an otherwise eligible message references an account-root URL without a concrete message folder
- **THEN** acquisition reports an unsupported mailbox failure rather than silently omitting the message or inventing its folder

### Requirement: Apple Mail recovery preserves store identity and durable health

After root discovery is repaired, startup SHALL resume only previously enabled Apple Mail accounts through the existing validated metadata path. Current metadata outcomes SHALL replace obsolete discovery health without treating partial progress as a completed check. File-only work, cancelled work and stale generations MUST NOT clear metadata failures. A changed canonical path, device or inode SHALL continue to require explicit Reimport. Neither root recognition nor recovery SHALL reset the real profile, rewrite Mail data, silently accept a replacement store, or remove retained imported records.

#### Scenario: Enabled accounts carry an old discovery block

- **WHEN** startup finds enabled accounts blocked by `mail-account-unavailable` and the repaired discovery sees their concrete mailboxes under the unchanged store binding
- **THEN** startup resumes those accounts and validated metadata outcomes clear the obsolete discovery block
- **AND** only a complete validated check advances last-success, while resumable progress remains incomplete and eligible to continue

#### Scenario: Store identity differs after discovery recovers

- **WHEN** discovery succeeds but the current canonical path, device or inode differs from the saved binding
- **THEN** Brief reports `mail-store-reimport-required` and preserves retained records without claiming successful acquisition
- **AND** only explicit Reimport can establish a replacement epoch through the existing activation flow

#### Scenario: Permission remains denied

- **WHEN** startup or Reimport cannot read the Mail index because macOS denies access
- **THEN** Brief reports the permission failure and preserves imported records without advancing successful-check time
- **AND** the parser repair does not request new permissions or start an automatic consent loop

#### Scenario: Disconnected accounts and stale work remain fenced

- **WHEN** an account is disabled or its generation changes before a recovery result returns
- **THEN** the old result cannot enable the account, clear its metadata failure or publish records
- **AND** downloaded files alone cannot establish a successful metadata check

### Requirement: A Gmail message dated before 1970 does not stop its account's check

Brief SHALL accept a Gmail message whose provider received time is before 1970, which Gmail reports as a negative number of milliseconds. Brief SHALL treat that time as the message's received time and apply the account's import window and retention rules to it as to each other message. Brief SHALL continue to stop the check when a message has no received time or a received time that is not a whole number of milliseconds.

#### Scenario: Old-dated message outside the import window
- **WHEN** a Gmail check fetches a message with a negative received time that Brief does not hold and that is older than the account's import window
- **THEN** Brief skips the message and the check continues with the next message

#### Scenario: Message without a received time
- **WHEN** a Gmail check fetches a message that has no received time
- **THEN** the check stops with `gmail-missing-internal-date` and changes no record

### Requirement: WhatsApp attachment transfer and explicit recovery
WhatsApp SHALL commit metadata before transfer, then use the common size rule and its paced helper queue. It SHALL verify private copies before publication, retain cancellation and stall detection, and respect account fences. Brief SHALL only request phone recovery on explicit user action.

#### Scenario: Source and helper boundaries
- **WHEN** a transfer runs
- **THEN** Brief uses a Brief-owned temporary path and accepts recovered media only from a regular file inside the helper media folder
- **AND** attachment bytes stay outside renderer IPC and uploads
- **AND** a deleted message loses its copy and cannot queue another transfer

#### Scenario: Recover an expired photo
- **WHEN** WhatsApp reports a photo expired and the user opens the message
- **THEN** Brief shows the source state and offers the supported recovery action
- **AND** only selecting that action initiates the bounded phone request

#### Scenario: Historical imports
- **WHEN** an account imports eligible photos of 1 MB from last week and last year
- **THEN** both enter the automatic queue regardless of message age

#### Scenario: Interrupted download
- **WHEN** a download is interrupted, runs out of disk space, or the helper exits mid-transfer
- **THEN** incomplete bytes are never exposed as a copied file, the message stays committed, and the attachment reports an actionable retry or cancel state

#### Scenario: Crash around publication
- **WHEN** the worker exits between writing bytes, publishing the file and acknowledging completion
- **THEN** recovery verifies the file before reporting it copied, and reclaims orphaned temporary or unreferenced files

### Requirement: Message attachment acquisition by size
For all six message sources, Brief SHALL queue eligible attachments below 25,000,000 bytes independently of message age. It SHALL offer an explicit Download action for an eligible attachment of unknown size or at least 25,000,000 bytes. An automatic copy that reaches the cutoff SHALL stop and discard incomplete output. A ready private copy SHALL remain ready regardless of size.

#### Scenario: Exact boundary and unknown size
- **WHEN** eligible files measure 24,999,999 bytes, 25,000,000 bytes, 25,000,001 bytes and an unknown size
- **THEN** only the first qualifies automatically
- **AND** the remaining three wait for Download even after their message opens

#### Scenario: Resume existing work
- **WHEN** Brief upgrades or restarts with older attachment records
- **THEN** it reconciles eligible pending files in bounded batches within the existing import scope
- **AND** it preserves verified copies, explicit requests, user cancellations and freed files
- **AND** Slack retains its paced file lane, explicit-request priority, restart recovery and five-minute progress timeout

#### Scenario: Source cannot provide bytes
- **WHEN** an attachment is link-only, exceeds a provider cap, lacks its native original or is inaccessible
- **THEN** Brief shows the reason and only the source-supported actions

#### Scenario: Standalone Drive record
- **WHEN** Brief imports a 2 MB file from the standalone Drive library or a message contains its URL
- **THEN** neither record queues a binary attachment download

### Requirement: A walk completes with set-aside parts
A first import or a later walk of a source SHALL be recorded as complete when every part of the account was read or is set aside as source-item-resilience defines. Set-aside parts SHALL NOT keep a source in "Importing". Coverage SHALL say how many parts are set aside. The edge of an import window SHALL NOT move because of a set-aside part.

#### Scenario: A first import with 1 set-aside conversation
- **WHEN** a first import of Outlook Mail reads every folder and 1 conversation is set aside
- **THEN** the import is recorded as complete, the row shows the source as connected, and it shows 1 set-aside conversation

### Requirement: Every run records its failure in one place
A run that Connect, Reimport or the start of Brief began SHALL record a failure and its success in the same store as a scheduled check. Brief SHALL plan the retry of such a failure by the same backoff. Brief SHALL NOT keep a failure text of a source only in memory.

#### Scenario: Reimport fails and a scheduled check passes
- **WHEN** a Reimport of Google Contacts fails because the provider did not answer, and the next scheduled check completes
- **THEN** the Contacts row shows no failure, without a restart of Brief

### Requirement: Verify enabled browser accounts at launch and during inactivity
Brief SHALL queue a silent identity check for each eligible enabled browser identity when its profile is ready, without delaying the app window. Brief SHALL share verification among services with the same provider and account key. Successful authenticated activity for that identity SHALL refresh its verification time. Brief SHALL check an idle identity again and re-evaluate stale accounts after wake or network restoration. Brief SHALL release its browser lease after a check.

#### Scenario: Launch with several services and accounts
- **WHEN** the profile has four Google services sharing one identity, a second enabled identity and a disconnected account
- **THEN** Brief queues one check for each enabled identity and leaves the disconnected account alone

#### Scenario: Temporary failure and subsequent success
- **WHEN** the provider page is still loading or unreachable and a later read identifies the expected account
- **THEN** Brief retries with backoff and accepts the successful read without opening a sign-in window

#### Scenario: Recent activity and stale completions
- **WHEN** an account has recent authenticated activity or is disconnected while a check is in flight
- **THEN** recent activity postpones its idle check and a late completion cannot restore a disconnected account

#### Scenario: Confirmed sign-out or changed provider page
- **WHEN** a check confirms the expected account is signed out or the provider adapter has an established changed-page stop
- **THEN** Brief uses the existing manual sign-in or changed-page recovery flow for that account and preserves imported records

### Requirement: Bound the first connection pass before automatic sync

Brief SHALL show the window without waiting for verification. After mandatory startup safeguards, Brief SHALL give enabled connections the first opportunity to check access. Brief SHALL defer automatic source imports until all first attempts settle or 10 seconds elapse, whichever comes first. Brief SHALL keep outstanding checks eligible after this limit.

#### Scenario: All first attempts finish early
- **WHEN** all first attempts return within 3 seconds
- **THEN** Brief releases eligible automatic work immediately and keeps each source's cadence and saved progress

#### Scenario: Chrome is slow or offline
- **WHEN** Chrome has no usable page after 10 seconds
- **THEN** Brief releases the startup hold on eligible work without marking any pending connection failed or verified
- **AND** offline sources respect connectivity and provider limits, and local sources can sync

#### Scenario: No eligible identities
- **WHEN** the profile has only disabled, disconnected or retained accounts
- **THEN** Brief starts no checks, releases the hold immediately and makes no claim of successful verification

### Requirement: Verify independent providers concurrently

Brief SHALL allow up to 6 simultaneous independent browser identity checks in total during startup and user-requested checks. Brief SHALL allow only 1 check per identity at a time. Brief SHALL serialize accounts that cannot safely use independent pages. Services with the same provider and account key SHALL share 1 identity check. Local access checks SHALL use no browser slot. Each service SHALL require its own access evidence before Brief reports that service healthy.

#### Scenario: Several services share an identity
- **WHEN** 5 providers have 7 eligible identities with independent pages and several services share one identity
- **THEN** 6 identities can check together, each provider gets a turn before a second account and the seventh identity waits for a free slot
- **AND** a Google identity match alone cannot confirm Drive access

#### Scenario: Shared session state prevents parallel reads
- **WHEN** 2 accounts require the same provider session selection
- **THEN** Brief checks them in sequence even when another slot is available
- **AND** a manual batch joins active checks without exceeding 6 reserved or held slots

#### Scenario: A user action or generation change interrupts a check
- **WHEN** a write, sign-in, foreground request, disconnect, account replacement or shutdown interrupts verification
- **THEN** Brief yields or cancels the affected checks, releases their pages and discards stale results
- **AND** newer authenticated activity wins over a late failure

#### Scenario: Local access is unavailable
- **WHEN** a local permission is denied or a selected vault cannot be reached
- **THEN** Brief reports the affected source separately without a permission prompt, browser launch for that source or import

### Requirement: Recheck connections without starting imports

Brief SHALL use the same read-only checks for automatic and manual verification. It SHALL coalesce duplicate requests, honor provider limits and preserve sync schedules, checkpoints, retry history and pending writes. Verification SHALL clear only superseded connection warnings.

#### Scenario: Repeated checks during a provider delay
- **WHEN** the user requests 2 checks while a provider requires a longer wait
- **THEN** Brief keeps the earliest allowed time and queues at most 1 check per eligible identity without starting a sync

#### Scenario: Verification needs another attempt
- **WHEN** an exclusive browser operation prevents verification, a page times out or a different identity appears
- **THEN** Brief retries a busy check after 15 seconds and other inconclusive checks after about 1 minute, 5 minutes and then every 15 minutes
- **AND** Brief checks stale or unresolved accounts on wake or network recovery and checks idle identities after 30 minutes without authenticated activity

#### Scenario: A connected service has a transient sync failure
- **WHEN** an authenticated account has a service with a retryable import error
- **THEN** the service keeps its own retry schedule from about 30 seconds up to 30 minutes, subject to longer provider waits
- **AND** a successful identity check leaves this error visible until the service recovers

#### Scenario: Another feature is running
- **WHEN** the account imports history, transfers files or performs an action on another tab
- **THEN** that activity alone cannot start a busy retry countdown, invalidate a verified identity or mark a service disconnected
- **AND** manual and scheduled checks join the same in-flight identity check

### Requirement: Report current import activity independently
Brief SHALL distinguish service activity, saved coverage, connection state and file progress for all applicable sources. Brief SHALL use current operation evidence for status and keep prior failures available for diagnosis.

#### Scenario: Active retry
- **WHEN** a worker starts a new attempt after an interrupted import
- **THEN** the service shows running with committed progress and no previous stopped message
- **AND** a late event from an older attempt cannot override it

#### Scenario: Waiting, stopped or complete
- **WHEN** the current pass waits, ends, loses its worker or is canceled
- **THEN** Brief clears obsolete running state and reports the current reason or completion
- **AND** provider waits and partial coverage remain distinct from failure

#### Scenario: Settings becomes visible after a wait
- **WHEN** the user returns to Settings after a displayed retry deadline
- **THEN** Brief refreshes current activity and calculates the remaining wait from the current deadline
- **AND** an expired countdown cannot persist or start another request by itself

### Requirement: Isolate individual download failures
Brief SHALL continue eligible downloads after a file-specific failure and retain a safe reason for the affected item. Brief SHALL limit transient item retries to three after the initial attempt, using the existing retry delays.

#### Scenario: Unavailable item followed by a valid file
- **WHEN** a single item returns an unsupported or unavailable response on a healthy account
- **THEN** Brief retains its metadata, records its reason, stops automatic attempts for that item and processes the next eligible file
- **AND** no incomplete bytes appear as a ready file

#### Scenario: Temporary item failure
- **WHEN** an item fails transiently
- **THEN** Brief lets other work proceed before the next eligible retry and preserves the retry limit across restart
- **AND** after exhaustion a supported explicit Retry permits one new attempt for that item only

#### Scenario: Lost session or account delay
- **WHEN** a confirmed session loss, adapter-wide failure or provider delay prevents safe transfers
- **THEN** Brief suspends work in the affected scope until recovery without spending item retries or erasing item evidence
- **AND** cancellation, size limits, explicit requests and verified copies retain their existing protections

#### Scenario: Older pending work
- **WHEN** pending jobs already exceed the retry limit without a retained cause
- **THEN** Brief allows one eligible attempt to classify each affected item and applies the limit on failure

### Requirement: Identify Outlook item download outcomes
Brief SHALL distinguish valid attached message content, unsupported items, invalid responses and session failures using the verified Outlook read path. Diagnostic output SHALL exclude payloads, identifiers, addresses, filenames, credentials and attachment bytes.

#### Scenario: Valid attached message
- **WHEN** the verified response contains supported MIME content for the requested item
- **THEN** Brief publishes the verified copy without comparing MIME length with the stored item size
- **AND** normal file size validation and cloud link exclusions remain in force

#### Scenario: Missing content or rejected item request
- **WHEN** Outlook omits required content or rejects a single item request
- **THEN** Brief retains the safe stage and outcome category and does not infer sign-out from that response alone
- **AND** it leaves the message unread and publishes no invented content

### Requirement: Current import state and recovery evidence

Brief SHALL keep a safe local record of import failures after recovery. Settings SHALL refresh provider state after an overlapping change and when the user returns to the app.

#### Scenario: Recovery during an active Settings read
- **WHEN** a check succeeds after an interruption during a status read
- **THEN** Settings refreshes the result and removes the obsolete error while local diagnostics retain the failure category without message content or account identifiers

#### Scenario: Teams profile control times out
- **WHEN** an identity read times out while importing the Teams cache
- **THEN** Brief can repeat only that identity check once per pass and must still verify the same account before committing
- **AND** an interrupted run with a scheduled check shows the next check time

### Requirement: Browser readiness failures

Brief SHALL classify temporary browser startup and lost request failures separately from invalid provider responses.

#### Scenario: Observed request unavailable
- **WHEN** a provider page cannot supply the expected request during startup
- **THEN** Brief reports temporary unavailability and leaves identity and previously imported data intact

#### Scenario: Provider response fails validation
- **WHEN** a successful read returns an invalid provider structure
- **THEN** Brief retains the source or item contract error

### Requirement: Attached message recovery

Brief SHALL use an authorized provider read for an alternate supported representation of an attached message when the primary response lacks content. Brief SHALL verify the returned content before publishing a copy.

#### Scenario: Provider returns a message
- **WHEN** an eligible attached message supplies a valid alternate representation
- **THEN** Brief publishes a labeled text preview through the existing file owner if Outlook returns a complete message or calendar body without MIME
- **AND** Knowledge, the reader and attachment facts use the preview name, type and size while the source metadata stays intact
- **AND** original MIME takes priority when available

#### Scenario: Provider refuses content
- **WHEN** the provider cannot return usable bytes
- **THEN** Brief retains the item failure and allows other downloads to proceed without a retry loop

### Requirement: Bounded provider initialization

Brief SHALL allow a slow browser import to obtain its initial readiness evidence within a bounded window. It SHALL preserve stricter caller deadlines, account verification and cancellation.

#### Scenario: Late Teams profile
- **WHEN** the Teams profile control and membership response arrive within the startup window in either order
- **THEN** Brief can verify the account on the same page before reading the cache
- **AND** a second membership or an invalid account prevents use of the previous proof

#### Scenario: Startup remains unavailable
- **WHEN** the page fails to provide the required startup evidence in time
- **THEN** the import stops without publishing unverified data or repeating a provider action
- **AND** a Teams timeout identifies the initialization step without recording account or page content

#### Scenario: Other browser readers
- **WHEN** a provider import needs an initial navigation and readiness signal
- **THEN** it uses the shared bounded timing policy while preserving service-specific identity and sign-in decisions

### Requirement: Bounded refresh of read evidence

Brief SHALL refresh read evidence for eligible messages in the last 30 local calendar dates, including today, even when no new message arrives. Each source SHALL use its authorized read path. An interrupted or unavailable read SHALL preserve the last verified state and unfinished progress. A stale observation from another account, store or generation SHALL have no effect. A late result SHALL NOT reactivate expired status. The limit applies only to read-specific work. Content imports and deletion recovery SHALL retain their own scope.

#### Scenario: Quiet Messages conversation

- **WHEN** the read-only helper verifies the current read flag for a retained incoming GUID in the same store
- **THEN** Brief records that flag even when the conversation has no new activity
- **AND** a missing field, revoked permission or missing message leaves prior evidence intact

#### Scenario: WhatsApp chat evidence

- **WHEN** an account supplies a verified message boundary for a matching chat
- **THEN** Brief applies the observation only to covered incoming messages
- **AND** a positive count alone, a manual unread marker, a gap or an ambiguous identity cannot identify individual unread messages
- **AND** the check opens no chat and sends no receipt

#### Scenario: Gmail label change outside the arrival window

- **WHEN** an eligible Gmail Inbox message gains or loses UNREAD without new mail
- **THEN** a bounded reconciliation pass updates its labels from the verified account even after the arrival window has moved
- **AND** an incomplete search, missing result or failed page authorizes no deletion or assumed read

#### Scenario: A failed check resumes

- **WHEN** a check fails after a committed batch and the account becomes available again
- **THEN** Brief resumes at the first unfinished batch without discarding verified progress or reporting the unsuccessful check as complete

#### Scenario: The newest email changes outside the arrival overlap

- **WHEN** a user reads one of the newest 10 eligible Inbox emails elsewhere while the scan processes older mail
- **THEN** the next successful Gmail check verifies its labels and updates Brief for that exact message
- **AND** a change back to unread follows the same rule

#### Scenario: A busy account has older eligible mail

- **WHEN** each Gmail check finds new arrivals and more than 25 eligible Inbox messages
- **THEN** each healthy check covers the newest 10 and advances through up to 15 other messages without repeating a target
- **AND** the scan wraps inside the 30-day window and skips expired history
- **AND** a removed cursor record or an isolated retry cannot stall the remaining checks

#### Scenario: A WhatsApp acquisition page stalls

- **WHEN** the browser times out during a WhatsApp read
- **THEN** local diagnostics identify the stage and duration without account, page or message data
- **AND** Brief requests at most 1 fresh read page for that failed check within the existing session and scheduler limits
- **AND** Brief verifies the account again and preserves prior evidence if recovery fails
- **AND** another failure returns to normal backoff without a profile reset, a relink or a write retry

#### Scenario: A WhatsApp read cannot continue safely

- **WHEN** the user must pair again, permission is denied, identity changes, the runtime is invalid or the check is cancelled
- **THEN** Brief stops that check without a recovery loop or a read-state change

#### Scenario: Unverified WhatsApp identity

- **WHEN** WhatsApp reports a positive count without an exact unread message, or the two chat snapshots disagree
- **THEN** Brief records no new individual status from that result
- **AND** the previous verified evidence remains effective only inside the active window

#### Scenario: A previously confirmed unread message becomes read

- **WHEN** a quiet chat has a stable zero and both snapshots cover the exact eligible incoming message
- **THEN** Brief updates the evidence even when the preview and message body stay the same
- **AND** the linked device sees no change to its unread count from the check

#### Scenario: Quiet accounts on all 7 Inbox sources

- **WHEN** a user reads an eligible message elsewhere without new content
- **THEN** the next healthy check for that account SHALL check the newest 10 eligible items or all if fewer
- **AND** every successful pass advances through the remaining eligible items until coverage repeats
- **AND** verified changes in either direction update the list, counts and reader after commit unless a Brief choice applies
- **AND** unavailable evidence leaves prior facts intact and cannot count as a verified result

#### Scenario: iCloud Mail changes only the Seen flag

- **WHEN** the same mailbox and UID return a changed Seen flag
- **THEN** Brief commits that change without a body fetch, attachment fetch or read receipt

#### Scenario: A quiet Outlook Inbox item changes

- **WHEN** Outlook changes the read flag while the ordinary folder rotation is elsewhere
- **THEN** Brief checks recent Inbox items and the continuing scan independently of that rotation
- **AND** the exact item flag changes the status even when its content revision has not changed

#### Scenario: Slack read points move in a quiet workspace

- **WHEN** a channel and a followed thread have different verified read points and no new messages
- **THEN** Brief refreshes both points and applies each to its own eligible messages
- **AND** a missing thread result preserves its previous verified point

#### Scenario: Teams can verify a message flag

- **WHEN** Teams provides a changed flag for a received message through a permitted read
- **THEN** Brief commits the change without opening a conversation or advancing the provider read position
- **AND** a denied history check or an aggregate count alone cannot change individual status

#### Scenario: Isolated failure and resumption

- **WHEN** one account fails while another account has verified changes
- **THEN** the healthy account commits independently
- **AND** the failed account resumes without dropping earlier observations or extending checks outside the window

### Requirement: Scheduled Teams checks reconcile stored chat messages

Each healthy scheduled Teams cache check SHALL reconcile verified positions with eligible stored incoming messages in the last 30 local calendar dates. Brief SHALL cover quiet chats and unchanged revisions without reimporting content. The check SHALL preserve the existing account, membership, selection, history and read-safety controls.

#### Scenario: No new content arrives
- **WHEN** the current position covers an eligible stored message absent from the latest cache batch
- **THEN** Brief updates that message on the next successful check without changing its content or revision
- **AND** it also covers eligible messages newly committed during the pass

#### Scenario: A history page arrives after the cache check
- **WHEN** history supplies another eligible message without a read flag
- **THEN** existing observations remain intact
- **AND** the next healthy cache check includes the new record even if history is complete

#### Scenario: Access or confirmation fails
- **WHEN** access is denied, identity or selection changes, a check is interrupted or a result is stale
- **THEN** Brief rejects affected results and preserves the last verified observations within the active window
- **AND** a later healthy check can reconcile the missed messages

#### Scenario: A read check runs without history access
- **WHEN** the signed-in cache supplies verified evidence and the history gate is closed
- **THEN** Brief can reconcile that evidence without opening a conversation, clearing the cache or requesting history
- **AND** the check sends no read marker and does not change the history gate or cursor

### Requirement: A dispatched send imports its conversation at once
When a send from Brief has a dispatched part, Brief SHALL request an import of that one conversation at the highest scheduling priority, for the account that sent it. The import SHALL read only recent messages of that conversation through the source's existing read-only acquisition path. It SHALL NOT walk older history, SHALL NOT import a conversation that the account's import selection excludes, and SHALL NOT mark anything read. The import SHALL share the account's run ownership, so it waits for or joins a running import of that account rather than running beside it. A source without a per-conversation read SHALL run its ordinary incremental check instead. Repeated sends to one conversation SHALL coalesce into one pending import.

#### Scenario: WhatsApp send
- **WHEN** WhatsApp acknowledges a sent message to an imported chat
- **THEN** Brief imports recent messages of that chat at once and no other chat

#### Scenario: Account import already running
- **WHEN** a send is dispatched while that account's import is running
- **THEN** the conversation import starts after the running import, or the running import covers it, and the two never run at the same time

#### Scenario: Conversation outside the import selection
- **WHEN** the user sends to a Slack conversation that the account does not import
- **THEN** Brief publishes the sent message as today and requests no import of that conversation

#### Scenario: Three quick sends
- **WHEN** the user sends three messages to one chat within a second
- **THEN** Brief runs at most one pending import for that chat
