# Source storage Specification

## Purpose

Give imported source records durable identities and typed ownership so retrieval can be rebuilt without changing the records or their durable references.

## Requirements

### Requirement: Account-scoped durable identity
Each new-model record SHALL have an opaque durable identity unique to its source, account and native record key. Reimporting the same key SHALL retain that identity. Changing a label, body or search index MUST NOT change it. Account identity MUST NOT be inferred from a display label or credential value.

#### Scenario: Identical native keys in different accounts
- **WHEN** two accounts of one source and an account of another source import the same native key
- **THEN** they receive distinct identities and updates to one do not modify the others

#### Scenario: Edit and index rebuild
- **WHEN** an existing record is edited and its derived search state is rebuilt
- **THEN** its durable identity and surviving durable references remain unchanged

### Requirement: Typed source ownership
The new contract SHALL carry a versioned source-discriminated payload with source-specific fields, participant roles, raw body format and all six existing body states. Imported cards SHALL remain distinct from canonical Contacts. Unsupported versions, source/account mismatches and unregistered storage kinds MUST fail before committing any part of a batch.

#### Scenario: Fidelity across source kinds
- **WHEN** valid mail, message, note, calendar occurrence and contact-card payloads pass through the contract
- **THEN** source-specific fields and participant roles remain available to the corresponding repository without flattening them into a generic body
- **AND** a recipient is not relabeled as a sender and a card is not treated as a canonical Contact

#### Scenario: Unavailable body
- **WHEN** a payload reports source-empty, not-downloaded, partial, encrypted or failed instead of ok
- **THEN** the repository preserves that body state and never substitutes the preview as the raw body

#### Scenario: Invalid mixed batch
- **WHEN** any record has an unsupported contract version or mismatches the batch source/account
- **THEN** the entire batch fails without changing records, projections or checkpoints

### Requirement: Derived state is rebuildable and revision-bound
Authoritative source data SHALL remain separate from derived retrieval state. A source mutation SHALL commit with either its derived changes or durable replay work. Changed source data SHALL invalidate older derived revisions; identical replay SHALL NOT create new revisions or duplicate work. Consumers MUST NOT serve a stale derived revision as current.

#### Scenario: Projector unavailable
- **WHEN** a source write commits but its projector is unavailable
- **THEN** the source remains durable with pending replay work and projection status reports unavailable rather than current
- **AND** a later retry can rebuild the latest revision without refetching the source

#### Scenario: Indexing and stale completion
- **WHEN** revision two is pending while projection work for revision one completes
- **THEN** revision one's completion cannot mark revision two current
- **AND** pending revision two is reported as indexing until current projection work completes

#### Scenario: Search-only rebuild
- **WHEN** derived state is cleared for rebuilding
- **THEN** source identities, source data, ingestion checkpoints and durable user references are preserved

### Requirement: Rebuild and recipe fencing
Projection work SHALL be tied to a durable index generation and active recipe, independently of the source revision and connection generation. Rebuilds and recipe changes SHALL invalidate prior-generation work before it can publish output, acknowledge replacement work or report readiness. Projection publication and acknowledgment SHALL be atomic. Restart SHALL resume the current rebuild without losing committed source data or ingestion progress.

#### Scenario: Work finishes after an index clear
- **WHEN** a job started before a clear completes while source revision and connection generation remain unchanged
- **THEN** its obsolete index generation prevents publication and acknowledgment of replacement work
- **AND** it cannot mark the replacement index ready

#### Scenario: Recipe change without a source edit
- **WHEN** the active projection recipe changes while an earlier recipe is running
- **THEN** the prior recipe's completion is rejected and the unchanged source is scheduled under the new recipe and generation

#### Scenario: Restart and repeated clears
- **WHEN** the process restarts during rebuild, or a second explicit clear occurs before the first finishes
- **THEN** restart resumes persisted rebuild progress, while the explicit second clear supersedes the prior generation
- **AND** source identities, source data, connection generations and ingestion checkpoints remain intact

#### Scenario: Ingestion during rebuild
- **WHEN** records are inserted, changed or deleted while replacement projections are being enumerated
- **THEN** each committed mutation schedules work for the current index generation and recipe
- **AND** rebuild completion cannot omit those mutations or acknowledge them through an older job

### Requirement: Restart-safe projection replay
Projection execution SHALL have one replay owner per target and keep unfinished work durable until output and acknowledgment commit together. A process crash or cancelled attempt MUST NOT strand a claimed job or falsely report completion. Duplicate runner starts and duplicate completions SHALL NOT duplicate published effects. Failures SHALL use bounded retries, preserve visible error state when exhausted, and allow unrelated eligible work to progress.

#### Scenario: Crash before or after commit
- **WHEN** a projector process exits before committing output or after output and acknowledgment commit
- **THEN** unfinished work is available after restart without lease expiry, while completed work does not run again

#### Scenario: Duplicate execution and cancellation
- **WHEN** replay is started twice for one target, a duplicate result arrives, or an attempt is cancelled
- **THEN** the starts share one owner, a duplicate completion cannot publish again, and cancellation cannot acknowledge unfinished work

#### Scenario: Failing record beside healthy records
- **WHEN** a record repeatedly fails while other records are eligible
- **THEN** other records continue, the failing record follows a capped retry schedule, and exhausted work remains visibly failed until explicit retry or superseding work

#### Scenario: Unavailable target and restart
- **WHEN** an entire projection target is unavailable and the process later restarts
- **THEN** it does not retry every record against that unavailable target, persisted retry timing prevents a hot loop, and a later eligible or explicit retry can resume unfinished work

### Requirement: Local sanitized read boundary
Common Content reads and projector inputs SHALL use centrally sanitized text, preserve source privacy context and body state, and expose raw text only to source-storage/normalization code. Storage and projection contracts MUST NOT initiate cloud inference or write to original applications.

Sanitized body text SHALL additionally have tracking link targets trimmed, by two ordered rules applied after Markdown conversion and before any consumer sees the text:

1. **Unwrapping.** A URL that carries its real destination inside itself SHALL be replaced by that destination. This covers a destination held in a query parameter whose value is an absolute URL, and a destination encoded in the path of a known interstitial. Unwrapping SHALL stop after a bounded number of hops and SHALL be pure text processing: no network request is made, and no destination is opened, resolved or validated against a remote service.
2. **Collapsing.** After unwrapping, a URL longer than a fixed length limit SHALL be replaced by its link text followed by its host. A URL at or under the limit SHALL be left exactly as written.

A link's own text SHALL always survive both rules, so no readable word is lost. A collapsed link SHALL still name its host, so a reader and a model can tell where it pointed. Trimming SHALL apply to body text only: titles, previews, participants, identifiers and typed metadata are unchanged.

Trimming SHALL NOT alter any stored source record, provider data or private file copy. Surfaces that show a record's own content SHALL continue to present its links as the source wrote them, with working deep links.

#### Scenario: Every privacy context
- **WHEN** personal, work and ambiguous payloads are stored and hydrated
- **THEN** each retains its context and uses the same local storage path without changing existing LLM routing
- **AND** unsafe raw markup is absent from common read and projection outputs
- **AND** each is trimmed by the same rules, with no context exempted and none trimmed more than another

#### Scenario: Empty or stripped body reported as ok
- **WHEN** a source reports ok but normalization produces no readable body
- **THEN** empty raw input is represented as source-empty and nonempty raw input is represented as partial
- **AND** explicit non-ok states are preserved and a preview is never substituted for the raw body

#### Scenario: Useful previews without a sanitizer bypass
- **WHEN** new-model input has a useful source preview, no useful preview, or a purported pre-cleaned body
- **THEN** it preserves a useful preview or derives one from sanitized text, retaining the empty-body fallback when neither is available
- **AND** connector-supplied clean text cannot bypass raw-input sanitization

#### Scenario: A wrapped link keeps its destination
- **WHEN** a message links to a destination through a corporate mail-security interstitial that carries the real address inside the wrapper, together with the recipient's own address and tenant identifiers
- **THEN** the sanitized text holds the real destination, and the wrapper's host, recipient address and tenant identifiers are gone

#### Scenario: A short link is left alone
- **WHEN** a message contains an ordinary link a person could retype, such as a meeting join link or a document address
- **THEN** the sanitized text holds that link unchanged, with its address intact

#### Scenario: A long tracking link keeps its words
- **WHEN** a marketing message links a listing's name through a per-recipient click-tracking address far past the length limit
- **THEN** the sanitized text holds the listing's name and the host it pointed to, and the tracking address is gone

#### Scenario: Nothing is fetched
- **WHEN** records containing wrapped, shortened and over-long links are read with no network available
- **THEN** every read succeeds and produces the same text it would with a network, because trimming never contacts a destination

#### Scenario: The record itself is unchanged
- **WHEN** a record whose text was trimmed for retrieval is opened in its own detail view
- **THEN** it shows the links exactly as the source wrote them, its deep link still opens the original, and its stored record and file copies are byte-identical to before the change

### Requirement: Safe model initialization
Adding the new foundation SHALL NOT translate legacy rows, reset a real profile, erase cursors or activate sources. Fresh new-model initialization SHALL start with explicit empty ingestion progress and disabled connections. An incompatible new-model format SHALL fail before source acquisition or mutation.

#### Scenario: Existing profile opens after foundation installation
- **WHEN** a profile using the current app receives the additive foundation schema
- **THEN** its current data and connector progress remain intact and no real-profile cutover occurs

#### Scenario: New model initialization and incompatible format
- **WHEN** a new-model profile is initialized, or one with an unsupported model format is opened
- **THEN** initialization creates empty progress and disabled connections, while the unsupported format is rejected without automatic deletion

### Requirement: Versioned reuse of normalized source data
New-model ingestion SHALL reuse normalized values for identical authoritative input only when the stored normalization version is current and the source record is live. Delivery metadata SHALL NOT invalidate this reuse. The decision SHALL be revalidated in the write transaction; changed observations MUST be reprepared outside the transaction. Reuse MUST NOT skip checkpoint, receipt or snapshot-authority bookkeeping.

#### Scenario: Reimport unchanged input
- **WHEN** identical authoritative input arrives with a new delivery identity and the normalization version matches
- **THEN** normalization is not repeated and no material revision or duplicate projection work is created
- **AND** receipt, checkpoint and snapshot-seen processing still occurs

#### Scenario: Changed input or normalization policy
- **WHEN** authoritative input or the normalization version changes, or the prior record is deleted
- **THEN** ingestion recomputes normalized values outside the transaction and persists current cache metadata atomically
- **AND** the persisted payload determines whether a material revision and projection work are needed

#### Scenario: Cached observation becomes stale
- **WHEN** a record used for normalization reuse changes before the write transaction
- **THEN** ingestion discards that prepared decision and reprepares against current state without publishing stale values or normalizing inside the transaction

### Requirement: Obsolete projection work retirement
Permanently obsolete projection work SHALL be excluded from runnable selection and retired in bounded transactions that revalidate obsolescence and remove only the exact obsolete work identity. Retirement MUST NOT publish output, acknowledge replacement work, or treat cancellation or temporary lifecycle ineligibility as permanent obsolescence. Maintenance SHALL NOT prevent current eligible work from progressing.

#### Scenario: Obsolete job precedes current work
- **WHEN** an obsolete revision or generation job precedes its replacement and the execution budget allows one job
- **THEN** the current eligible job can progress and obsolete work is retired without removing its replacement
- **AND** this remains true after orderly database reopen

#### Scenario: Retirement rollback and duplicate late completion
- **WHEN** retirement fails before commit or an already retired job completes again
- **THEN** rollback leaves cleanup safely retryable and duplicate completion publishes nothing
- **AND** current work remains intact

#### Scenario: Temporarily ineligible work
- **WHEN** a current job is cancelled, delayed for retry or temporarily lifecycle-ineligible without a superseding durable identity
- **THEN** retirement does not remove it solely for that reason

### Requirement: Gmail account and message identity

Gmail source storage SHALL identify a mailbox by its authenticated provider-reported primary email address, normalized for case, and each message by its provider message ID within that mailbox. UI labels, tokens, RFC Message-ID headers and thread IDs MUST NOT determine record identity. Reconnect to the same mailbox SHALL retain source identities; a different provider-reported address SHALL select a separate account and MUST NOT reuse progress or merge records automatically. Automatic continuity across a primary-address rename is outside this contract.

