# imessage-sending Specification

## Purpose

Let the user send reviewed text and files through Messages from Brief, with explicit iMessage or SMS/MMS routing, durable partial outcomes and a truthful native-reply handoff.

## Requirements

### Requirement: Sending requires explicit current saved preparation

Brief SHALL allow explicit Send or Cmd/Ctrl+Enter from eligible iMessage New message, conversation and Inbox draft composers. It SHALL save the current revision before authorizing immutable text, target, service and ordered file parts. Ordinary Enter SHALL insert a newline; input-method composition SHALL not trigger sending. Repeated acceptance of the same account/draft/revision SHALL return the same operation without another dispatch. If preparation changes while Brief saves or validates it, the changed revision SHALL require a new Send action. Mounting, typing, navigation, Reply, import, reconnect and relaunch SHALL never authorize sending. Personal, work and ambiguous contexts SHALL use the same sending rules.

#### Scenario: Duplicate Send while saving

- **WHEN** the user activates Send twice for the same saved draft revision
- **THEN** exactly one reviewed batch is accepted and each of its parts can be dispatched at most once under that authorization

#### Scenario: New edits during validation

- **WHEN** a draft changes after Send begins asynchronous validation
- **THEN** the changed revision is not sent under the old action and its text remains available for review

#### Scenario: Input-method composition

- **WHEN** Enter or modified Enter occurs during input-method composition
- **THEN** it does not dispatch a message

### Requirement: Destinations and services remain exact and visible

Existing direct and group sends SHALL use the selected account's native conversation identity and known service. The conversation and iMessage or SMS/MMS label SHALL remain visible before sending and in every later status of that send. Each such place SHALL name the conversation by its held display name or exact normalized recipient, and SHALL show an internal conversation identifier only when nothing else identifies it. New direct recipients SHALL be chosen as one exact locally held Contact identity or explicitly entered phone/email; phone normalization SHALL show the exact normalized number before Send. New phone drafts SHALL require an explicit iMessage or SMS/MMS choice, and email drafts SHALL require iMessage. Unknown/changed service, ambiguous destinations and new multi-recipient groups SHALL not send. Typing SHALL not perform a remote registration lookup, create a Contact, approve a name or create a native chat. Messages SHALL remain responsible for its actual sender identity and carrier capabilities; Brief SHALL not promise an outgoing number, automatic service fallback, MMS compatibility or recipient delivery.

#### Scenario: Multiple numbers on one Contact

- **WHEN** a Contact has two usable phone identities
- **THEN** the user selects one exact identity, which is displayed and bound to the saved send preparation

#### Scenario: New SMS recipient

- **WHEN** the user enters a phone, reviews its normalized form and chooses SMS/MMS
- **THEN** Send uses that exact recipient and service without silently trying iMessage first

#### Scenario: Email selected for SMS

- **WHEN** a new recipient is an email address and SMS/MMS is selected
- **THEN** sending is refused until the preparation is changed to iMessage or a valid phone recipient

#### Scenario: Existing group service changes

- **WHEN** the live target no longer matches the reviewed conversation or service
- **THEN** dispatch stops and Brief requests review instead of choosing a similar group or another service

#### Scenario: Status after Send names the conversation

- **WHEN** a send to a named group or a held direct conversation is accepted, uncertain or partly sent
- **THEN** Brief opens that conversation, which names it as the composer did, not by its internal identifier, and the state under the sent message shows the service, or Unknown when it is not known

### Requirement: Only the current live Messages store can send

Production sending SHALL require the enabled, nonremoving source account to match this user's current canonical live Messages store and its generation. A copied, custom, unavailable or replaced source store SHALL remain readable when existing rules permit, but SHALL not authorize writes to the live Messages app. A fixture account SHALL dispatch only to its test stub. Store/account validity SHALL be rechecked after asynchronous work and immediately before each part. Retained disconnected accounts SHALL preserve readable preparation without sending.

#### Scenario: Copied store has the same row numbers

- **WHEN** a custom Messages database contains chat row numbers also present in the user's live store
- **THEN** Brief refuses production sending from the custom account rather than sending to the live store's rows

#### Scenario: Disconnect during file inspection

- **WHEN** the account becomes disconnected or removing while a file is being inspected
- **THEN** no new dispatch is authorized by the stale inspection result

