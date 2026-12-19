# whatsapp-sending Specification

## Purpose

Let the user deliberately send WhatsApp text and files, prepare native quotes and mentions, and start direct or group chats through Brief's linked account, with durable and honest outcomes across interruption.

## Requirements

### Requirement: WhatsApp writes require an explicit scoped composer action

Brief SHALL allow explicit Send in an enabled, linked WhatsApp account for existing direct/group chats and a verified new direct-chat target. Create group SHALL authorize only ordinary group-chat creation with the displayed name and initial members; sending its first message SHALL require a separate Send action. Every action SHALL bind the current saved revision, account and exact target. A reaction under message-reactions is the one WhatsApp write that starts outside a composer: it SHALL require its own explicit choice of an emoji for a message, and SHALL bind the account, the exact target message and the emoji, with no draft and no revision. Navigation, Reply, draft restoration, typing, staging files, startup and status checks SHALL NOT authorize sending, group creation or a reaction. Context SHALL NOT route or gate this behavior. Unsupported sources and Slack targets SHALL retain their existing scope. Acquisition and model/MCP tools SHALL remain read-only.

#### Scenario: Create then compose

- **WHEN** the user selects members, names a group chat and clicks Create group
- **THEN** Brief creates only that group chat, displays its verified result and member failures, and leaves any first message unsent until a separate Send

#### Scenario: Disabled or lost-link account

- **WHEN** a draft belongs to a disconnected, deleting, unavailable or link-lost account
- **THEN** Brief reports the actual state, preserves permitted local work, and performs no send or creation

#### Scenario: Reaction without a draft

- **WHEN** the user chooses an emoji for a held WhatsApp message while that chat has an unsent draft
- **THEN** Brief sends only the reaction, and the draft, its revision and its staged files do not change and are not sent

### Requirement: New recipients are verified explicitly and bound by identity

Suggestions SHALL use local identities and current verified Contact labels with truthful phone/handle fallbacks. A selected Contact with multiple usable identities SHALL require choosing one. A new phone number SHALL be normalized using the existing phone policy, and an explicit Continue action SHALL check WhatsApp registration for only the selected number through the chosen account. The verified number and target SHALL be shown before Send or group creation. Unknown, unavailable or inconclusive verification SHALL not become a sendable recipient. Verified equivalent phone/LID aliases SHALL be accepted only with account-owned evidence; conflicting identities SHALL require review. A direct chat already held under that identity SHALL be reused while preserving the draft. Creating a new group chat SHALL not silently reuse a different group with the same name or members. Selecting a recipient or receiving a display name SHALL not approve a Contact name or change Known status or attention.

#### Scenario: New number

- **WHEN** the user enters a valid phone number and clicks Continue
- **THEN** only that number is checked, the confirmed target is displayed before sending, and no message is sent

#### Scenario: Conflicting verification

- **WHEN** a result belongs to a previous account/revision or conflicts with the selected identity
- **THEN** it cannot authorize the current draft and Brief requires fresh review without guessing another recipient

#### Scenario: Existing direct chat

- **WHEN** the verified recipient already has a held direct chat in the selected account
- **THEN** Brief opens that chat with the unsent text and files preserved rather than creating a duplicate destination

### Requirement: Text quotes and mentions serialize deterministically

Before Send, Brief SHALL show the exact text, selected person mentions and any removable quoted-reply target. Every WhatsApp composer SHALL show them in the composer itself, without a separate preview. Text SHALL preserve Unicode, newlines and literal control-like strings. Only selected WhatsApp identities SHALL become native person mentions; typed lookalikes SHALL remain literal. Quote preparation SHALL resolve the exact live held message in the same account and chat, including its native sender identity, and SHALL never substitute a similarly named, cross-account or deleted message. Missing/deleted quote targets SHALL block quoted sending until the user explicitly removes or replaces the quote. The text SHALL be sent once as its own message, followed by attachments in displayed order. The quote SHALL apply to the text message, or only the first attachment when no text exists. Mentions SHALL apply to the text message, not be silently copied into attachment captions. No automatic link-preview fetch SHALL occur from drafted or sent text.

#### Scenario: Native quote and literal mention

- **WHEN** a draft quotes a held message, selects one person mention and contains literal `@someone` and Unicode separators
- **THEN** the sent text retains the exact characters, only the selected identity is mentioned, and the quote identifies the exact held source message

#### Scenario: Quote target deleted before dispatch

- **WHEN** the quoted message becomes a tombstone before its send is dispatched
- **THEN** no erased quote text is transmitted and Brief requires removing or replacing the quote