Identity continuity SHALL NOT authorize reimport of an individually suppressed native identity. Delete from Brief suppression SHALL survive ordinary reconnect and Reimport under source-record-lifecycle.

#### Scenario: Reconnect and account switch

- **WHEN** credentials rotate or the account display label changes while the authenticated mailbox address remains the same
- **THEN** existing message identities and committed progress remain associated with that mailbox
- **AND** reconnecting with a different mailbox address cannot overwrite its rows or resume its checkpoint

#### Scenario: Shared identifiers and reappearance

- **WHEN** two mailboxes return the same message ID, or two messages share an RFC Message-ID or thread ID
- **THEN** only matching mailbox and provider message IDs refer to the same source record
- **AND** deletion followed by reappearance of that key retains the opaque identity

### Requirement: Gmail mail fidelity
Gmail storage SHALL preserve provider message and thread IDs, available original headers including duplicates, labels, sender/To/Cc/Bcc roles and names, received/internal timestamp, parsed sent timestamp, selected raw body and declared format, preview, body status and provider revision. Missing dates and thread IDs SHALL remain explicitly absent instead of being fabricated. Missing Bcc in a received message SHALL NOT be inferred. Header data and participant rows SHALL preserve their distinct meanings even when one address occupies multiple roles.

#### Scenario: Structured mail and edits
- **WHEN** a message containing duplicate headers, labeled state, quoted names and an address appearing in both To and Cc is imported and later relabeled
- **THEN** all returned header values and role distinctions survive storage
- **AND** a material label change revises the same source record and schedules its current projection

#### Scenario: Full bodies and unavailable bodies
- **WHEN** mail contains HTML and plain alternatives, an attachment-only body reference, an empty body, malformed body data or a missing required resource shape
- **THEN** the selected body retains its declared format and truthful body status, and the preview is never substituted for the body
- **AND** a malformed acquisition response fails delivery instead of inventing a successful empty message

### Requirement: Gmail repository and sanitized reads

Gmail records SHALL be authoritative source-owned data separate from legacy Content and search state. Source changes, role/header/label children, revisions and committed progress SHALL publish atomically with required durable projection work. Common reads SHALL return centrally sanitized text and source metadata with privacy context; raw bodies and raw headers MUST NOT bypass this boundary. Index-only rebuilds SHALL preserve source rows and identities.

#### Scenario: Atomic update and replay

- **WHEN** a child-table or projection-work write fails during a message update
- **THEN** the previous message, children, revision and checkpoint remain unchanged
- **AND** retrying the delivery commits once without duplicated participants or labels

#### Scenario: Privacy contexts and pending projections

- **WHEN** personal, work and ambiguous Gmail messages are stored and read
- **THEN** each retains its classified context and all common text is sanitized
- **AND** ingestion performs no LLM call or cloud corpus upload, and later routing retains existing selected-backend and backend-specific missing-key rules without an ambiguous-only downgrade
- **AND** pending or failed retrieval work remains indexing or unavailable rather than being reported current

#### Scenario: Rebuild and source-scoped removal

- **WHEN** search is rebuilt or one Gmail account's imported records are removed
- **THEN** rebuild preserves Gmail source data, while removal affects only the selected account's source data and applicable derived state
- **AND** other accounts, canonical Contacts supported by other sources, and generated Ask answers (with source evidence governed by source-record-lifecycle) survive

### Requirement: Gmail attachment metadata and local files
Gmail storage SHALL preserve each returned MIME attachment's message association, part identity, provider attachment ID when present, original filename, MIME type, disposition/content ID where available and declared byte size. Distinct attachments with identical names MUST remain distinct. Downloaded files SHALL be held under Brief-owned account-scoped storage with validated paths, byte count, digest and an explicit availability state. No application-level per-file size cutoff SHALL exclude an otherwise downloadable attachment. Extraction, OCR, automatic execution and attachment-content indexing are outside this change.

#### Scenario: Large attachment and duplicate names
- **WHEN** a message includes two same-named files or a file larger than the usual inline-response threshold
- **THEN** each has its own stable association and is eligible for local download without a product size rejection
- **AND** the original filename is displayed as metadata rather than used as an unchecked filesystem path

#### Scenario: Available file and missing file
- **WHEN** a download is complete and verified, or its local file later disappears
- **THEN** the inspector reports downloaded only for the verified file and reports missing/retryable for an absent file
- **AND** metadata and the message remain inspectable independently of file availability

#### Scenario: Attachment-backed message body
- **WHEN** Gmail supplies the selected text or HTML message body through an attachment reference
- **THEN** the body is fetched and decoded into the normal sanitized message-body path when successful
- **AND** until then its body status remains truthful, without treating a PDF or another attached document as the message body

### Requirement: Apple Mail store and account identity
Apple Mail records SHALL have distinct identities for each verified local store generation, account and native message key. RFC Message-ID, subject, account labels, conversation ID and mailbox display names MUST NOT determine record identity. A changed or unverified store binding SHALL require explicit reimport without overwriting retained records. Repeated imports and index rebuilds SHALL preserve the identity of an unchanged native key. Continuity across native-key replacement or Mail store rebuilds is not guaranteed.

#### Scenario: Duplicate headers and mailbox changes
- **WHEN** separate native messages share an RFC header, including across accounts, or an existing native message changes mailbox
- **THEN** separate keys remain separate and a mailbox change retaining the same native key preserves its identity
- **AND** Gmail records cannot be merged into Apple Mail records by a shared header

#### Scenario: Store replacement or unknown account
- **WHEN** the store binding changes, contradictory native provenance is observed or an account cannot be verified
- **THEN** acquisition stops visibly without assigning data to a generic account or overwriting existing records

### Requirement: Apple Mail typed fidelity and atomic storage
Apple Mail storage SHALL retain native message/store/mailbox provenance, available original headers including duplicates, sender/To/Cc/Bcc roles and names, available flags, nullable sent/received dates and conversation identity, selected raw body with declared format, all six body states, preview and privacy context. Unsupported recipient roles MUST NOT be silently relabeled. Source changes and children SHALL commit atomically with revisions, checkpoints and required projection work. Common reads SHALL use central sanitization and MUST NOT expose raw markup or source file bytes.

#### Scenario: Fidelity and replay
- **WHEN** a message with duplicate headers, an address in multiple recipient roles and mailbox/flag edits is imported repeatedly
- **THEN** role/header distinctions survive, unchanged replay does not revise the record and material edits revise the same native record
- **AND** a failed child or checkpoint write leaves the previous complete state intact

#### Scenario: Missing body and dates
- **WHEN** mail is source-empty, not-downloaded, partial, encrypted or failed, or lacks a date
- **THEN** its truthful body state and absent date survive without substituting a preview for the body or inventing an epoch date

#### Scenario: All privacy contexts and pending retrieval
- **WHEN** personal, work and ambiguous Apple Mail records are read while retrieval is indexing or unavailable
- **THEN** sanitized Content remains available with its original context and ingestion makes no inference call
- **AND** pending retrieval is not reported current and existing D42 routing is unchanged

### Requirement: Apple Mail attachment fidelity and private copies

Apple Mail SHALL preserve each discoverable attachment's message association, part identity, filename, MIME type, disposition/content ID, known size and availability. Locally acquired files SHALL be stored as private Brief-owned copies with measured byte count and digest, separate from original Mail files. Distinct same-named parts MUST remain distinct. No application-level per-file size cutoff SHALL be imposed. Unsupported local associations and unknown attachment coverage SHALL be explicit rather than guessed or reported complete.

#### Scenario: Embedded and separate local attachments

- **WHEN** a message has embedded MIME parts or verifiably associated separate local files, including duplicate filenames and large files
- **THEN** each available part is copied to its own verified destination without modifying source files or using sender-controlled paths
- **AND** malformed or incomplete bytes do not become ready files

#### Scenario: Remote-only and unknown coverage

- **WHEN** Mail has not downloaded a known attachment or the message metadata is incomplete
- **THEN** Brief reports not-downloaded or unknown coverage with an actionable explanation and never fabricates complete attachment coverage

#### Scenario: Replaced part and source-scoped removal

- **WHEN** a part changes or one account's data is deleted
- **THEN** old jobs/copies are invalidated and cleanup is durable without affecting other accounts, other sources or generated Ask answers (with source evidence governed by source-record-lifecycle)

### Requirement: iMessage account and message identity

iMessage source storage SHALL identify an account by the Messages store Brief reads for this macOS user, and each message by its Apple message GUID within that account. Each chat SHALL be identified by its chat GUID within the same account. Apple IDs, receiving handles, display names, row numbers, chat membership, text and timestamps MUST NOT determine record identity. A dev-only store override or the test fixture store SHALL be a separate account from the default store. Reimporting the same store SHALL retain existing identities. Deleting a record and later reimporting its GUID SHALL restore the same opaque identity.

Identity continuity SHALL NOT authorize reimport of an individually suppressed native identity. Delete from Brief suppression SHALL survive ordinary reconnect and Reimport under source-record-lifecycle.

#### Scenario: Reimport of the same store

- **WHEN** the default Messages store is imported, disconnected with its data kept, and imported again
- **THEN** every previously stored GUID keeps its opaque identity and no duplicate record is created
- **AND** a message whose text changed keeps its identity and gains a new revision

#### Scenario: Separate stores and shared GUIDs

- **WHEN** the fixture store and the default store both report a message with the same GUID
- **THEN** each account holds its own record, and updating one leaves the other unchanged

### Requirement: iMessage message and chat fidelity
iMessage storage SHALL preserve, for each message: the GUID, the helper's row number, its creation time, direction, service, receiving handle when reported, and text as a plain-text body with a truthful body state. For its chat, storage SHALL preserve the GUID, row number, identifier, display name, group flag and service. The sender and every chat member SHALL be stored as the handle the source reported plus a normalized identifier. Each message SHALL store its participants in two roles, sender and recipient, the way mail stores From and To. The user of this Mac SHALL appear exactly once, marked as the user: as the sender of an outgoing message and a recipient of an incoming one, with the receiving handle when the helper reported one. An outgoing message SHALL never name another party as its sender. The recipients SHALL be the chat's members as the helper reported them when the message was imported: every member for an outgoing message, and the user plus every member but the sender for an incoming one. Messages keeps no per-message recipient list, so recipients SHALL NOT be presented as a historical record of who received the message. Normalized identifiers SHALL come from the application's single phone formatter with this Mac's region. Emails SHALL be lowercased. An unparseable handle SHALL be kept as a handle, and a trailing helper suffix such as `(smsfp)` SHALL NOT prevent phone normalization. Reactions SHALL keep their type, emoji, sender, direction and time. Edit and unsend markers SHALL be stored when the pinned helper reports them. A value the helper does not report SHALL remain absent rather than invented. Sender and member SHALL remain distinct roles. A message without a valid creation time SHALL fail its delivery rather than receive an invented timestamp.

#### Scenario: Group chat with mixed handles
- **WHEN** a group chat's members include an E.164 phone, a local-format phone, an email handle and an SMS handle with a helper suffix
- **THEN** each member keeps its raw handle and a normalized phone, email or handle identifier
- **AND** the message's sender is stored once in the sender role, and is not also listed as a recipient

#### Scenario: Incoming and outgoing messages
- **WHEN** an incoming and an outgoing message from the same chat are imported
- **THEN** direction and the incoming sender are preserved as reported, and an outgoing message names the user as its sender, never a counterpart
- **AND** the outgoing message's recipients are the chat's members, and the incoming message's recipients are the user and the other members

#### Scenario: Recipients change after import
- **WHEN** a group's membership changes and a message is read again
- **THEN** a re-read within the catch-up window records the recipients the helper now reports as a new revision, and messages that are not re-read keep the recipients stored when they were imported
- **AND** when the helper reports no receiving handle, the user is still stored as a party, without a handle

#### Scenario: Attachment-only and unusual text
- **WHEN** a message has no text but carries attachments, or its text contains Unicode line and paragraph separators
- **THEN** the empty message is stored as source-empty and attachment names are never appended to its body
- **AND** the separators are preserved in the stored body without splitting or truncating the message