### Requirement: Reviewed files remain private and independently recoverable

Outbound files SHALL use verified private chooser copies identified by stored IDs. Preparation SHALL allow at most 20 files, each at most 100 MiB. Brief SHALL display filename, size, order and readiness, and SHALL refuse missing, replaced, oversized, unready or foreign-owned bytes. Originals SHALL remain unchanged. Accepted operations SHALL retain the exact approved bytes independently of origin-draft discard. Renderer actions SHALL not supply filesystem paths, raw file bytes or arbitrary source/media upload authority. Carrier rejection SHALL remain an actual send outcome rather than a promise based on local size eligibility.

#### Scenario: Original disappears after staging

- **WHEN** the original file is removed after a verified private copy is ready
- **THEN** the reviewed copy remains sendable without reading another file at the old path

#### Scenario: Private copy replaced

- **WHEN** staged file contents or ownership differ from the accepted snapshot
- **THEN** the affected part is refused before dispatch and no substitute bytes are sent

#### Scenario: Draft discarded after acceptance

- **WHEN** the user discards a draft whose accepted operation still requires its staged file
- **THEN** the draft disappears but that operation retains its exact file and recovery controls

### Requirement: Multipart sends expose partial outcomes

A reviewed batch SHALL send its nonempty text first, followed by one operation for each selected file in displayed order. The conversation SHALL show each part as its own sent message with its own state, as Messages does; the composer SHALL NOT show a preview of the parts. Execution SHALL stop on a failed or uncertain part, lifecycle change or interruption. Acknowledged parts SHALL never be silently repeated. Remaining parts SHALL require explicit Send remaining, shown under the last sent part in the conversation, after interruption; cancellation SHALL stop only unstarted work. Completing a batch SHALL clear only the sent draft revision, preserving newer edits.

Send remaining SHALL authorize and dispatch only two kinds of part: parts never handed to the Messages helper, and parts Brief proved it stopped before handing them to the helper (Not sent). It SHALL leave accepted, in-history, uncertain, dispatching and cancelled parts untouched, and SHALL not wait on an uncertain earlier part. A part becomes uncertain once its request may have reached the helper, including a helper error reported after handoff. Such a part is repeated only through the separate duplicate-risk action.

#### Scenario: Text accepted and first file uncertain

- **WHEN** Messages accepts the text and the first file's outcome is unknown
- **THEN** later files are not sent, the text is not retried, and the UI shows each part's actual state

#### Scenario: Resume partial batch

- **WHEN** Brief restarts with acknowledged and unstarted parts in a batch
- **THEN** it restores those states without sending and an explicit Send remaining excludes acknowledged and uncertain parts

#### Scenario: Send remaining with mixed parts

- **WHEN** a batch holds an accepted text, an uncertain first photo and a never-attempted second photo, and the user chooses Send remaining
- **THEN** only the second photo is authorized and dispatched, once; the text and the first photo keep their states and authorizations, and nothing else is sent

#### Scenario: Send remaining includes a proven-unsent part

- **WHEN** a part showed Not sent because Brief's own check failed before handoff, and the user chooses Send remaining
- **THEN** that part is dispatched with new authority together with never-attempted parts, and no uncertain part is included

#### Scenario: Send a new Messages message with files
- **WHEN** the composer shows an eligible destination, selected service and ready file parts, and the user presses Send
- **THEN** Brief authorizes the saved batch from that action and processes the displayed parts in order

### Requirement: Acceptance and history observation are distinct

Brief SHALL distinguish Waiting/Not sent, Sending, Accepted by Messages, In message history, Delivery uncertain and cancelled work. A successful native acknowledgement without a message identity SHALL remain accepted awaiting history, not confirmed recipient delivery. Acknowledgement IDs SHALL be checked against the correct outgoing native account/conversation/service and frozen part before linking. Ambiguous recent-text matches SHALL not establish ownership of an attempt. Private preparation, acknowledgements and files SHALL remain excluded from Content, Search, Contacts, MCP results and Inbox Sent; only actual outgoing records acquired through the ordinary source path SHALL appear there, once per native identity.

#### Scenario: Successful file send without GUID

- **WHEN** the helper reports acceptance of a file operation without a native message ID
- **THEN** Brief shows Accepted by Messages without inventing a source record or claiming delivery

#### Scenario: Two matching outgoing texts

