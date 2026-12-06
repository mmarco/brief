# source-disconnect-retention Specification

## Purpose
Let users stop a source from syncing independently of whether its imported data remains in Brief, with explicit disclosure of saved-chat copies.

## Requirements

### Requirement: Disconnect offers an explicit retention choice

Settings SHALL identify the source/account and offer a “Delete imported data from Brief” toggle when disconnecting. The toggle SHALL start off for each operation. Cancel SHALL change neither connection nor data. Deletion confirmation SHALL explain that original source data is untouched and all retained source versions and Ask evidence in the chosen scope are erased on Delete, while generated questions/answers remain and affected citations show Deleted from Brief.

#### Scenario: Default keep choice

- **WHEN** a user opens Disconnect for a source
- **THEN** deletion is off and confirmation explains that syncing stops while imported data stays available

#### Scenario: Delete choice and cancellation

- **WHEN** the user enables deletion and then cancels
- **THEN** neither data nor connection state changes and the next dialog starts with deletion off

### Requirement: Connection state is independent of retained data and permissions
Both disconnect modes SHALL durably disable acquisition for the selected source/account before reporting completion. Restart, retained checkpoints, existing data, and available OS permissions SHALL NOT reconnect it. Disconnect SHALL work without source access or network connectivity and SHALL leave original stores and macOS grants unchanged.

#### Scenario: Keep data through restart
- **WHEN** the user disconnects with deletion off and restarts Brief
- **THEN** imported records, search entries and user relations remain available, Settings shows disconnected with retained data, and no acquisition resumes until explicit reconnect

#### Scenario: Access unavailable
- **WHEN** the source is offline or permission-denied and the user disconnects
- **THEN** local disconnection and the selected retention action can complete without acquiring access, and failures to revoke remote access are distinguished from local cleanup failures

### Requirement: Deletion is scoped and recoverable

Delete mode SHALL remove the selected source/account's imported records, search text/vectors, all retained versions, source-bearing Ask evidence/replay text and associated record relations; generated questions and answers SHALL remain as specified below. Other accounts and sources SHALL survive, including shared Contacts with independent provenance. Settings SHALL also offer deletion of previously retained data while disconnected. Original applications SHALL never be modified.

#### Scenario: Delete one account

- **WHEN** the user confirms deletion for one account with records linked to shared Contacts
- **THEN** its imported records and derived search entries are removed, other accounts remain intact, and shared contact identity is not incorrectly merged or lost

#### Scenario: Delete retained data later

- **WHEN** a disconnected source has retained data and the user confirms its Settings deletion action
- **THEN** the same scope and saved-chat notice apply without reconnecting or contacting the source

#### Scenario: Work races with deletion

- **WHEN** ingestion or embedding was running when deletion began
- **THEN** late work cannot restore deleted data or publish stale results after completion

#### Scenario: Crash or failed cleanup

- **WHEN** Brief crashes or cleanup fails after accepting deletion
- **THEN** acquisition remains disabled, affected imported data is excluded from retrieval while cleanup is pending, Settings reports pending/failed cleanup with retry, and restart resumes cleanup without claiming premature success

### Requirement: Saved chats retain independent source copies

Saved questions, generated answers and branch history SHALL survive Keep and Delete. Source evidence SHALL be owned by retained source versions rather than independent chat body copies. Keep SHALL preserve those versions and evidence references; account Delete SHALL purge every version and source-bearing tool-result representation in scope across all chats and branches, including legacy evidence of that account. Citations SHALL show Deleted from Brief without readable source content after acceptance. Before Delete, Settings SHALL state: "All retained source versions and Ask source evidence in this scope will be deleted. Saved questions and answers remain; citations will show Deleted from Brief." Deleting a chat SHALL remove its evidence associations without deleting source records or versions needed by other chats or Search.

#### Scenario: Continue a chat after deleting imported data

- **WHEN** a user deletes an account's imported data and reopens an Ask chat that referenced it
- **THEN** generated answers remain unchanged, affected citations show Deleted from Brief, and source text cannot be inspected or replayed from another retained representation

#### Scenario: Keep then delete retained data

- **WHEN** an account is disconnected with Keep and its data is later deleted through Settings
- **THEN** Keep first leaves its versions available locally, while the later Delete purges them and associated Ask evidence without reconnecting