#### Scenario: Reactions, edits and unsends change
- **WHEN** a reaction is added or removed, or the helper reports a message as edited or unsent
- **THEN** the same record gains a new revision reflecting the reported state, and its projection work is scheduled
- **AND** a delivery identical to the stored message creates no revision or duplicate work

### Requirement: iMessage repository and sanitized reads

iMessage records SHALL be authoritative source-owned data separate from legacy Content and search state. A message, its chat and member rows, reactions, attachments, revision and committed progress SHALL publish atomically, together with required durable projection work. Chat and member rows SHALL be removed once no live message of that account references them. Common reads SHALL return centrally sanitized text with personal context. Raw text MUST NOT bypass that boundary. The iMessage source path MUST NOT create or modify canonical Contacts and MUST NOT read the Address Book. Index-only rebuilds SHALL preserve source rows and identities.

#### Scenario: Atomic update and replay

- **WHEN** a member, reaction, attachment or projection-work write fails during a message update
- **THEN** the previous message, its children, revision and checkpoint remain unchanged
- **AND** retrying the delivery commits once without duplicated members, reactions or attachments

#### Scenario: Personal context and local storage

- **WHEN** iMessage records are stored and read
- **THEN** each carries personal context, all common text is sanitized, and no LLM call or upload occurs during ingestion
- **AND** later routing keeps the existing selected-backend and backend-specific missing-key rules
- **AND** pending or failed retrieval work is reported as indexing or unavailable, never current

#### Scenario: Rebuild, scoped removal and Contacts

- **WHEN** search is rebuilt, or one iMessage account's imported records are deleted by the user
- **THEN** rebuild preserves iMessage source data, and deletion affects only that account's source data and applicable derived state
- **AND** other sources, canonical Contacts and generated Ask answers (with source evidence governed by source-record-lifecycle) survive, and no Contacts stub is created or renamed by iMessage import

### Requirement: iMessage attachment metadata and local copies
iMessage storage SHALL preserve each reported attachment's message association and stable attachment identity. It SHALL also keep the original filename, the type identifier and MIME type when reported, the declared byte count, and whether the original was present on this Mac. Distinct attachments with identical names MUST remain distinct. Copies SHALL be held under Brief-owned, account-scoped storage with validated paths, byte count, digest and an explicit availability state. No application-level size cutoff SHALL exclude an attachment whose original is present. Originals SHALL only be read and MUST NOT be moved, modified or deleted. Extraction, OCR, automatic opening and attachment-content indexing are outside this change.

#### Scenario: Large file and duplicate names
- **WHEN** a message carries two attachments with the same name, or a video many times larger than a typical photo
- **THEN** each keeps its own identity and is eligible for a local copy without a size rejection
- **AND** the original filename is shown as metadata and only a validated, sanitized basename can name a private copy directly within the owned account folder, with the shared collision and format rules applied

#### Scenario: Original not on this Mac
- **WHEN** Messages has deleted an attachment or kept it only in iCloud, so its original is absent
- **THEN** its metadata and the message remain stored and inspectable, and the copy state reports the original as unavailable rather than failed silently or copied

#### Scenario: Available copy and missing copy
- **WHEN** a copy is complete and verified, or its local file later disappears
- **THEN** the inspector reports copied only for the verified file and reports missing and retryable for the absent one

### Requirement: Apple Notes native identity and body fidelity
Apple Notes SHALL preserve store binding/epoch, native account and note identity, folder identity/name, available creation/modification dates, pin state, decoded body and body status. A changed store binding SHALL require explicit reimport. Missing dates MUST remain absent. Preview text MUST NOT replace the source body. Unsupported rich content, encrypted and not-downloaded bodies SHALL retain truthful availability states.

#### Scenario: Edits and folder moves
- **WHEN** an existing note changes title/body or moves folders within its account
- **THEN** its durable identity remains stable and metadata/revision changes are preserved

#### Scenario: Unavailable and partial bodies
- **WHEN** a note is encrypted, not downloaded, table-only, empty or fails decoding
- **THEN** its specific body status survives, useful preview stays a preview, and the importer never presents that preview as a complete decoded body

#### Scenario: Store replacement or ambiguous account
- **WHEN** the underlying store is replaced or the reader cannot determine a note's native account reliably
- **THEN** acquisition stops with an explicit reimport-required or unavailable state without merging unrelated records

### Requirement: Transactional Apple Notes storage and local reads

Apple Notes SHALL use atomic source/metadata/revision/checkpoint publication with required durable projection work and centrally sanitized reads. Index rebuilds SHALL preserve source identities and data. The additive migration MUST preserve all existing source records and references without automatic Apple Notes activation.

#### Scenario: Failure and replay

- **WHEN** a source or projection-work write fails or a committed note batch is replayed
- **THEN** failure rolls back the whole batch and replay has no duplicate record, revision or checkpoint effect

#### Scenario: Privacy and retrieval availability

- **WHEN** personal, work or ambiguous notes are inspected while retrieval is indexing or unavailable
- **THEN** local sanitized Content remains readable with its stored context and no LLM call, remote resource load or context reclassification
- **AND** selected-backend routing remains unchanged and source-owned version evidence follows source-record-lifecycle

#### Scenario: Populated upgrade

- **WHEN** an installation with Gmail, Apple Mail and legacy Apple Notes data receives the Apple Notes migration
- **THEN** existing IDs, child rows, lifecycle state and checkpoints survive with valid references and the typed Apple Notes connection remains disabled

### Requirement: Source kinds are registered without rewriting source data
Brief SHALL admit a new source kind without deleting, re-keying or re-identifying any existing source account, record, connection, checkpoint, receipt, snapshot, projection job or source-specific row, and without changing any account's enabled state or generation. A source kind that is not registered MUST still be rejected before any part of a write commits. Registering a later source kind SHALL NOT require rebuilding the source account table again. The schema upgrade SHALL be all-or-nothing.

A source kind SHALL be admitted by registering it, once each, in the per-kind tables the project keeps for a kind's facts and behavior: its payload validator, its retrieval repository, its inspection or cards reader, its source module with Disconnect stages, its sync lane and cadence, its brand, its Search tab, its display descriptor, and, for a chat source, its chat adapter. A kind missing from any such table SHALL fail the project's typecheck naming the table, before any test runs. A kind SHALL NOT need to be added to a hand-kept list elsewhere: lists that enumerate kinds SHALL be derived from the one registry of kinds.

#### Scenario: Upgrade with existing sources
- **WHEN** a profile holding Gmail, Apple Mail and iMessage source accounts, records, checkpoints, attachment jobs and a pending cleanup upgrades to a schema that registers a new kind
- **THEN** every row, opaque identity and reference remains, referential integrity checks report no violations, and every account keeps its enabled state and generation

#### Scenario: Unregistered source kind
- **WHEN** an account or record write names a source kind that is not registered
- **THEN** the write fails before committing anything

#### Scenario: Interrupted upgrade
- **WHEN** Brief exits partway through applying the upgrade
- **THEN** the database is left entirely at its previous schema with no source rows lost, and the next launch applies the upgrade again

#### Scenario: A thirteenth kind on a scratch branch
- **WHEN** a kind is added to the registry of kinds but to none of the per-kind tables
- **THEN** the typecheck fails at every per-kind table that needs it, and at no other site

#### Scenario: A kind with no chat
- **WHEN** a new kind is a mail or notes source
- **THEN** it registers no chat adapter, and the Chat views neither list it nor fail

### Requirement: Google Calendar account and occurrence identity

Google Calendar storage SHALL identify an account by the Google account address that the shared Google sign-in verified, trimmed and lowercased, which is the same key Gmail uses for that Google account. Each occurrence SHALL be identified within its account by its calendar identifier plus the event identifier Google reports for that occurrence. Google reports expanded occurrences of a recurring event under their own identifiers. Titles, times, attendee lists, iCalendar UIDs and display names MUST NOT determine identity. The same event on two calendars SHALL be two records, because Google scopes event identifiers to a calendar and each calendar copy carries its own response and visibility. Reimporting the same account SHALL retain existing identities, and deleting a record and later reimporting it SHALL restore the same opaque identity.

Identity continuity SHALL NOT authorize reimport of an individually suppressed native identity. Delete from Brief suppression SHALL survive ordinary reconnect and Reimport under source-record-lifecycle.

#### Scenario: Rescheduled or edited occurrence

- **WHEN** an imported occurrence's time, title, description or attendees change at Google
- **THEN** it keeps its identity and gains a new revision
- **AND** an identical delivery creates no revision or duplicate work

#### Scenario: Same meeting on two calendars

- **WHEN** one invitation appears on the user's primary calendar and on a shared team calendar in the same account
- **THEN** each calendar holds its own record, and updating one leaves the other unchanged

#### Scenario: Another Google account

- **WHEN** a later sign-in verifies a different Google account after the previous one was disconnected with its data kept
- **THEN** the previous account's occurrences stay under their own account with their identities, and the new account's occurrences receive new identities

### Requirement: Google Calendar occurrence fidelity
For each occurrence, Google Calendar storage SHALL preserve the following as Google reported them:

- **Identity and state:** the calendar, event identifier, iCalendar UID, status (confirmed, tentative or cancelled), event type, creation and last-update times, and the provider revision.
- **Times:** a timed event's start and end instants, each with its IANA time zone when reported. An all-day event's start date and exclusive end date as Google reported them (`start.date` and `end.date`), and its ordering key, which is the start date as an all-day date key (defined below) and never depends on the calendar's or the Mac's time zone. The calendar's time zone.
- **Recurrence:** for an occurrence of a recurring event, the series identifier and the occurrence's original start.
- **Text:** the summary as the title, and the description as the raw body with its detected format and a truthful body state.
- **Details:** location, the conference entry point and its provider name, transparency, visibility, whether Google omitted the attendee list, Google's link to the event, and attachment links as metadata only.

Each recurring series SHALL keep its recurrence lines (RRULE, EXRULE, RDATE and EXDATE), stored once per series. A series whose rules Google does not return SHALL be marked unavailable rather than invented.

Participants SHALL be stored in the roles organizer, creator and attendee. Each keeps its email as reported, a lowercased identifier, its display name, whether it is the user, whether it is a resource such as a room, the optional flag, its response status, comment and additional-guest count. A value Google omits SHALL remain absent. An occurrence without a valid start SHALL fail its delivery rather than receive an invented time. Context SHALL come from the shared email-domain classifier, applied to the organizer and attendees other than the user and resources, and SHALL be ambiguous when there are none.

#### Scenario: Timed event across time zones
- **WHEN** an event starts at 09:00 America/New_York and ends at 15:00 Europe/London
- **THEN** both instants and both zones are stored, and the occurrence is ordered by its start instant

#### Scenario: All-day and multi-day events
- **WHEN** an all-day event spans three days
- **THEN** its start date and exclusive end date are stored as dates that do not shift with the Mac's time zone
- **AND** its ordering key is the all-day date key of its start date, the same value whatever the calendar's time zone

#### Scenario: Recurring series with exceptions
- **WHEN** a weekly series has one occurrence moved to another day and one occurrence cancelled
- **THEN** each occurrence keeps the series identifier and its original start, the moved occurrence stores its new times, and the series' recurrence lines are stored once

#### Scenario: Roles, rooms and responses
- **WHEN** an event's organizer is a group calendar, one attendee is a room, one optional attendee declined with a comment, and the user accepted
- **THEN** each party keeps its role, flags, response and comment, the room is not counted as a counterpart for context, and the user is marked as the user

#### Scenario: Description formats
- **WHEN** a description is HTML containing a script and a remote tracking image, is plain text, or is absent
- **THEN** the raw description is stored with its detected format, an absent description is stored as source-empty, and every common read of it is sanitized

#### Scenario: Omitted attendee list
- **WHEN** Google reports that it omitted an event's attendees
- **THEN** the stored record says the attendee list is incomplete instead of presenting the parties it has as the full list

### Requirement: Google Calendar repository and sanitized reads