#### Scenario: File-only reply

- **WHEN** a quoted reply contains two files and no text
- **THEN** only the first file message quotes the selected target, and both files retain their displayed order

### Requirement: Attachments freeze verified bytes and presentation

Each sent attachment SHALL bind its staged file ID, byte digest, size, safe display filename, MIME type, order and intended presentation. Only ready, verified account-owned copies SHALL be eligible. Missing originals after staging SHALL not invalidate a ready copy; changed, missing, foreign or symbolic-link replacements of private copies SHALL block dispatch. The original file SHALL remain unchanged. Supported image/video/audio bytes SHALL use native media presentation and other files SHALL use documents; required document fallback SHALL be visible before authorization. No automatic transcoding SHALL change bytes. A batch SHALL contain at most 20 files, each at most 100 MiB. Unsupported text, filename, media or group-field values SHALL fail validation before dispatch rather than be truncated or silently transformed. Renderer IPC SHALL carry opaque stored IDs, never file paths or raw bytes.

#### Scenario: Stable staged bytes

- **WHEN** the original is edited after staging or the draft is edited after Send acceptance
- **THEN** the accepted attempt retains its original verified private bytes, filename and presentation

#### Scenario: Limits and fallback

- **WHEN** a file exceeds 100 MiB, the draft exceeds 20 files, or its image format cannot be sent natively without conversion
- **THEN** invalid limits block sending, and a valid document fallback is shown before Send without transcoding

#### Scenario: Send files directly from New message
- **WHEN** the composer shows ready, verified files and the user presses Send for a valid target
- **THEN** Brief sends the saved text and files in the displayed order from that action
- **AND** it checks the saved revision and exact file presentation before dispatch

### Requirement: Accepted attempts and dispatch authorizations are immutable

Send SHALL save the current draft revision and atomically accept a private immutable batch with one operation per resulting native message and a durable authorization for each dispatch. Create group SHALL accept a separate immutable operation. Identity, payload and file bindings SHALL be checked again before the corresponding external side effect. Repeated acceptance of the same draft revision/action SHALL return the same accepted work. Replaying an operation or authorization SHALL not perform a second dispatch; a changed payload under an existing identity SHALL be refused. Later edits SHALL remain separate and shall not be consumed by an earlier result. Private attempt state SHALL survive origin-draft discard and remain accessible through account-scoped recovery controls.

#### Scenario: Duplicate clicks and edited draft

- **WHEN** Send is clicked twice for one revision and the user then writes newer text
- **THEN** one batch is accepted and its completion does not erase or transmit the newer revision

#### Scenario: Attempt outlives its draft

- **WHEN** the user discards the origin draft after a message was dispatched
- **THEN** its outcome and required file evidence remain available without recreating the discarded draft

### Requirement: Acknowledgement and publication have distinct outcomes

Sent SHALL require a verified WhatsApp server acknowledgement bound to the operation and native message ID; it SHALL not claim recipient delivery or reading. The helper SHALL durably retain acknowledgement evidence before reporting success. Local-history or publication failure after acknowledgement SHALL show Sent with synchronization pending and SHALL never become a retryable send failure. Normal outgoing source records SHALL be published only from verified provider facts through current source identity, fidelity, tombstone and ingestion rules. A later acquisition of the same native message SHALL update/confirm the same record. No optimistic draft, attempt, uploaded file or private receipt body SHALL become Content, Search or Ask evidence. Indexing/unavailable retrieval SHALL remain truthful and shall not block draft or delivery-status reads.

#### Scenario: Acknowledgement response lost

- **WHEN** the helper saved an acknowledgement but Brief exits before receiving it
- **THEN** recovery restores Sent from the exact durable receipt without another send

#### Scenario: Publication fails

- **WHEN** WhatsApp acknowledges a file message but local source publication fails
- **THEN** the operation remains Sent/synchronizing and publication can recover without uploading or sending again

### Requirement: Uncertainty never authorizes automatic repetition

Brief SHALL distinguish waiting/not attempted, uploading, sending, Sent, failed before message dispatch, and outcome uncertain. An upload alone SHALL never count as Sent. Failure SHALL be considered safe to retry only with durable proof that message/group creation dispatch did not begin. An interrupted or unproven dispatch SHALL remain uncertain. Check result SHALL inspect exact operation/receipt/native identity evidence without sending, creating, adding members or replaying the helper's automatic retry wrapper. Matching text, times, names or participant sets and absence from partial history SHALL not prove success or non-delivery. A renewed write SHALL require a new explicit authorization; if the old outcome remains uncertain, a separate confirmation SHALL explain duplicate risk. Exactly-once delivery SHALL not be promised.