- **WHEN** recent outgoing messages have matching text/time and no unambiguous attempt identity
- **THEN** Brief does not attach an arbitrary message to the attempt, while ordinary acquisition can still list the real messages

#### Scenario: Confirmed native row acquired twice

- **WHEN** send-related observation and later ordinary acquisition encounter the same native GUID
- **THEN** one outgoing source record exists with actual native metadata and no private draft fields

### Requirement: Uncertain operations never resend automatically

Each dispatched part SHALL consume one durable authorization before handoff to the helper. An exit, timeout, malformed response, post-dispatch error or crash without a durable valid result SHALL leave uncertainty unless pre-dispatch nonexecution is proven. Restart recovery and Check SHALL perform bounded status reads only. Recovery SHALL inspect at most 50 held operation rows per batch and at most four exact native identity checks per account per launch. Operations without exact checkable identity SHALL explain the need to inspect Messages. Explicit repeat of uncertain work SHALL warn of duplicates and create new authority; a permission grant or reconnect SHALL not replay previous work. Main SHALL refuse a repeat request that does not carry the user's explicit acknowledgement of duplicate risk, whatever the window sends.

#### Scenario: Lost response after dispatch

- **WHEN** the helper may have sent a message but its response is lost
- **THEN** Brief restores Delivery uncertain after relaunch and issues no automatic replacement send

#### Scenario: Failure before dispatch

- **WHEN** verified preparation fails before any request is handed to the helper
- **THEN** Brief shows Not sent and a later explicit Retry uses new current authorization

#### Scenario: Repeated uncertainty confirmation

- **WHEN** the user confirms Send again twice with the same request identity
- **THEN** one successor attempt is authorized and the duplicate-risk warning is not bypassed by repeated activation

#### Scenario: Repeat without acknowledgement

- **WHEN** a repeat request for an uncertain part reaches main without the duplicate-risk acknowledgement
- **THEN** main refuses it, no successor is created and nothing is dispatched

### Requirement: Sending remains separate from acquisition and responsive reads

Source acquisition and model tools SHALL remain read-only. Explicit sending SHALL use the existing pinned helper's public Messages automation transport without private bridge activation or new system-security requirements. Long file work, helper calls and history observation SHALL run off the main window thread. Sending SHALL be serialized for the Messages store through child-process settlement and yield between parts so acquisition and unrelated work continue. A timed-out helper or descendant SHALL not remain able to race a replacement dispatch. Sending SHALL not add provider typing, read, reaction, edit, unsend or group-management commands.

#### Scenario: Private bridge already running

- **WHEN** the machine has a separately running private bridge
- **THEN** Brief still uses the reviewed public automation transport and issues no bridge command

#### Scenario: Helper times out with a child process

- **WHEN** a send times out while its native scripting child remains alive
- **THEN** Brief settles or retires the owned process tree before another dispatch and keeps the unknown result uncertain

### Requirement: Messages reply handoff is explicit and honest

Each eligible live iMessage message toolbar SHALL expose Reply in Messages. Activation SHALL resolve the stored record's account and conversation through main, reject wrong-source/removed/deleting targets, and open Messages without sending, creating a Brief reply draft, or copying unsent text/files. The baseline SHALL explain that the user selects the conversation and message in Messages. Exact conversation selection SHALL be claimed only when supported and verified; exact threaded-reply selection SHALL never be fabricated. New group creation SHALL use an explicit Create group in Messages handoff rather than send from a guessed participant set. Existing Brief drafts SHALL remain intact. Frozen Ask copies SHALL not gain native handoff authority.

#### Scenario: Public conversation route unavailable

- **WHEN** Reply in Messages cannot select the exact native conversation
- **THEN** Brief opens Messages with instructions to choose the conversation/message, makes no selection claim and preserves the local draft

#### Scenario: Record removed during handoff

- **WHEN** the record or account is removed before the native action is authorized
- **THEN** Brief reports the target unavailable and does not open another conversation

#### Scenario: Old native-reply draft

- **WHEN** an existing saved iMessage draft has a native parent target
- **THEN** it stays editable and offers the Messages handoff; ordinary conversation Send requires explicitly saving a new revision that removes the reply target

### Requirement: Send permissions and availability remain independent of reading