Google Calendar records SHALL be authoritative source-owned data, separate from legacy Content and search state. An occurrence SHALL publish atomically with its participants, attachment links, series rules, calendar metadata, revision, committed progress and required durable projection work. A series row SHALL be removed once no live occurrence of that account references it. Calendar rows SHALL remain for coverage until that account's data is deleted. Common reads SHALL return centrally sanitized text with the stored context, and raw descriptions MUST NOT bypass that boundary. The Google Calendar source path MUST NOT create or modify canonical Contacts. Index-only rebuilds SHALL preserve source rows and identities.

#### Scenario: Atomic update and replay

- **WHEN** a participant, series, calendar, attachment-link or projection-work write fails during an occurrence update
- **THEN** the previous occurrence, its children, revision and checkpoint remain unchanged
- **AND** retrying the delivery commits once, without duplicated participants or attachment links

#### Scenario: Personal, work and ambiguous occurrences

- **WHEN** occurrences whose counterparts are all consumer addresses, all work-domain addresses, a mix of the two, or nobody but the user are stored
- **THEN** they carry personal, work, ambiguous and ambiguous context respectively, and no LLM call or upload occurs during ingestion
- **AND** later routing of each context follows the unchanged policy, and pending or failed retrieval work is reported as indexing or unavailable, never current

#### Scenario: Rebuild, scoped removal and Contacts

- **WHEN** search is rebuilt, or the user deletes one Google Calendar account's imported data
- **THEN** rebuild preserves Google Calendar source data, and deletion affects only that account's occurrences, series, calendars and applicable derived state
- **AND** Gmail records of the same Google account, other sources, canonical Contacts and generated Ask answers (with source evidence governed by source-record-lifecycle) survive, and no Contact is created or renamed by the import

### Requirement: Apple Contacts source cards are independent
Apple Contacts SHALL store cards under an Apple source account using the exact native card identifier. Fixture and real accounts MUST be distinct. The source SHALL preserve available structured fields, nullable native dates, ordered nullable labels, raw identifiers and normalized lookup values. It MUST NOT merge cards because they share an identifier, accept a connector-supplied canonical Contact ID, or write canonical Contacts, legacy Content or QMD contact documents.

#### Scenario: Shared values and replacement key
- **WHEN** two native cards share a phone, or one card is recreated with a new native key
- **THEN** each native key has its own source record, shared values remain on both cards, and a new key never takes over the old source identity.

#### Scenario: Edit, replay and reappearance
- **WHEN** an existing card changes its labels or fields, is replayed unchanged, disappears in a verified snapshot and later returns
- **THEN** the source preserves ordered labeled values, unchanged replay creates no revision, and reappearance of the same native key reuses its registry identity.

#### Scenario: Populated migration
- **WHEN** migration 018 installs on a populated database
- **THEN** legacy canonical Contacts, other source records, chats and preferences remain intact, no source account is enabled, and no real profile reset occurs.

### Requirement: Apple source reads and privacy
Committed Apple cards SHALL be read from Apple source tables. Pending-deletion accounts MUST be hidden. Display SHALL escape structured fields; common text SHALL be sanitized. Acquisition and storage MUST remain local and MUST NOT start background Brief generation or alter D42 routing.

#### Scenario: Source-only card read
- **WHEN** an Apple card is imported while canonical Contacts and retrieval remain on older paths
- **THEN** it is inspectable as a source card with truthful import state without changing canonical Contacts or claiming new Search/Ask/Today coverage.

### Requirement: Google Contacts account and card identity
Google cards SHALL have an opaque source identity keyed by the verified Google account and exact provider resource name. Account addresses SHALL be trimmed and lowercased without collapsing dots or plus tags. Cards sharing emails or phones, including cards already present in Apple Contacts, MUST remain independent. A new native key MUST NOT take over an older key's identity. Canonical Contacts, legacy Content and QMD documents MUST NOT be written by this source.

#### Scenario: Shared values across cards and sources
- **WHEN** two Google cards and an Apple card share an email or phone
- **THEN** each native source key has a distinct record and none is merged into canonical Contacts.

#### Scenario: Replay, replacement and account switch
- **WHEN** the same resource name reappears for the same account, a replacement resource name appears, or another account returns that name
- **THEN** only the same account and resource name reuse the registry identity; unchanged replay causes no new revision and other keys/accounts remain independent.

### Requirement: Google Contacts typed fidelity and migration
Google Contacts SHALL retain the supported structured fields, ordered values and labels, raw identifiers with normalized lookup values, field/source provenance and provider revisions. Missing names and dates MUST remain absent; partial birthdays MUST retain their precision. Migration 019 SHALL be additive and SHALL NOT enable acquisition, translate legacy or Apple cards, reset progress for other sources or modify saved chats.

#### Scenario: Structured and hostile fields
- **WHEN** Google returns multiple names, phones, emails, organizations, addresses, notes, dates, URLs, custom fields or memberships
- **THEN** returned supported values and provenance survive storage without flattening away duplicates, while displayed fields are escaped and common text is sanitized.

#### Scenario: Populated upgrade and transaction failure
- **WHEN** migration 019 installs on a populated database, or a card/child/checkpoint write later fails
- **THEN** the upgrade preserves all pre-existing data and enables no Google Contacts account, and the failed batch leaves its previous cards, children, revisions and checkpoint unchanged.

### Requirement: Apple Calendar account and occurrence identity

Apple Calendar storage SHALL identify an account by the calendar account the local Calendar store exposes — iCloud, an Exchange account, a CalDAV account such as a Google calendar added to macOS, or the local On My Mac store — keyed by that account's native identifier within the store, with its title kept only as a label. Each occurrence SHALL be identified within its account by the calendar item's stable external identifier plus its occurrence key: the occurrence's start instant for a timed event with a zone, its date for an all-day event, and its local date and time for a timed floating event. The identifying calendar MUST NOT include the calendar's own identifier, which a full calendar resync replaces, and MUST NOT include titles, times, attendee lists or display names. Where one invitation is held on two calendars of the same account under one external identifier, it SHALL remain one record, and the calendar recorded for it SHALL be chosen deterministically and reported. Reimporting an account SHALL retain existing identities, and deleting a record and later reimporting it SHALL restore the same opaque identity.

Identity continuity SHALL NOT authorize reimport of an individually suppressed native identity. Delete from Brief suppression SHALL survive ordinary reconnect and Reimport under source-record-lifecycle.

#### Scenario: Several calendar accounts on one Mac

- **WHEN** the Mac's Calendar holds an iCloud account, a work Exchange account and a local On My Mac calendar
- **THEN** each is a separate source account with its own records, enabled state, generation and coverage
- **AND** the same meeting present in two accounts is two records, and disconnecting one account leaves the others untouched

#### Scenario: Rescheduled, edited and detached occurrences

- **WHEN** an occurrence's title, notes, location or attendees change, when a single occurrence of a series is edited on its own, or when an occurrence is moved to a new time
- **THEN** an in-place edit keeps the record's identity and gains a new revision, a detached occurrence is recorded as detached, and a moved occurrence is a new record under its new occurrence key while the previous key is reconciled by the removal policy
- **AND** an identical repeat delivery creates no revision, duplicate record or duplicate participant

#### Scenario: Calendar resync replaces calendar identifiers

- **WHEN** an account resyncs and its calendars receive new identifiers while the events are unchanged
- **THEN** the stored occurrences keep their identities and are not re-imported as new records, and the stored calendar reference is refreshed

### Requirement: Apple Calendar occurrence fidelity
For each occurrence, Apple Calendar storage SHALL preserve the following as the local Calendar store reported them:

- **Identity and state:** the calendar and its account, the calendar item's external identifier, the per-occurrence identifier, the event status (none, confirmed, tentative or canceled), availability, whether the occurrence is detached, and the creation and last-modified times.
- **Times:** a timed event's start and end instants with its IANA time zone when one is reported, and a floating event recorded as floating rather than given an invented zone. An all-day event's start date and exclusive end date, taken from the store's own all-day dates (the calendar day it starts on and the day after its last day) rather than derived from instants, and stored as dates that do not shift with the Mac's time zone. Its ordering key SHALL be the all-day date key of its start date.
- **Recurrence:** whether the event recurs, the series identity shared by its occurrences, the occurrence's original start, and the series' recurrence rules stored once per series. A series whose rules the store does not return SHALL be marked unavailable rather than invented.
- **Text:** the title, and the notes as the raw body with its detected format and a truthful body state. An event with no notes SHALL be stored as source-empty.
- **Details:** the location and the structured location title, the event URL, and the calendar's title, kind and account.

Participants SHALL be stored in the roles organizer and attendee, each keeping its address as reported, a normalized identifier, its display name, its participant status, role and type, whether it is the user and whether it is a room or other resource. A value the store omits SHALL remain absent. An occurrence without a valid start SHALL fail its delivery rather than receive an invented time. Context SHALL come from the shared email-domain classifier applied to the organizer and the attendees other than the user and resources, and SHALL be ambiguous when there are none.

#### Scenario: Timed, floating and all-day events
- **WHEN** a timed event carries an explicit time zone, a timed event carries none, and an all-day event spans three days
- **THEN** the first stores both instants with its zone, the second is recorded as floating, and the third stores its start date and exclusive end date
- **AND** each occurrence's ordering instant is its start instant, or the all-day date key of its start date for an all-day event

#### Scenario: Recurring series with an exception
- **WHEN** a weekly series has one occurrence moved to another day and one occurrence marked canceled
- **THEN** every occurrence keeps the series identity and its own original start, the moved occurrence stores its new times and its detached state, the canceled occurrence is stored as canceled, and the series' recurrence rules are stored once
- **AND** a series whose rules are unavailable is marked unavailable instead of being given invented rules

#### Scenario: Roles, rooms and responses
- **WHEN** an event has an organizer, a room, an optional attendee who declined and the user who accepted
- **THEN** each party keeps its address, status, role and type, the user is marked as the user, the room is marked as a resource and is not counted as a counterpart for context, and no Contact is created or renamed

#### Scenario: Notes formats
- **WHEN** notes arrive as the HTML an external invitation produced, as plain text, or not at all
- **THEN** the raw notes are stored with the detected format, absent notes are stored as source-empty, and every common read of them is sanitized through the shared rule both calendar sources use

#### Scenario: Single-day all-day event
- **WHEN** the store reports a one-day all-day event on 2026-10-03, ending at the last moment of that day
- **THEN** its start date is 2026-10-03 and its exclusive end date is 2026-10-04
- **AND** its occurrence identity is the same as before this rule, so no occurrence is imported again

### Requirement: Apple Calendar repository and sanitized reads

Apple Calendar records SHALL be authoritative source-owned data, separate from legacy Content and from search state. An occurrence SHALL publish atomically with its participants, series rules, calendar metadata, revision, committed progress and required durable projection work. A series row SHALL be removed once no live occurrence of that account references it, and calendar rows SHALL remain for coverage until that account's data is deleted. Common reads SHALL return centrally sanitized text with the stored context, and raw notes MUST NOT bypass that boundary. The Apple Calendar source path MUST NOT create, rename or modify canonical Contacts, and MUST NOT write to the local Calendar store. Index-only rebuilds SHALL preserve source rows and identities.

#### Scenario: Atomic update and replay

- **WHEN** a participant, series, calendar or projection-work write fails during an occurrence update
- **THEN** the previous occurrence, its children, revision and checkpoint remain unchanged
- **AND** retrying the delivery commits once, without duplicated participants or series rows

#### Scenario: Personal, work and ambiguous occurrences

- **WHEN** occurrences whose counterparts are all consumer addresses, all work-domain addresses, a mix of the two, or nobody but the user are stored
- **THEN** they carry personal, work, ambiguous and ambiguous context respectively, and no LLM call or upload occurs during ingestion
- **AND** later routing of each context follows the unchanged policy, and pending or failed retrieval work is reported as indexing or unavailable, never current

#### Scenario: Rebuild, scoped removal and originals

- **WHEN** search is rebuilt, or the user deletes one calendar account's imported data
- **THEN** rebuild preserves Apple Calendar source data, and deletion affects only that account's occurrences, series, calendars and applicable derived state
- **AND** other calendar accounts, other sources, canonical Contacts and the events in the Mac's own Calendar survive unchanged, while generated Ask answers remain and affected source evidence follows source-record-lifecycle