#### Scenario: Delete one chat

- **WHEN** two chats reference the same retained source version and one chat is deleted
- **THEN** only its associations disappear and the other chat and searchable source version remain usable

#### Scenario: Copies are not a new search corpus

- **WHEN** Search or a new Ask reads retained source records after an account's data is deleted from Brief
- **THEN** neither old citation associations nor tool activity can return that purged evidence; unpurged source records remain governed by normal retrieval eligibility

### Requirement: Retention does not change privacy routing

Retained records and source-version evidence SHALL keep their stored privacy context and follow the application's routing policy: Ask sends them only to the backend the user chose, with the no-key downgrade as its one exception. Disconnect and deletion SHALL NOT authorize a new upload or change where existing chat history is sent.

#### Scenario: Context preserved

- **WHEN** retained personal, work or ambiguous text, or its version-bound evidence, is used after a Disconnect
- **THEN** its stored context is unchanged and it reaches only the Ask backend the user chose, exactly as before the Disconnect

### Requirement: Reconnect preserves identity and reports search readiness
Explicit reconnect SHALL reconcile retained records without duplicates; after deletion it SHALL start a fresh import without treating a deleted corpus as already complete. Search SHALL distinguish no matches from indexing or unavailable retrieval.

#### Scenario: Reconnect after keeping data
- **WHEN** the user reconnects the same account with retained records
- **THEN** stable identities and relations survive and updates replay idempotently, recovering an expired checkpoint through a scoped rescan

#### Scenario: Reconnect after deletion
- **WHEN** the user reconnects after cleanup completes
- **THEN** acquisition starts fresh and search reports indexing until ready, without resurrecting old chat pointers as live records

#### Scenario: Semantic search unavailable
- **WHEN** retained data exists but the local embedding model is unavailable
- **THEN** keyword search remains usable when its index is ready and semantic unavailability is not reported as source disconnection or data deletion

### Requirement: Group Disconnect is accepted atomically
Brief SHALL accept a Disconnect of the sources sharing one Google account's credential as one durable operation. The operation's scope SHALL be that Google account's Gmail, Google Calendar, Google Contacts and Google Drive source accounts, whichever of them exist. All selected accounts SHALL become disabled, with the requested retention work recorded, together or not at all. External cancellation and release of that account's credential SHALL occur only after that acceptance succeeds. Accounts outside the selected scope, including every other Google account's source accounts and credential, SHALL remain unchanged.

#### Scenario: Interruption before acceptance completes
- **WHEN** an error or process interruption occurs while accepting a Google group Disconnect before its durable commit
- **THEN** no member is left partially disconnected and no cancellation or credential release has occurred

#### Scenario: Interruption after acceptance
- **WHEN** Brief stops after committing a Google group Disconnect but before cancelling runs or releasing credentials
- **THEN** every selected account remains disabled on restart, and Brief resumes the recorded keep or delete operation for that Google account's entire group
- **AND** the release on restart removes only that Google account's credential

#### Scenario: Other Google accounts during a group Disconnect
- **WHEN** a group Disconnect of `me@work.com` is accepted, replayed after a restart, or left pending after a failed file cleanup
- **THEN** `me@gmail.com`'s source accounts stay enabled at their generations, its scheduled checks keep running, and its credential is never released

#### Scenario: Invalid target in a group
- **WHEN** the requested group or account scope is invalid, or names a Google account Brief does not hold
- **THEN** Brief rejects the request without disabling any account or changing any credential

### Requirement: WhatsApp composer recovery follows account retention

Disconnect SHALL fence new WhatsApp verification, send and group-chat creation at acceptance, stop or settle every actual account helper owner, and keep private post-dispatch uncertainty truthful. Keep and helper-store replacement SHALL preserve noncredential operation receipts and required verified provider facts before releasing the old helper store; a local mirror/quiescence failure SHALL remain pending without activating the account. Session keys SHALL never be copied. Disconnected retained drafts, immutable attempts, partial results and leased private files SHALL remain readable without network calls. Delete SHALL remove account-owned attempts, authorizations, recipient proofs, upload facts, receipts and private file leases/copies even after origin drafts were discarded. Late work SHALL not restore deleted records, attempts, catalog entries or bytes. Generated Ask answers, independent user exports and other accounts SHALL survive; source evidence and retained versions of the deleted account SHALL follow source-record-lifecycle.