#### Scenario: Crash after transmission

- **WHEN** the worker exits after transmission began but before any acknowledgement was durably captured
- **THEN** the operation becomes uncertain and restart or Check result performs no repeated write

#### Scenario: Similar message or group

- **WHEN** history contains matching text or a group has the requested name and members without exact creation evidence
- **THEN** Brief does not claim the uncertain operation succeeded and does not automatically repeat it

### Requirement: Partial batches resume only through explicit action

A batch SHALL process the displayed order and stop on failure, uncertainty or cancellation. Every completed part SHALL retain its own outcome. Sent parts SHALL never be included in retry or Send remaining. An unresolved uncertain part SHALL block later parts until resolved or separately confirmed by the user. Restart SHALL reconcile evidence but SHALL not resume unfinished writes. Cancellation SHALL stop undispatched remaining work and SHALL not claim to undo an active or acknowledged side effect. File leases SHALL remain while any draft or recoverable operation needs their bytes and SHALL be released only through verified owned-file cleanup.

#### Scenario: Third attachment fails

- **WHEN** two files are acknowledged and the third fails before message dispatch
- **THEN** the first two remain Sent and an explicit retry/Send remaining processes only eligible unsent parts

#### Scenario: Cancellation and restart

- **WHEN** cancellation races with an active send and Brief later restarts
- **THEN** the active outcome is retained or uncertain, remaining items are not sent, and required private copies remain recoverable

### Requirement: Group creation preserves exact results and uncertainty

Group-chat creation SHALL record a durable result containing the actual group identity and participant outcomes before presenting success. Partial member failures SHALL remain visible and SHALL not cause automatic recreation, invitation or membership repair. If exact creation evidence is unavailable after interruption, the operation SHALL remain uncertain; a user may explicitly bind it to a selected verified existing group after review, or separately confirm a new creation with duplicate-risk disclosure. Neither action SHALL send the first message. Ordinary group-chat creation SHALL not create a Contact Group, community or broadcast destination.

#### Scenario: Participant restriction

- **WHEN** WhatsApp creates the group but refuses one selected member
- **THEN** Brief opens the actual group, reports that member's failure and performs no automatic invitation or second creation

#### Scenario: User resolves uncertain creation

- **WHEN** the user reviews an uncertain operation and explicitly selects a verified existing group as its destination
- **THEN** that choice is recorded as user resolution rather than inferred creation success, and composing remains unsent

### Requirement: Outbound work respects process and account ownership

Heavy validation, uploads, helper execution, status recovery and source publication SHALL run in the existing backfill process. Trusted main-process authorization SHALL fence account, connection generation, helper-store epoch, recipient/quote identity and revision. Display reads SHALL use the shared readonly foreground/background lanes. Mutating helper operations SHALL serialize per account with sync, history, expired-media retry and unlink; an active turn SHALL settle before another takes ownership. Explicit actions SHALL receive the next available turn with bounded fairness for acquisition. Independent accounts SHALL continue independently, and verified lock-free media downloads SHALL retain their separate path. Queued cancellations, stalls and worker replacement SHALL not release store ownership before the actual helper is stopped or settled.

#### Scenario: Sync and two accounts

- **WHEN** one account has an active sync and a queued Send while another sends
- **THEN** the first Send waits visibly for its safe turn, the second account progresses independently, and acquisition is not starved by repeated user actions

#### Scenario: Helper outlives worker

- **WHEN** a worker is retired while its helper still owns a store
- **THEN** no replacement operation or store deletion races that helper and pending work stays visible until ownership is safely settled

### Requirement: Startup and lifecycle recovery are bounded and private

Startup SHALL reconcile only operations held at the launch recovery cutoff, in batches of at most 50, without blocking application startup or dispatching writes. Automatic network status checks SHALL be limited to four per account per launch; further checks SHALL be explicit. Keep and store replacement SHALL quiesce helper ownership and mirror noncredential receipts and necessary verified provider facts before removing the old helper store. Mirror/quiescence failure SHALL leave release pending and acquisition disabled. Session keys SHALL never be copied. Delete SHALL fence all publication and remove account-owned attempts, authorizations, recipient proofs, upload facts and file leases/copies after quiescence. Unresolved evidence SHALL not be automatically compacted away. Other accounts and user exports SHALL retain their existing lifecycle. Saved Ask sessions SHALL remain. Keep SHALL retain saved Ask source evidence; Delete from Brief and account Delete SHALL purge the affected source evidence (source-record-lifecycle), while generated questions and answers remain and their citations show Deleted from Brief.