### Requirement: Typed sanitized retrieval metadata
Source reads for retrieval SHALL provide source-discriminated sanitized metadata alongside common text, stable record/account identity, revision, context, nullable timestamp and truthful body status. They SHALL preserve participant roles and self/resource flags, normalized identifiers and account-scoped grouping identity where the source supports them. Raw payloads MUST NOT become projector inputs. Source cards MUST remain distinct from canonical Contacts.

#### Scenario: Metadata-only match
- **WHEN** a mail participant or a card identifier matches a query but its body does not
- **THEN** retrieval can find the record using the structured metadata without interpreting recipients as senders or merging cards

#### Scenario: Hostile metadata and unavailable body
- **WHEN** a source has hostile markup in a label, name or location and a not-downloaded body
- **THEN** retrieval receives sanitized metadata, retains not-downloaded status, and never substitutes a preview as the body

### Requirement: Retained-record projection coverage
Connection generation changes SHALL fence prior jobs and durably schedule reconciliation of retained source records under the current generation. Index readiness SHALL require completed enumeration and current coverage, not merely absence of eligible jobs. Initialization SHALL cover records committed before a projection target existed without acquiring sources or clearing ingestion progress.

#### Scenario: Disconnect while indexing
- **WHEN** an account is disconnected with data kept while its projection is pending
- **THEN** old work cannot publish and replacement work eventually makes its retained records searchable without reconnecting

#### Scenario: Reconnect and account switch
- **WHEN** an account reconnects or a different account becomes enabled
- **THEN** retained records in both accounts remain independently searchable after reconciliation and unchanged records cannot be stranded behind obsolete work

#### Scenario: Target added after imports
- **WHEN** retrieval initializes after Apple cards and other source records were imported without a target
- **THEN** it enumerates those records and reports indexing until coverage is complete, while enabled states and ingestion checkpoints stay unchanged

### Requirement: Derived dependencies and physical deletion

Search-visible changes outside a record revision SHALL be reflected through live reads or durable dependency invalidation. Verified source deletion SHALL retain Content and versions under source-record-lifecycle. Explicit local deletion SHALL also purge derived text, retained versions and source-bearing Ask evidence even when registry cleanup cascades pending jobs. Pending-deletion accounts SHALL become ineligible before asynchronous cleanup completes.

#### Scenario: Calendar state and metadata change

- **WHEN** an unchanged occurrence is marked removed, seen again, or its shared calendar label changes
- **THEN** returned state reflects the current source and queries over indexed metadata converge without falsely reporting old metadata as current

#### Scenario: Physical account deletion

- **WHEN** Apple Contacts removes its records and account while projection work is pending
- **THEN** no derived text or identifier for that account survives completed cleanup, late work cannot recreate it, and other sources and generated Ask answers remain intact while affected citations show Deleted from Brief

### Requirement: WhatsApp account, chat and message identity

WhatsApp source storage SHALL identify an account by its paired phone number. A chat SHALL be identified by its chat JID within that account, and a message by its chat JID plus WhatsApp message ID within that account. When the helper resolves a hidden LID chat to a phone JID, the phone JID SHALL be the chat identity. The helper's row numbers, store paths, store epochs, display names, text and timestamps MUST NOT determine record identity. The same chat and message IDs seen by two accounts SHALL remain separate records. Re-pairing, pairing a new store after Disconnect, or re-reading a message SHALL keep its opaque identity. Deleting imported data and later reimporting the same message SHALL restore the same identity.

Identity continuity SHALL NOT authorize reimport of an individually suppressed native identity. Delete from Brief suppression SHALL survive ordinary reconnect and Reimport under source-record-lifecycle.

#### Scenario: New store after Disconnect with keep

- **WHEN** a WhatsApp account is disconnected with data kept and later linked again into a new helper store
- **THEN** every message the new store delivers again keeps its previous identity, no duplicate record is created, and a message whose text changed gains a new revision

#### Scenario: Two accounts in one group chat

- **WHEN** the user's personal and work numbers are both members of the same group chat and both accounts import it
- **THEN** each account holds its own records for that chat, and changing one account's record leaves the other's unchanged

### Requirement: WhatsApp message fidelity
WhatsApp storage SHALL preserve, for each message: its message ID, its time, its direction, its text as a plain-text body with a truthful body state, the quoted message it replies to, the forwarded flag, and the edited flag with its edit time. For its chat it SHALL preserve the JID, the kind (direct or group chat) and the name. A direct chat's name SHALL be the name the helper reports for the chat. A group chat's name SHALL be the name its members gave it, as the helper's record of the group chat holds it. When the helper holds no such name, the group chat SHALL be stored unnamed. It SHALL NOT take a member's name or the chat's JID as its name, even where the helper's chat list or a message carries one. Media-only messages SHALL keep their caption as the body. When there is no caption, the body SHALL be source-empty. Placeholder text the helper synthesizes for display, such as an audio fallback label, MUST NOT be stored as body text.

Each message SHALL store its participants in two roles, sender and recipient. The user SHALL appear exactly once, marked as the user: as the sender of an outgoing message and as a recipient of an incoming one. Recipients SHALL be the other party of a direct chat, or the group chat's members as the helper reported them when the message was imported, and SHALL NOT be presented as a historical delivery list. A party with a phone JID SHALL be stored as its raw JID plus an E.164 phone from the application's single phone formatter. A party the helper could not resolve past a LID SHALL be kept as a WhatsApp handle and never presented as a phone. The name WhatsApp shows the user for a party SHALL be kept as an observed name: the user's own contact name when the helper has one, otherwise the business or profile name.

Reactions SHALL be stored against the message they react to, with emoji, sender, direction and time. They SHALL NOT be stored as messages of their own. A removed reaction SHALL disappear from its message. A value the helper does not report SHALL stay absent rather than be invented. A message without a valid time SHALL fail its delivery rather than receive an invented timestamp. A message the helper stored without a decryptable payload SHALL be kept with a failed body state rather than dropped.

#### Scenario: Group chat message with a quoted reply
- **WHEN** an incoming group chat message quotes an earlier message and names its sender by phone JID
- **THEN** the sender is stored once in the sender role with an E.164 phone, the user and the other members are recipients, and the quoted message ID is kept

#### Scenario: Group chat whose helper chat list carries a member's name
- **WHEN** the helper's record of a group chat names it "Artemas Residents", while its chat list and the message carry the name of the member who wrote last
- **THEN** the message is stored in a group chat named "Artemas Residents"
- **AND** Inbox, Unread, the Inbox reader and the Chat rail show "Artemas Residents" before the sender

#### Scenario: Group chat the helper names only by its JID
- **WHEN** the helper's chat list names a group chat by its own JID and its record of the group chat holds no name
- **THEN** the group chat is stored unnamed, and is shown by up to three members' first names and a count, never by the JID

#### Scenario: Outgoing message from the phone
- **WHEN** the user sent a message from their phone and a check imports it
- **THEN** it is outgoing, the user is its sender, and no counterpart is named as its sender

#### Scenario: Reactions added and removed
- **WHEN** a contact reacts to a stored message and later removes the reaction
- **THEN** the target message gains a revision showing the reaction, and then another without it, and no reaction appears as a message of its own

#### Scenario: Edited message
- **WHEN** a stored message is edited in WhatsApp and a check sees the edit
- **THEN** the same record gains a new revision with the edited text and the edited mark, and projection work is scheduled for it
- **AND** a delivery identical to the stored message creates no revision

### Requirement: WhatsApp group chat names stay current
Each WhatsApp check SHALL refresh the stored name of every group chat the account holds from the helper's record of the group chat. It SHALL do this whether or not the check imported a message in that chat, and it SHALL NOT read the helper's chat list or message rows for the name. When that record holds a name, the stored name SHALL become it. When the record is missing or holds no name, a stored name that is the chat's own JID SHALL be cleared, leaving the group chat unnamed, and any other stored name SHALL be kept, since absence from the helper is not evidence of a rename. A refresh SHALL change no record, revision or progress. It SHALL publish only for the account's current connection generation and helper store, and an aborted or stale check SHALL publish nothing. When a stored WhatsApp chat's name changes, by a refresh or by a stored message, Search and Ask SHALL re-index that account's records. Until a record is re-indexed, Search SHALL report indexing rather than current.

#### Scenario: Name stored wrongly before this change
- **WHEN** a profile holds a group chat stored under a member's name or its JID, and the helper's record of the group chat holds its real name
- **THEN** the next check stores the real name without any new message in that chat
- **AND** no record of that chat gains a revision

#### Scenario: Group chat renamed on the phone
- **WHEN** the members rename a group chat and no message arrives after the rename
- **THEN** the next check shows the new name in Inbox, Unread, the Inbox reader, the Chat rail and Content

#### Scenario: Search follows the corrected name
- **WHEN** a group chat's stored name changes from "Neha Murthy" to "Artemas Residents"
- **THEN** once indexing finishes, a query for "Artemas Residents" finds the chat's messages and Ask's results report that chat name
- **AND** while the account is being re-indexed, Search reports indexing

#### Scenario: Check disconnected or aborted mid-refresh
- **WHEN** the account is disconnected, relinked to a new helper store, or the check is aborted while names are being read
- **THEN** no name from that check is stored

#### Scenario: Group chat missing from the helper's records
- **WHEN** a stored group chat has no record in the helper, or its record holds no name, and its stored name is a real name
- **THEN** a check leaves its stored name unchanged

#### Scenario: Stored JID with no name to replace it
- **WHEN** a stored group chat's name is its own JID and the helper's record of it holds no name
- **THEN** a check stores it unnamed, and it is shown by up to three members' first names and a count

### Requirement: WhatsApp deleted messages keep a marked record without their text

When the helper holds an explicit tombstone for an imported message, WhatsApp storage SHALL keep the record, its identity and its participants, and SHALL mark it deleted with the reason and time reported. The tombstone means either that the sender deleted the message for everyone, or that the user deleted it for themselves. The deletion transition SHALL retain the last acquired body, caption, quote, reactions, attachment metadata and verified owned copies under source-record-lifecycle, labelled Deleted at source. A stale history delivery SHALL not clear deletion proof or replace the acquired version. Explicit Delete from Brief SHALL purge every retained version and owned copy. A tombstone for a message never imported SHALL NOT create a record.

#### Scenario: Sender deletes for everyone

- **WHEN** a contact deletes a message for everyone after Brief imported it
- **THEN** the record remains with a deleted mark and reason, its acquired content remains in Content, Search and new Ask with Deleted at source and already-held media remains available under verified local ownership
- **AND** saved chats reference their exact source-owned evidence version; explicit local deletion also removes that evidence

#### Scenario: Late copy of a deleted message

- **WHEN** an older-history response later delivers the original text of a message already marked deleted
- **THEN** the record stays Deleted at source with its previously acquired version unchanged, or stays suppressed when the user purged it from Brief

### Requirement: WhatsApp repository and sanitized reads

WhatsApp records SHALL be authoritative source-owned data. A message's chat and member rows, participants, reactions, attachment metadata, revision and committed progress SHALL publish atomically with the projection work they require. Chat and member rows without live message references SHALL be removed unless retained by verified account-owned chat-catalog evidence, including an acknowledged newly created group chat under whatsapp-sending. Such catalog entries SHALL preserve provenance and actual member outcomes without fabricating a source record, message timestamp, unread count or conversation recency. Catalog cleanup SHALL respect that provenance and account deletion. Common reads SHALL return centrally sanitized text with personal context. Raw text MUST NOT bypass that boundary. Reading the helper store SHALL NOT write to it. The WhatsApp source path MUST NOT create or rename cards, and MUST NOT read the Address Book. Index-only rebuilds SHALL preserve source rows and identities.

#### Scenario: Atomic update and replay

- **WHEN** a participant, reaction, attachment or projection-work write fails during a message update
- **THEN** the previous message, its children, its revision and the checkpoint remain unchanged, and retrying commits once without duplicates

#### Scenario: Personal context and local storage

- **WHEN** WhatsApp records are stored and read
- **THEN** each carries personal context, all common text is sanitized, and no model call or upload happens during ingestion
- **AND** pending or failed retrieval work is reported as indexing or unavailable, never as current

#### Scenario: Phones consolidate across sources