#### Scenario: Keep preserves helper-only receipt

- **WHEN** Keep is accepted after the helper durably acknowledged a send but before Brief received its response
- **THEN** the exact noncredential evidence is retained before store deletion, and the outcome remains accessible offline without another send

#### Scenario: Mirror failure leaves release pending

- **WHEN** local receipt preservation or actual helper quiescence fails
- **THEN** acquisition remains disabled and release is visibly pending/retryable, without claiming completion or deleting the last required recovery evidence

#### Scenario: Delete after draft discard

- **WHEN** a draft was discarded but its WhatsApp attempt and file lease survive, and the user deletes the account's data
- **THEN** account-owned private work and bytes are removed after quiescence while unrelated accounts and generated Ask answers survive, with affected source evidence purged

### Requirement: Local release is recoverable in both retention modes
Brief SHALL retain the accepted operation's identity, scope and keep/delete choice until all required local stages finish. Local quiesce or release failure SHALL leave the operation pending and acquisition disabled. Restart and explicit retry SHALL resume the same operation without widening its scope or changing its retention choice. This requirement SHALL also apply when a source has a credential or local state but no imported account. Successful local stages SHALL be safe to repeat after a crash before their completion is recorded; remote revocation SHALL remain best effort and SHALL NOT gate local completion.

#### Scenario: Keep release fails and restart retries
- **WHEN** the user chooses keep, local credential removal fails, and Brief restarts
- **THEN** Brief retries disconnection, retained Content and saved chats remain available, and no record, file copy or checkpoint deletion is performed

#### Scenario: Delete release fails
- **WHEN** local release fails after a delete operation is accepted
- **THEN** the selected accounts remain disabled and their imported data remains excluded from retrieval while deletion is pending, and retry can complete the original deletion

#### Scenario: Source has no imported account
- **WHEN** Disconnect is accepted for a source with stored local credentials but no imported account and credential removal fails
- **THEN** pending local release survives restart and can be retried without inventing or enabling a source account

#### Scenario: Repeated retry or interruption after a side effect
- **WHEN** Retry is clicked repeatedly or Brief stops after a local stage succeeds but before its completion is recorded
- **THEN** the operation resumes idempotently with one active execution per conflicting scope, missing local files count as already removed, and no unrelated data is affected

### Requirement: Retention failures are isolated from unrelated source startup
Failure of a retention operation SHALL NOT prevent another independent operation from replaying or an unrelated enabled source from resuming and receiving scheduled checks. The failed operation SHALL remain pending with a safe, actionable status. Unexpected replay failures SHALL be reported rather than left as an unhandled startup rejection. A failure to read or persist the shared database SHALL NOT be represented as successful cleanup or used to bypass acquisition fences.

#### Scenario: One source fails during boot replay
- **WHEN** Gmail local release fails during boot while an independent source has pending deletion and another source is enabled
- **THEN** the independent deletion is attempted, the enabled source can resume scheduled acquisition, and the Google operation remains disabled and visibly pending

#### Scenario: Source access is unavailable
- **WHEN** a pending Disconnect is retried while offline or without source-store permission
- **THEN** retry does not request new source access and completes local work when possible, or reports the local failure without blocking unrelated sources

### Requirement: Pending operations have safe retry and reconnect behavior
Settings SHALL distinguish pending disconnection with retained data from pending deletion, and SHALL offer Retry for either even when there are no imported records. Retry SHALL identify the saved operation, never supply a new retention choice or default to deletion. Brief SHALL refuse conflicting Connect, Reimport or scope-changing retention requests while an operation remains pending, including Google sibling sign-in that could replace credentials still awaiting release. Independent accounts SHALL remain usable when they do not share pending local release effects. Saved chats and privacy contexts SHALL retain their existing behavior.

#### Scenario: Retry a keep operation in Settings
- **WHEN** Settings displays a pending keep operation and the user selects Retry
- **THEN** it reports that disconnection is unfinished and data is kept, retries that exact operation, and never presents that retry as deletion

#### Scenario: Reconnect races with release
- **WHEN** Connect or Reimport would replace credentials or activate accounts still covered by a pending operation
- **THEN** Brief refuses it with guidance to finish the pending operation and stale release work cannot remove a later successful connection's credential