#### Scenario: Keep before store removal

- **WHEN** Keep is chosen after an acknowledgement exists only in the helper mirror
- **THEN** its noncredential recovery evidence is retained before store removal, and disconnected displays require no provider access

#### Scenario: Delete races with a receipt

- **WHEN** a late acknowledgement arrives after Delete acceptance
- **THEN** no attempt, source record or private copy is republished and unrelated accounts and saved Ask sessions survive, with that account's source evidence purged

### Requirement: Sending has isolated acceptance evidence

Tests SHALL exercise the real worker/helper boundary through the WhatsApp fixture and count each external send/create/upload operation. Interruption tests SHALL use owned isolated stores and profiles and prove no automatic repeat of uncertain or acknowledged writes. Real-account acceptance SHALL use the stable dev bundle through the supported launcher, an isolated profile and specifically approved recipients, files and group members. Acceptance SHALL include direct text/quote/mention, staged files, partial outcomes, new-number resolution, group creation and interruption/status recovery. The three repository gates and mandatory Ask tool-surface audit SHALL be recorded before merge; model checks SHALL run if that audit changes the tool-facing surface. Logs SHALL contain safe codes, counts and timings, not message bodies, counterpart identifiers, private paths, session keys or media bytes.

#### Scenario: Fixture cannot mask recovery writes

- **WHEN** a fixture send or creation is interrupted and status/recovery is exercised repeatedly
- **THEN** operation counters prove that no automatic second send/create occurred and each confirmed native message is published once

#### Scenario: Real-mode acceptance

- **WHEN** an approved real-account acceptance run is performed
- **THEN** only the approved actions occur, the real Brief profile is unchanged, and the shared bundle identity remains unchanged

### Requirement: Group preparation creates nothing until its explicit Create

Reviewing, editing, cancelling or discarding group preparation SHALL make no WhatsApp request. Only the explicit Create group action SHALL create a group, and only with the reviewed title and member identities. A member that is removed, unverified or no longer valid at Create SHALL stop creation for review rather than create a group with a changed member set. Cancelling SHALL leave no attempt that can create the group later.

#### Scenario: Cancel before Create

- **WHEN** the user reviews a new group's title and members and cancels or discards the preparation
- **THEN** no group is created, no message is sent, and no retained attempt can create it later

#### Scenario: Member invalid at Create

- **WHEN** a reviewed member's verified identity is no longer valid when the user chooses Create group
- **THEN** creation is refused before any request, the preparation asks for review, and nothing is sent

### Requirement: A sent WhatsApp draft is completed

When every part of a WhatsApp send has the verified server acknowledgement, Brief SHALL complete the draft of that send and the composer SHALL release it, as for Slack and iMessage. The composer SHALL NOT keep the sent text with an active Send control. A draft with a part that is failed, uncertain, waiting or cancelled SHALL stay. Completion SHALL NOT depend on publication into the source tables. After the draft is released, the send's status SHALL show under the sent message in its conversation (see chat-conversations "Sent messages show their delivery state"), and no composer SHALL show a send-status panel. A draft that the user changed after the send SHALL stay. A sent group creation alone SHALL NOT complete the draft, because the same draft then sends the message.

#### Scenario: Text sent
- **WHEN** WhatsApp acknowledges a text send
- **THEN** the draft is removed, the composer is empty and the sent message shows Sent in the conversation

#### Scenario: Uncertain part
- **WHEN** a part of a send is uncertain
- **THEN** the draft stays and the part shows Not confirmed with Check and Send again under the sent message

#### Scenario: Draft changed after the send
- **WHEN** the user saves a newer revision of the draft before the acknowledgement arrives
- **THEN** the newer draft stays

#### Scenario: Conversation reopened after a completed send
- **WHEN** the user opens a WhatsApp conversation that has a completed send and no draft
- **THEN** the conversation shows that send's state under its sent message and no send of another conversation

### Requirement: Single dispatch in the existing session

Brief SHALL use WA-JS exclusively in the existing leased WhatsApp session. Brief SHALL send text, quoted replies, explicit mentions and approved files only after checking the exact recipient and authorization. No other browser or alternate writer is permitted.

#### Scenario: Confirmation is missing
- **WHEN** a dispatched operation loses its response
- **THEN** Brief reports uncertainty and checks provider state without issuing a second write

#### Scenario: Target mismatch
- **WHEN** the page identity or recipient differs from the authorized request
- **THEN** Brief refuses before sending anything