- **WHEN** a WhatsApp party's E.164 phone equals the phone of an iMessage party or a card
- **THEN** the existing Contact rules consolidate them into one Contact, and WhatsApp's observed name never overrides a card's name

#### Scenario: New group has no first message

- **WHEN** WhatsApp confirms group creation and the user has not sent its first message
- **THEN** the verified catalog destination and actual member outcomes remain available to its composer and supported catalog browsing, but no Content/Search/Ask message or recent-conversation activity is invented

### Requirement: WhatsApp attachment metadata and private copies
WhatsApp storage SHALL preserve each attachment's message association and stable identity. It SHALL also keep the media type, the MIME type and file name when reported, the declared byte count, and the caption. Distinct attachments with identical names MUST remain distinct. Copies SHALL be held under Brief-owned, account-scoped storage with validated paths, byte count, digest and an explicit availability state. Brief SHALL apply no size cutoff of its own. Media larger than the pinned helper can download, and media WhatsApp no longer serves, SHALL each be reported as unavailable with its specific reason. Extraction, OCR, automatic opening and indexing of attachment content are outside this change.

#### Scenario: Photo, voice note and large video
- **WHEN** a chat holds a photo, a voice note and a video larger than the helper's download limit
- **THEN** the photo and voice note are eligible for private copies, and the video keeps its metadata and reports unavailable because of the helper's limit

#### Scenario: Expired media
- **WHEN** WhatsApp no longer serves an old attachment
- **THEN** the message and attachment metadata stay stored and inspectable, and the copy reports unavailable at the source rather than failed or copied

### Requirement: Readable safe filenames for private attachment copies
Gmail, Apple Mail, iMessage and WhatsApp private attachment copies SHALL use readable filenames directly inside their source/account folder, without a folder per attachment. Brief SHALL preserve a usable original basename, including its extension, spacing, Unicode and extension case, after validating and sanitizing it as one filesystem component. An original name MUST NOT select a directory or arbitrary path. Original metadata SHALL remain unchanged. Same-named attachments, including names equal on a case-insensitive filesystem, SHALL remain separate and MUST NOT overwrite each other. Private copies SHALL retain existing byte verification and private access permissions.

When no usable original name exists, Brief SHALL generate a readable media or attachment name. When that name has no extension, Brief SHALL append an extension from a supported mapping of stored MIME type or type identifier, or the narrow iMessage format recognition below. Brief MUST NOT replace an ordinary source-supplied extension based solely on a conflicting MIME type, invent a known type from absent evidence, or change bytes to fit an extension. An unnamed attachment of unknown type SHALL receive a generic binary filename; a named attachment of unknown type without an extension SHALL retain its safe name without pretending that its type is known. Specialized source formats outside the recognized generic iMessage case SHALL retain their supplied extensions without promising a macOS application can open them.

Brief SHALL keep the unsuffixed name when available. A conflicting name SHALL receive a suffix before its extension containing the associated message's local timestamp to the minute, formatted ` (YYYY-MM-DD HH-mm)`. If that name also conflicts, Brief SHALL add a short stable attachment ID within the same suffix and extend that ID when necessary, without numerical counters or overwriting another file. Accounts SHALL have independent filename namespaces. If a message timestamp is unavailable, Brief SHALL use the first naming allocation time. Once selected, the filename SHALL remain stable across retry, restart and timezone changes.

#### Scenario: Named documents and duplicate names
- **WHEN** two attachments named `Statement.pdf` are acquired into the same account, with the second message at local time 2026-09-27 14:35
- **THEN** the first uses `Statement.pdf` and the second uses `Statement (2026-09-27 14-35).pdf` directly in that account folder, retaining independent bytes, association and verification

#### Scenario: Same-minute collision and independent accounts
- **WHEN** another same-named attachment has the same message minute, or that name exists in a different account
- **THEN** the same-account collision receives a timestamp plus short attachment ID, while the other account can use the unsuffixed name; no existing copy is renamed or overwritten

#### Scenario: Retry and missing timestamp
- **WHEN** a name has been allocated without a source message timestamp and acquisition is retried after restart or a timezone change
- **THEN** its original allocation-minute suffix and selected filename remain unchanged

#### Scenario: Unnamed and extensionless media
- **WHEN** downloaded media has no filename but has a supported JPEG or MP4 MIME type, or an attachment named `Statement` has a supported PDF MIME type
- **THEN** the copies have readable names ending in `.jpg`, `.mp4` and `.pdf` respectively, and source metadata remains as reported

#### Scenario: Unknown and conflicting types
- **WHEN** an attachment has no name or known type, has a usable extensionless name with an unknown type, or has a supplied extension that conflicts with its MIME type
- **THEN** it receives a generic binary fallback, preserves the usable extensionless name, or preserves the supplied extension respectively, without claiming a verified content type

#### Scenario: Unsafe and oversized filenames
- **WHEN** a source name contains path separators, traversal components, control characters, a hidden-file prefix or too many UTF-8 bytes
- **THEN** Brief produces a visible bounded single-component filename, retaining a safe extension where possible, and cannot escape its owned directory or follow a destination symlink

#### Scenario: Acquisition unavailable
- **WHEN** acquisition is denied, the source lacks the bytes, or retrieval is indexing or unavailable
- **THEN** unavailable attachments retain their truthful states, naming does not acquire missing bytes, and available private copies remain independent of retrieval readiness

### Requirement: Recognize generic iMessage attachment formats locally
For an iMessage name ending in `.pluginPayloadAttachment`, Brief SHALL use bounded local header recognition of PNG, JPEG and ICO to replace only that generic suffix with `.png`, `.jpg` or `.ico`. For an extensionless iMessage attachment with inconclusive MIME/UTI metadata, the same recognition SHALL provide a supported extension. Recognition SHALL inspect only Brief's acquired or verified private copy, preserve its exact bytes and original metadata, and require no network service. Unknown, truncated or ambiguous headers SHALL NOT produce a guessed extension. A generic payload with unrecognized bytes SHALL retain `.pluginPayloadAttachment`. Recognizing a file format SHALL NOT promise reconstruction of an iMessage shared-link card or availability of an installed viewer.

#### Scenario: Generic payload with recognized image bytes
- **WHEN** generic iMessage payload files contain supported PNG, JPEG and ICO headers despite absent MIME and a generic dynamic type identifier
- **THEN** their private filenames end in `.png`, `.jpg` and `.ico` respectively, preserving source basenames, metadata and bytes

#### Scenario: Unknown payload and ordinary supplied extension
- **WHEN** a generic payload has an unknown or truncated header, or an ordinary named `.mov` attachment has conflicting metadata
- **THEN** the unknown payload keeps its generic suffix and the ordinary attachment keeps `.mov`; neither is converted or relabeled by a guess

### Requirement: Recoverable local naming of existing attachment copies
Existing extensionless private copies SHALL remain readable after upgrade. Before revealing such a verified copy, Brief SHALL give it a readable safe filename locally, preserving its bytes, digest, byte count, attachment identity and source metadata without reconnecting or contacting a provider. This SHALL also work for disconnected accounts with retained files. An interrupted naming operation SHALL be recoverable without losing the last verified copy or requiring a new download. Files belonging to a deleted or superseded attachment MUST NOT be published or revealed by a stale operation. Completed account deletion SHALL remove both current copies and unfinished naming outputs, without affecting other accounts or saved chats.

#### Scenario: Existing retained copy
- **WHEN** the user reveals a verified extensionless file from a disconnected retained account
- **THEN** Brief prepares and reveals the named local copy without reconnect, consent, provider access or re-download

#### Scenario: Interruption during naming
- **WHEN** Brief exits after starting a local naming operation but before completing it
- **THEN** restart or a repeated Reveal safely resumes or rolls back the operation, with a verified local copy preserved and no duplicate download

#### Scenario: Concurrent replacement or deletion
- **WHEN** an attachment is replaced or account deletion begins during naming
- **THEN** stale work cannot replace the current path or reveal stale bytes and its private outputs are eventually cleaned before deletion reports complete

#### Scenario: Local filesystem refusal
- **WHEN** a verified copy exists but its destination cannot be created because of permissions or another filesystem error
- **THEN** Brief preserves the available copy, reports the local naming failure and permits repeating the action without treating provider re-download as the remedy

### Requirement: Obsidian vault and note identity
An Obsidian source account SHALL be one vault folder, bound to its canonical path together with its device and inode. A note SHALL be one Markdown (`.md`) file in the vault, outside hidden folders. Each note SHALL have a stable identity that Brief assigns when it first sees the note. The note's current path, relative to the vault root in Unicode NFC form with case preserved, SHALL be a field of the record, not its identity.

A note SHALL keep its identity, record ID and removal state when it is moved or renamed within its vault, a case-only rename included. Brief SHALL treat a note as moved when, in one check, a stored note's path is missing and a new path appears that is either:
- the same file, meaning the same device and inode; or
- the only missing note with exactly the same content, for tools that copy then delete.

A move SHALL create a new revision, because the title and folder change, and SHALL NOT be reported as a removal. A new path that matches no missing note, or matches more than one, SHALL be a new note, and each unmatched missing note SHALL follow the removal rules. Files other than notes SHALL NOT be records.

#### Scenario: Same file name in two folders
- **WHEN** a vault contains `Projects/Plan.md` and `Archive/Plan.md`
- **THEN** Brief stores two notes with distinct identities

#### Scenario: Move to another folder
- **WHEN** the user moves `1 Projects/Launch.md` to `4 Archives/Launch.md` in Obsidian
- **THEN** the note keeps its record ID, Search and Ask find it under its new folder, and no removed note appears

#### Scenario: Rename and edit in one check
- **WHEN** the user renames `Draft.md` to `Final.md` and edits it before the next check
- **THEN** the same record gets a new revision with the new title and text

#### Scenario: Copy-then-delete by a sync tool
- **WHEN** a tool recreates `Draft.md` as `Final.md` with identical bytes and a different inode, and deletes `Draft.md`
- **THEN** Brief treats it as a move and keeps the record ID

#### Scenario: Two identical missing notes
- **WHEN** two missing notes have the same content as one new note and none shares its inode
- **THEN** the new path becomes a new note and both missing notes follow the removal rules

### Requirement: Obsidian note fidelity
Each note SHALL store:
- the file's full text exactly as read, including its YAML properties block and `%%comments%%`;
- a title, which is the file name without `.md`;
- the vault-relative folder;
- the file's creation and modification times;
- its properties as parsed YAML, keeping each value's type (text, number, boolean, date, list), property names exactly as written, and quoted `[[links]]` inside property values;
- its tags, from the `tags` property and from inline `#tags` outside code, each with where it came from;
- its links and embeds, from the body and from properties. Each keeps its target text, an optional `#heading` or `#^block`, its display text, and whether it is an embed.

A note's timestamp SHALL be its note date (see "Obsidian note date"), and its modification time SHALL be kept alongside. A note's privacy context SHALL be its vault's chosen context (obsidian-vaults), stored and reported like every other source's, with no routing on it. Properties that fail to parse SHALL leave the note importable with its body, record that its properties are invalid, and never drop the note. Plugin-specific syntax SHALL be kept as ordinary text.

A note's body status SHALL be:
- `source-empty` when the file is empty or holds only properties;
- `not-downloaded` when the file is a cloud placeholder whose bytes are not on the Mac; Brief SHALL NOT trigger the download;
- `failed` when the file could not be read or exceeds the source envelope budget, with the reason counted in coverage.

#### Scenario: Typed properties
- **WHEN** a note has `due: 2026-10-01`, `priority: 2`, `done: false` and `related: ["[[Budget]]"]`
- **THEN** `get_record` and the note's detail report a date, a number, a boolean and a list containing a link, and the link is also among the note's links

#### Scenario: Invalid YAML
- **WHEN** a note's properties block is malformed
- **THEN** the note is imported with its full body readable and its properties marked invalid

#### Scenario: Evicted iCloud file
- **WHEN** a note in an iCloud Drive vault has been evicted from the Mac
- **THEN** it is listed with body status `not-downloaded`, and reading the vault causes no download

#### Scenario: Plugin syntax
- **WHEN** a note contains Dataview `key:: value` lines and Tasks emoji dates
- **THEN** they are stored and shown as ordinary text