#### Scenario: Selected Apple account has pending work
- **WHEN** Disconnect targets one Apple account while a sibling remains enabled
- **THEN** the saved target never expands to the sibling, and after required store-wide quiescence the sibling can resume when it is independent of the failed local stage

#### Scenario: Completed or unknown retry identity
- **WHEN** a retry refers to an already completed or unknown operation
- **THEN** it performs no new disconnection or deletion and returns a clear completed or unavailable result

### Requirement: Drive retention excludes transient previews

A Google group Disconnect SHALL stop Drive acquisition, online search and explicit file reads for that account at durable acceptance and invalidate active previews. Keep SHALL preserve imported metadata, explicitly read sanitized text and their source-owned versions under existing lifecycle eligibility. Delete SHALL purge that account's metadata, read text, versions, saved source evidence and derived index data, preserving generated answers with Deleted from Brief citations. Neither choice SHALL persist original files or preview bytes.

#### Scenario: Disconnect while preview is open

- **WHEN** a Google account is disconnected while a Drive preview is open
- **THEN** its preview is invalidated, remote search stops, and the chosen keep or delete operation applies to that account's metadata without changing other Google accounts
- **AND** any explicitly read sanitized text and its evidence versions follow the same retention choice without retaining the preview or original binary

#### Scenario: Keep explicitly read text across restart

- **WHEN** a user keeps a Drive account whose files have explicitly read sanitized text and cited source versions, then restarts Brief
- **THEN** that text and the exact cited versions remain held under their existing lifecycle eligibility, while acquisition, online search and new provider file reads remain stopped
- **AND** neither the disconnect nor restart acquires missing text or files

#### Scenario: Access lost remains restricted after Keep

- **WHEN** a kept Drive file was confirmed Access lost before Disconnect
- **THEN** its exact existing evidence remains inspectable with Access lost, but Search, Ask tools and later model tool replay remain unable to use that evidence
- **AND** Keep does not relabel the file Deleted at source or restore access

#### Scenario: Delete removes every read-text version

- **WHEN** a user deletes an account holding multiple Drive text versions used in several Ask branches
- **THEN** access is fenced at durable acceptance and cleanup purges every owned text version, representation and source-bearing replay segment
- **AND** generated questions and answers remain unchanged, affected citations show Deleted from Brief without a readable source fallback, and sibling accounts remain unaffected

#### Scenario: Failed disconnect cleanup remains truthful

- **WHEN** account cleanup or session release fails after durable Keep or Delete acceptance
- **THEN** Brief reports the pending or failed operation and retries that exact retention choice without re-enabling provider reads or changing another account
- **AND** an offline request, expired login, failed release or disconnect alone establishes neither source deletion nor file-level access loss

### Requirement: Microsoft account group Disconnect
Brief SHALL accept a Disconnect of the sources sharing one Microsoft account's credential as one durable operation. In this release that is Outlook Mail; later Microsoft sources of the same account SHALL join the same scope.
- **Scope:** the operation's scope SHALL be that Microsoft account's Microsoft source accounts, whichever of them exist.
- **Acceptance:** all selected accounts SHALL become disabled, with the requested retention work recorded, together or not at all.
- **After acceptance:** cancellation of that account's runs and release of its credential SHALL occur only after acceptance succeeds.
- **Isolation:** every other Microsoft account, and every source account outside the scope, SHALL remain unchanged.
- **Pending:** a pending operation SHALL fence only its own Microsoft account. While it is pending, that account's Connect and Reconnect SHALL be refused, and other Microsoft accounts SHALL stay usable.

#### Scenario: Interrupted acceptance
- **WHEN** an error or process interruption occurs while accepting a Microsoft account Disconnect before its durable commit
- **THEN** no member is left partially disconnected and no cancellation or credential release has happened

#### Scenario: One of two Microsoft accounts
- **WHEN** a Disconnect of `me@contoso.com` is accepted, replayed after a restart, or left pending after a failed file cleanup
- **THEN** `me@outlook.com`'s Outlook Mail stays enabled at its generation, keeps its credential and keeps importing

#### Scenario: Unknown account
- **WHEN** the requested scope names a Microsoft account Brief does not hold
- **THEN** Brief rejects the request without disabling any account or changing any credential