Brief SHALL distinguish Full Disk Access from Messages Automation, a missing helper/app, unavailable source store, disconnected state, unknown service and missing SMS relay support. Sending permission SHALL be requested only from an explicit user send/preflight action and SHALL not be tested by sending a dummy message. Denial SHALL preserve saved work and readable held history. A part refused because Messages Automation is denied SHALL show Not sent with the Automation recovery, not Delivery uncertain, when the denial proves Messages did not execute the request. Otherwise it SHALL stay uncertain. Reading and source import SHALL not prompt for sending permissions. Search indexing readiness SHALL not gate legitimate source reads, draft work or sending. Native-opening failures SHALL be shown without a success claim.

#### Scenario: Automation denied with readable history

- **WHEN** Full Disk Access permits reading but Messages Automation is denied
- **THEN** held history remains usable, sending shows the exact permission recovery, and no attempt is silently retried after access changes

#### Scenario: Denied on first explicit Send

- **WHEN** the user's first explicit Send triggers the macOS Automation prompt and the user declines it
- **THEN** the part shows Not sent with the System Settings recovery, later parts stay unsent, saved work remains, and granting access afterwards sends nothing until the user chooses Send remaining

#### Scenario: Import never asks for Automation

- **WHEN** Messages history is imported, checked or opened, or Reply in Messages is used
- **THEN** no Automation prompt appears

#### Scenario: SMS relay or attachment unsupported

- **WHEN** Messages cannot send SMS/MMS using the current relay/carrier configuration
- **THEN** Brief retains the prepared work, reports the actual failure or uncertainty and does not silently switch transport or drop the file

### Requirement: Disconnect and deletion fence all send work

Keep SHALL stop future dispatch and retain account-owned drafts, files, outcomes and recovery evidence without automatic provider calls. Delete SHALL quiesce owned send processes before removing private operations, authorizations and file leases with the account's local data. Late callbacks SHALL not recreate deleted drafts, operations or source records. Brief SHALL not sign the user out of Messages or delete the user's Messages store or Messages-owned attachment staging. Saved Ask sessions SHALL remain. Keep SHALL retain saved Ask source evidence; Delete from Brief and account Delete SHALL purge the affected source evidence (source-record-lifecycle), while generated questions and answers remain and their citations show Deleted from Brief.

#### Scenario: Keep during a send

- **WHEN** the account disconnects with Keep after a request may have executed
- **THEN** unstarted parts stop, the in-flight outcome is preserved truthfully and no recovery or reconnect automatically sends again

#### Scenario: Delete races with acknowledgement

- **WHEN** acknowledgement arrives after deletion acceptance
- **THEN** it cannot resurrect account-owned work or publish a late source message, native Messages data remains outside that deletion, and saved Ask sessions remain with that account's source evidence purged

### Requirement: Upgrade preserves local work without sending

An upgraded profile SHALL preserve existing iMessage records, draft revisions, parent targets and staged files. First launch SHALL create no outbound attempt, send no message and request no sending permission. Older builds SHALL refuse the upgraded profile under the existing profile compatibility contract. Destructive/interruption acceptance SHALL use owned isolated profiles, and live send acceptance SHALL require approval of exact recipients and content.

#### Scenario: Upgrade with ordinary and reply drafts

- **WHEN** a profile containing existing iMessage drafts and staged files is upgraded and relaunched
- **THEN** every saved item remains available, legacy replies are explicitly handled and no message is dispatched

### Requirement: Accepted parts are checked in Messages history soon after the send

After Messages accepts the parts of a send, Brief SHALL run the exact native identity check for those parts without a user action at about 1, 3, 8, 20 and 60 seconds after the acceptance. Brief SHALL stop when every part with a native identity is in message history, when the account is disabled or disconnected, and at quit. These checks SHALL belong to the send made in this run and SHALL NOT count against the limit of automatic checks per account per launch for older attempts. A part without a native identity SHALL stay accepted awaiting history. A scheduled check SHALL NOT send anything and SHALL NOT match by recent text.

#### Scenario: Part found in history
- **WHEN** Messages accepts a text part with a native identity and that message is in Messages history a few seconds later
- **THEN** a scheduled check moves the part to "In message history" without a user action

#### Scenario: Part without a native identity
- **WHEN** Messages accepts a part and returns no native identity
- **THEN** the part stays "Accepted by Messages · awaiting history" after the schedule ends