### Requirement: Obsidian note date
Every Obsidian note SHALL have a note date: a calendar day, never an instant. It SHALL be stored and filtered as an all-day date, under the same rules as all-day calendar occurrences. Brief SHALL take the note date from the first of these that yields a valid calendar day, compatible with the Dataview plugin's page day:

1. **A field named `date` or `day`**, with the name matched case-insensitively. Brief looks in the note's YAML properties first, then in its Dataview inline fields in document order. Inline fields are `Key:: value` alone on a line, `[key:: value]` and `(key:: value)`. Fields inside code are not read.
   - A text value SHALL count when it begins with an ISO date `YYYY-MM-DD`; a time or offset after the date is ignored, and the day is the date as written.
   - A YAML date value SHALL count as its date.
   - For a list, the first element SHALL count.
   - For a link such as `"[[2024-03-12]]"`, a date in its target, heading or display text SHALL count.
   - A month-only value such as `2024-03` SHALL NOT count.
2. **A date in the file name**: the first `YYYY-MM-DD`, otherwise the first eight-digit `YYYYMMDD`, anywhere in the title.
3. **The file's modification day** in the Mac's time zone when the note was read.

Candidates that are not real calendar days (for example `2024-02-30`) SHALL be skipped in favor of the next source. The note SHALL record which source gave its date. Changing the note date, by editing the field or renaming the file, SHALL create a new revision.

#### Scenario: Property date
- **WHEN** a note has the property `Date: 2019-12-10` and was last modified today
- **THEN** its note date is 10 December 2019, from its `Date` property, and a search bounded to December 2019 includes it

#### Scenario: Dataview inline field
- **WHEN** a note without date properties contains the line `date:: 2024-03-12`
- **THEN** its note date is 12 March 2024, from an inline field

#### Scenario: Bracketed inline field in a sentence
- **WHEN** a note contains `Met the team [day:: 2023-06-01] in Boston`
- **THEN** its note date is 1 June 2023

#### Scenario: Daily note by file name
- **WHEN** a note named `2024-03-12.md` or `Standup 20240312.md` has no date field
- **THEN** its note date is 12 March 2024, from its file name

#### Scenario: Date and time
- **WHEN** a note has `date: 2024-03-12T23:30:00-05:00`
- **THEN** its note date is 12 March 2024, whatever the Mac's time zone

#### Scenario: Invalid or partial dates
- **WHEN** a note has `date: 2024-03` and is named `Invoice 20241399.md`
- **THEN** neither yields a date and its note date is its modification day

#### Scenario: Field inside code
- **WHEN** the only `date:: 2020-01-01` in a note is inside a fenced code block
- **THEN** it is ignored

### Requirement: What Content, Search and Ask read from a note
The text Content shows, and that Search and Ask read, SHALL be the note's Markdown body without its properties block and without `%%comments%%`, including multi-line comments. Comment markers inside code SHALL be left as text. Properties and tags SHALL reach Search and Ask as labelled metadata, not as raw YAML. The stored file text SHALL NOT change.

#### Scenario: Comment hidden from Ask
- **WHEN** a note contains `%%private reminder%%` and the user asks about that note
- **THEN** neither Content, the search index nor any Ask tool result contains "private reminder"

#### Scenario: Comment syntax in code
- **WHEN** a fenced code block contains `%%`
- **THEN** the code block is shown and indexed unchanged

### Requirement: Obsidian notes are kept and marked, never deleted by absence

After a check that completed a full walk of an accessible vault and found at least one note, Brief SHALL mark every previously stored note that the walk did not find, and that was not matched as a move, as removed, with the time Brief learned it. Seeing the note at its path again SHALL clear the mark. Nothing SHALL mark a note removed or delete it on any other evidence. In particular, not after a check that is:

- empty;
- partial;
- cancelled;
- permission-blocked;
- run while the vault is unavailable or replaced.

A note excluded by Obsidian's Excluded files setting SHALL follow the same keep-and-mark rules, with the reason "excluded in Obsidian" instead of "missing from the vault". A removed note SHALL stay readable in Content with its removal and its reason shown. A note proven missing by this authorized complete walk SHALL remain available in Search and new Ask labelled Deleted at source. An excluded note SHALL remain excluded from Search and new Ask with its exclusion reason, not be falsely labelled deleted. Explicit Delete from Brief or account Delete SHALL purge all retained note versions and associated Ask evidence without changing vault originals.

#### Scenario: Note deleted in Obsidian

- **WHEN** the user deletes a note and the next complete walk no longer finds it
- **THEN** the note remains readable in Content, Search and new Ask with Deleted at source and the observed missing-from-vault reason

#### Scenario: Empty walk

- **WHEN** a walk completes but finds no notes because the folder was emptied or swapped
- **THEN** no note is marked removed

#### Scenario: Note restored

- **WHEN** a removed note's file reappears at the same path
- **THEN** the removal mark clears and the note returns to Search and Ask

### Requirement: Obsidian links are resolved the way Obsidian resolves them
Brief SHALL resolve each link and embed to a note or file in the same vault the way Obsidian does:
- a target with a folder path matches that path;
- a bare name matches a note, or for a target with a non-`.md` extension a file, with that file name when exactly one exists;
- when several notes share the name, the shortest unique path suffix decides, and a link that still matches several notes SHALL be stored as ambiguous;
- a link that matches no note SHALL be stored as unresolved;
- a link whose only match is an excluded note or file SHALL be stored as excluded, and opens nothing.

Resolution SHALL be recomputed from stored link text whenever notes or files are added, removed or renamed in that vault, without re-reading unchanged files. Resolution SHALL never produce a Contact, a participant or a cross-vault link.

#### Scenario: Link created before its target
- **WHEN** note A links `[[Budget]]`, and a later check finds a new `Budget.md`
- **THEN** A's link becomes resolved to `Budget.md` without A's file being re-read or A getting a new revision

#### Scenario: Name becomes ambiguous
- **WHEN** a second `Budget.md` appears in another folder
- **THEN** A's bare `[[Budget]]` link becomes ambiguous and opens neither note

### Requirement: Typed Obsidian retrieval metadata
Search and Ask SHALL receive, for each live note:
- vault name;
- vault-relative folder;
- title;
- note date as an all-day date, with where it came from;
- creation and modification times;
- tags;
- property names with their values as text.

They SHALL NOT receive an absolute file-system path. Inline Obsidian tags SHALL remain source fields: they SHALL NOT create or imply Topics.

#### Scenario: No absolute path leaks
- **WHEN** a model reads a note through any Ask tool
- **THEN** the result names the vault and folder but contains no path beginning at the file-system root

### Requirement: Apple Mail knows each account's own address
Each Apple Mail import SHALL look up every imported account's own address in the macOS Accounts database (`~/Library/Accounts/Accounts4.sqlite`, beside the Mail store Brief reads) and keep it with that account. The address SHALL come from, in order:
1. the Mail account's own `IdentityEmailAddress` property;
2. the `IdentityEmailAddress` of the outgoing-mail account its `SendingAccountIdentifier` names;
3. the account's user name, when it is an email address.

The database SHALL be opened read-only and never written. Only the account rows and those two properties SHALL be read: never credentials, authorizations, tokens or any other property. An account the database does not describe, an unreadable or missing database, an unexpected schema, or a value that is not an email address SHALL leave the account without an address; the import itself SHALL continue unchanged. The address SHALL be one of the user's own addresses (contact-consolidation: the user's own addresses), so it is the user in every source and never a Contact; its domain SHALL NOT become a work domain. It SHALL NOT change any stored record.

#### Scenario: iCloud Mail
- **WHEN** an iCloud Mail account has no user name and its outgoing-mail account holds `IdentityEmailAddress`
- **THEN** that address is kept with the Apple Mail account and is one of the user's own addresses

#### Scenario: Several addresses
- **WHEN** `IdentityEmailAddress` lists several addresses
- **THEN** the first email address in the list is kept

#### Scenario: No access or an unknown account
- **WHEN** the Accounts database is missing, unreadable (permission denied), of an unexpected schema, or does not describe the account
- **THEN** the account has no address, and the import completes as before

#### Scenario: Credentials stay unread
- **WHEN** the Accounts database also holds credential and authorization records
- **THEN** Brief reads no credential, authorization or other property, and never writes to the database

### Requirement: Google Drive source records keep only typed metadata
Each imported Drive file SHALL have a stable source/account/native-file identity and source-owned, versioned metadata. Its sanitized read SHALL expose only safe metadata and a browser-opening reference, report no imported body, and contain no file bytes, exports, thumbnails, credentials or raw provider payloads. Upserts and explicit removals SHALL follow the source contract's atomic revision, replay, generation and derived-work rules. An unchanged metadata update SHALL not create a new revision.

#### Scenario: Same file in two accounts
- **WHEN** two connected accounts can access one Google file
- **THEN** each has an independent source record and either account can disconnect without removing the other

#### Scenario: Metadata edit and replay
- **WHEN** a file is renamed and the update is retried after interruption
- **THEN** the name changes once, its local index is refreshed, and no body or preview is stored

#### Scenario: Mixed privacy contexts
- **WHEN** Drive records have personal, work or ambiguous context
- **THEN** all three are stored, searchable and reported by the same source rules, with no context-based acquisition or retrieval gate

### Requirement: Slack storage identity
Slack source storage SHALL identify an account by the workspace and the signed-in user Slack reports for the session. A conversation SHALL be identified by its Slack conversation ID within the account, a message by its conversation and Slack timestamp, a profile card by its Slack user ID within the workspace, and a file by its Slack file ID. Store paths, row numbers and helper epochs MUST NOT decide identity. A message that moves into a thread or is edited SHALL keep its identity. Re-delivery of the same message SHALL update the same record, never create a second one.

#### Scenario: Re-read message
- **WHEN** a catch-up re-reads a conversation's last 48 hours, which includes messages already imported
- **THEN** each message keeps one record, unchanged messages create no revision, and an edited one creates a new revision of the same record

#### Scenario: Re-signed-in workspace
- **WHEN** the user signs in again to a workspace after a lost session, with a new helper store
- **THEN** every message already imported is matched by identity and none is duplicated

### Requirement: Slack message fidelity
Slack storage SHALL preserve, for each message: its conversation and conversation kind (channel, private channel, DM or group DM), its timestamp, its thread parent when it is a reply, its sender (user, bot or app) and whether the user sent it, its text converted to safe Markdown with user, channel and link mentions rendered as names, whether it mentions the user directly, the edit time when Slack reports one, its reactions folded by emoji with who reacted, and its files as attachment metadata. Thread parents SHALL keep reply count, the latest reply time and, when Slack reports them, whether the user follows the thread and the user's last read point. Join, leave, topic and similar system messages SHALL be stored marked as system messages and SHALL NOT count as the user's conversation in Inbox or Contacts. Messages Slack reports with no text and no file SHALL be kept with an empty-body state, never dropped silently.

#### Scenario: Mentions rendered
- **WHEN** a message reads `<@U123> see <#C456|design>`
- **THEN** Content and Search show "@Ana Costa see #design", and the stored message records that it mentions the user only when U123 is the user

#### Scenario: Reply in a thread
- **WHEN** a reply arrives in a thread whose parent is outside the import window
- **THEN** the reply is stored with its thread parent reference, and the detail view says the parent is not imported

### Requirement: Slack profiles are stored as cards
For each user seen in an imported conversation, Slack storage SHALL keep one profile card record holding the user's Slack ID, real name, display name, title, the email and phone the profile shows, whether the user is a bot or app, deactivated, or from another organization (Slack Connect), and the workspace. A card SHALL be refreshed when its profile changes and SHALL NOT be created for users never seen in an imported conversation. Card records SHALL NOT appear in Content message lists.

#### Scenario: Unseen colleague
- **WHEN** the workspace has 2,000 members and the user's imported conversations involve 140 of them
- **THEN** Brief holds 140 Slack cards for that workspace and no others

#### Scenario: Deactivated user
- **WHEN** a colleague who sent imported messages is deactivated in Slack
- **THEN** their card is kept, marked deactivated, and their messages and Contact are unchanged

### Requirement: Slack attachments are metadata with private copies
Slack storage SHALL preserve each file's message association, Slack file ID, name, MIME type, size and availability, and SHALL keep durable download work per file. A file's private copy SHALL be published through the shared private-copy store with readable names, and SHALL be removable through the journaled file cleanup without touching its metadata. A file Slack no longer serves, one the user cannot access, or an external link without bytes SHALL be marked unavailable with its reason, never failed and never silently dropped.

#### Scenario: File deleted in Slack
- **WHEN** a file of an imported message was deleted in Slack before Brief downloaded it
- **THEN** the attachment shows as unavailable with that reason, and the message stays readable

#### Scenario: Linked document
- **WHEN** a message attaches a Google Doc link that Slack lists as a file with no bytes
- **THEN** the attachment shows its name and link, and no download is queued

### Requirement: All-day occurrences are dates for every reader
An all-day occurrence from either calendar source SHALL be a range of civil dates and never an instant. Its ordering key (the record's timestamp) SHALL be its start date written as UTC midnight of that date. This is an all-day date key: it SHALL be used only to order and bound records, and it SHALL never be presented or compared as a moment in time. Every reader that shows a record's date or filters records by date SHALL know whether the record is all-day. It SHALL show an all-day record's start date as a date without a time and without shifting it by any time zone. It SHALL treat an all-day record as falling on its start date in the viewer's calendar. A Contact's last interaction SHALL count an all-day occurrence once its start date is today or earlier in the viewer's calendar, and SHALL show it as that date. The Mac's time zone, a trip, and a calendar's time zone SHALL NOT change the date an all-day record is shown on or filtered by. Saved copies frozen before this rule keep what they were sent.

An upgraded profile's existing all-day occurrences SHALL be repaired in place on the first launch of this build, before any sync runs and whether or not their account is still connected. Their ordering keys and derived copies SHALL become the all-day date key, and an Apple Calendar all-day occurrence stored with an end date equal to its start date SHALL gain its exclusive end date. The repair SHALL keep every record's identity. A later sync SHALL produce the same values, so the repaired data and newly imported data agree.

#### Scenario: A Mac west of UTC
- **WHEN** the Mac is in America/New_York and an all-day occurrence starts on 2026-10-03
- **THEN** Content, Inbox, Search results, Contact history, a Contact's last interaction and tool results show 2026-10-03 with no time, never 2026-10-02 in the evening

#### Scenario: Last interaction around midnight
- **WHEN** a Contact's latest records are all-day occurrences on 2026-10-03 and 2026-10-04, and it is 9 pm on 2026-10-03 in America/New_York
- **THEN** the Contact's last interaction is 2026-10-03, and the 2026-10-04 occurrence counts only once that day has begun

#### Scenario: A Mac east of UTC and a trip
- **WHEN** the same occurrence is read on a Mac in Asia/Tokyo, then after the Mac's zone changes to America/Los_Angeles
- **THEN** it is shown on 2026-10-03 both times, and its stored ordering key does not change

#### Scenario: Google calendar in another zone
- **WHEN** a Google calendar's time zone is Europe/Lisbon and the Mac is in America/New_York
- **THEN** that calendar's all-day occurrence has the same ordering key it would have in any other calendar zone, and is shown on its reported date

#### Scenario: Upgrading a profile with kept, disconnected data
- **WHEN** a profile holds Apple Calendar all-day occurrences stored with an end date equal to their start date, and Google Calendar all-day occurrences ordered by calendar-zone midnight, and one of the accounts was disconnected with its data kept
- **THEN** after the first launch every one of them has its exclusive end date and the all-day date key, including the disconnected account's, with the same record identities
- **AND** the next sync of a connected account leaves those values unchanged

### Requirement: Outlook Mail identity
Outlook Mail source storage SHALL identify an account by its Microsoft account (verified sign-in address and directory, microsoft-accounts). It SHALL identify each message by the immutable message identifier Microsoft reports within that account, so a message keeps one identity when it moves between folders. RFC Message-ID, subject, conversation or sender SHALL NOT merge two messages, and equal identifiers in two accounts SHALL remain two records. Adding Outlook Mail SHALL NOT delete, re-key or re-identify any existing source account, record, connection, checkpoint, receipt, snapshot or file.

#### Scenario: Message moved between folders
- **WHEN** a held message moves from Inbox to Archive and the next check reports it there
- **THEN** it remains one record with the same identity, now in Archive, and saved-chat references to it still resolve

#### Scenario: Same message in two mailboxes
- **WHEN** one email is delivered to both a personal and a work Microsoft account Brief holds
- **THEN** Brief stores two records, one per account, and never merges them by Message-ID

### Requirement: Outlook Mail fidelity
For each message, Outlook Mail storage SHALL preserve as Microsoft reported them:
- the immutable message identifier, the conversation identifier and the RFC Message-ID;
- the folder it is in;
- sender, To, Cc and Bcc roles with names and addresses, where sender is the message's From;
- the separate Sender Microsoft reports when someone sent on the From address's behalf, and the Reply-To addresses, each with names;
- the subject;
- received and sent times;
- the read flag, the flag state, whether it is a draft, and its categories;
- its internet message headers as Microsoft reports them, including duplicates.

**Body:**
- The body SHALL be the message's full body as Microsoft reports it: HTML when the message has an HTML body, else plain text.
- Microsoft's short preview SHALL be kept only as the preview, never as the body. A stored body equal to the preview while Microsoft reported a longer body SHALL be treated as a fetch failure, not stored as the body.
- A body over the source envelope budget SHALL be marked and skipped like Gmail's, keeping its private copy.

**Folders:** storage SHALL preserve each folder's identifier, its well-known role when Microsoft reports one (Inbox, Sent Items, Drafts, Archive, Junk Email, Deleted Items, Outbox, Sync Issues), its display name, its parent, and whether Brief imports it.

**Separation:** Outlook Mail records SHALL be authoritative source-owned data, separate from search state. A message SHALL publish atomically with its role and header children, revision and checkpoint, and its derived Search and Contact work.

#### Scenario: Preview is not the body
- **WHEN** Microsoft reports a preview and the message's MIME holds a longer HTML body
- **THEN** Content shows the full body as Markdown, and the stored preview is used only where a preview is shown

#### Scenario: Folder renamed
- **WHEN** the user renames a folder in Outlook and the next check reports the new name
- **THEN** the folder keeps its identity and its messages show the new name, with no message re-imported

### Requirement: Outlook Mail attachments
Outlook Mail storage SHALL preserve each attachment's message association, Microsoft attachment identifier, original name, MIME type, size, inline state and content ID, and its kind:
- a **file** attachment;
- an **attached email**, stored as its MIME;
- a **cloud link**, which SHALL be kept as its name and link only and SHALL NOT be downloaded.

Private copies of file attachments and attached emails SHALL follow the same rules as Gmail's:
- readable safe file names directly in the source/account folder;
- durable name reservations;
- no overwrite of an existing file;
- byte-level verification before Reveal.

#### Scenario: Cloud link attachment
- **WHEN** a message carries a link to a shared OneDrive file
- **THEN** the attachment shows its name and link with no download action, and no file is fetched

#### Scenario: Two attachments with the same name
- **WHEN** two messages received in the same minute each carry `report.pdf`
- **THEN** each copy gets its own readable name in the account folder, and neither overwrites the other

### Requirement: Outlook Mail distinguishes missing and complete content

Brief SHALL reject truncated or ambiguous Outlook bodies as complete evidence. It SHALL use bounded read-only retrieval for the same item. It SHALL keep previews separate and preserve the existing handling of HTML, attachments, moves and confirmed deletions.

#### Scenario: Conversation response omits or truncates the body

- **WHEN** Outlook omits the body or marks it truncated and the matching full item returns complete content
- **THEN** Brief imports the full item and retains the preview separately
- **AND** no message is marked read

#### Scenario: Full item is unavailable

- **WHEN** the full read fails, returns another identity or cannot establish a current revision
- **THEN** Brief leaves a reliable body intact, defers the affected item and commits valid siblings

#### Scenario: Legitimately empty item

- **WHEN** the current item confirms a bodyless meeting response or attachment-only email
- **THEN** Brief preserves its legitimate empty state and metadata without creating text or retrying it indefinitely

### Requirement: Slack preserves supported structured text

Brief SHALL read supported message blocks and attachment text in source order when top-level text is absent or empty. It SHALL keep complete primary text once, preserve existing mention and thread behavior and exclude action controls and unrelated previews.

#### Scenario: Structured reply

- **WHEN** a reply contains a supported section, rich text or a message attachment fallback without top-level text
- **THEN** Brief stores the message text once as inert content with its existing thread and files

#### Scenario: Duplicate or unsafe content

- **WHEN** a complete message also includes equivalent blocks, buttons or link previews
- **THEN** Brief keeps the message once without executing actions or duplicating text

#### Scenario: Unsupported content and true empties

- **WHEN** a message contains malformed or unsupported-only body structures
- **THEN** Brief defers uncertain content without erasing reliable text
- **AND** verified empty, file-only and system messages retain their source meaning

### Requirement: Protect and repair existing Outlook Mail, Teams and Slack records

Brief SHALL recheck eligible records automatically in bounded background checks even when ordinary cursors, previews and revisions are unchanged. It SHALL apply corrections only with current evidence for the same authorized source identity. Brief SHALL preserve record identity, historical versions, local choices, files and source-owned metadata. It SHALL expose corrected content through the ordinary reader and retrieval paths.

#### Scenario: Unchanged history includes damaged records

- **WHEN** current evidence proves an earlier reader lost content in an empty, partial or apparently readable record
- **THEN** Brief automatically corrects the same record and updates its normalized text and search results
- **AND** the next identical observation adds no content version or duplicate record

#### Scenario: Incomplete first read or overwrite attempt

- **WHEN** a source cannot establish complete content for a new or existing item
- **THEN** Brief keeps the item retryable without publishing a false empty body, replacing reliable text or restoring stale historical text

#### Scenario: Confirmed edit or deletion

- **WHEN** the source confirms a shorter edit, removal of text or deletion under its existing rules
- **THEN** Brief accepts the change and rejects a stale attempt to restore the old content

#### Scenario: Authorization or lifecycle changes

- **WHEN** a repair result returns after disconnect, generation change, access loss, exclusion, purge or suppression
- **THEN** Brief discards the stale result and preserves the current lifecycle decision

#### Scenario: Interrupted or stalled work

- **WHEN** a check yields, restarts, hits a provider limit or cannot reach an older record
- **THEN** Brief resumes from committed progress, backs off stalled work and continues normal imports
- **AND** it reports aggregate unresolved reasons without exposing private data or claiming complete recovery

### Requirement: Teams records use the shared source model

Brief SHALL hold each Microsoft work account that has Teams data as a source account of the Teams source kind, separate from the Outlook Mail account of the same Microsoft account. Brief SHALL hold each Teams message as a source record with a stable identity that survives an edit, a deletion and a later reappearance. Account modes, retention, disconnect, deletion, read choices, stars, favorites, drafts, discussion follows, done state and priority answers SHALL apply to Teams through the same owners as for each other source. Brief SHALL NOT keep a second owner for any of them.

#### Scenario: Upgrade a profile that holds Teams data
- **WHEN** a profile with saved Teams conversations, messages, favorites, stars, drafts, discussion follows, attention rules and pending send attempts is opened by a version with this change
- **THEN** each of them is present afterwards with the same content and the same conversation, and no message is duplicated
- **AND** a pending or uncertain send attempt stays pending or uncertain and is not sent again

#### Scenario: A message is edited after the upgrade
- **WHEN** Teams reports a new revision of a saved message
- **THEN** the same record holds the new revision, and a star or read choice on that message stays

#### Scenario: Disconnect Teams and keep Outlook Mail
- **WHEN** the user disconnects Teams with Delete for a Microsoft account whose Outlook Mail stays connected
- **THEN** the Teams source account and its records are removed and the Outlook Mail account and its records are unchanged

#### Scenario: Account mode
- **WHEN** the account mode is Personal and the only Microsoft account is a work account
- **THEN** no Teams conversation is listed in Inbox, People or Search

#### Scenario: A newer profile
- **WHEN** a profile that a later version migrated is opened by a version before this change
- **THEN** that version refuses the profile as it refuses every newer profile
