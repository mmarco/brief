# Chat Local Drafts Specification

## Purpose

Prepare durable local messages and replies across the three supported Chat sources, including verified private attachment copies. Eligible Slack text drafts and WhatsApp text/file drafts support explicit durable delivery; unsupported targets remain local preparation.

## Requirements

### Requirement: Drafts are durable local work

Chat SHALL save message text, Slack formatting and source-native explicitly selected person-mention metadata when applicable, plus the exact removable WhatsApp quote and verified new-recipient/group-chat preparation, and iMessage's exact direct-recipient/service or existing-conversation preparation under imessage-sending, source/account target, selected recipients, existing conversation or reply target, attachment metadata and update time locally, with visible Saving, Saved or failed-save state. Drafts SHALL survive navigation and relaunch, support Resume and explicit Discard, and remain distinct from existing Ask drafts and imported messages. A failed save SHALL retain unsaved text for retry; stale concurrent saves SHALL not silently overwrite a newer revision. Retained disconnected targets SHALL remain editable with a truthful disconnected notice. No local draft SHALL enter Content, Search, Ask evidence, a provider draft folder or an outbox.

#### Scenario: Relaunch a reply draft

- **WHEN** the user writes a reply, stages a file and relaunches Brief after it reports Saved
- **THEN** Resume opens the same source/account/discussion with the saved text and the actual retained staged file

#### Scenario: Save fails

- **WHEN** saving a draft fails
- **THEN** the current text remains visible with a failure and Retry, and the page does not claim Saved

#### Scenario: Slack mention survives reopening

- **WHEN** the user saves a Slack draft with a selected person mention and reopens it after relaunch
- **THEN** the same account-native user ID and displayed composition are restored rather than resolving the displayed name again

#### Scenario: WhatsApp preparation survives reopening

- **WHEN** a WhatsApp draft with a verified recipient, quote, selected mention and staged file is reopened
- **THEN** all saved identity bindings and ready private bytes return without resolving names again, verifying a number remotely or sending

### Requirement: New chat suggests known account-valid recipients

The To control SHALL suggest locally known recipients as the user types, allow click or Arrow/Enter selection, display removable recipient chips and support Escape and empty-input Backspace. Suggestions SHALL be scoped to one selected source account and exclude duplicates and self. Contacts without an identity usable in that account SHALL not be proposed as sendable recipients. WhatsApp contacts with multiple usable phone identities SHALL require selecting one; an entered number SHALL remain an unverified candidate until explicit Continue verifies registration and displays the exact target under whatsapp-sending. Multiple recipients SHALL prepare a local group draft. iMessage SHALL additionally allow explicit new phone/email preparation under imessage-sending without globally accepting unknown recipients for other sources. New iMessage multi-recipient groups SHALL offer Create group in Messages, not a sendable guessed group. For WhatsApp, explicit Create group SHALL create a named ordinary group chat under whatsapp-sending, independently of sending its first message, and SHALL never silently reuse a group solely by name or participant set. Existing direct chats and non-WhatsApp conversations SHALL be matched by account and exact participant identities only when unambiguous; a new or ambiguous target SHALL remain a local pending conversation rather than showing unrelated history. Typing, adding recipients and starting a local draft SHALL issue no provider lookup, creation or send command. Only explicit WhatsApp Continue may verify the chosen numbers; only explicit Create group may create the reviewed group chat.

#### Scenario: Group selection by keyboard

- **WHEN** the user types two known recipients, selects each with Arrow/Enter and starts a draft
- **THEN** the draft contains exactly those account-valid identities and uses a matching existing group only for a source whose local preparation supports that match; WhatsApp keeps new group-chat creation explicit

#### Scenario: No matching recipient

- **WHEN** typed text has no locally known recipient usable for the selected account
- **THEN** the control shows a truthful no-results state, may offer explicit WhatsApp number verification or reviewed iMessage direct phone/email preparation, and never fabricates a recipient or searches Content

#### Scenario: Account changes with recipients

- **WHEN** the user changes the draft's source account
- **THEN** recipients and reply targets are revalidated and incompatible selections require explicit replacement rather than being silently carried across accounts

#### Scenario: New WhatsApp group is a separate effect

- **WHEN** the user explicitly creates a WhatsApp group from reviewed selected identities
- **THEN** the actual resulting group and participant failures are shown, while the first message remains an unsent draft

### Requirement: Attachment staging copies actual local files privately

Attaching a file SHALL use an explicit local chooser and persist an independent verified private copy with its safe filename, size and opaque stored ID. The draft SHALL show staging, ready, failed or missing states and support removal and safe cleanup. The original file SHALL not be modified. Missing originals after a completed copy SHALL not invalidate the private copy. Interrupted staging and discard/delete races SHALL recover without publishing partial bytes, resurrecting a discarded file or deleting an unrelated file. Draft file bytes SHALL remain local and unindexed during preparation; only an explicit WhatsApp Send authorization under whatsapp-sending or iMessage Send authorization under imessage-sending may submit its frozen verified copies. Active or recoverable attempts SHALL retain file leases independently of origin-draft discard; renderer actions SHALL accept stored IDs, never local paths or raw bytes.

#### Scenario: Original removed after staging

- **WHEN** a ready staged file's original is renamed or deleted
- **THEN** the saved draft still holds its verified private copy and its actual metadata

#### Scenario: Discard during staging

- **WHEN** a draft is discarded while an attachment copy is in flight
- **THEN** late copy completion cannot restore the draft or attachment and only owned private staging bytes are cleaned up

#### Scenario: Discard after WhatsApp Send acceptance

- **WHEN** a WhatsApp attempt already leases a ready file when its origin draft is discarded
- **THEN** the draft disappears but recovery retains that exact file until no surviving draft or recoverable attempt needs it

### Requirement: Send availability is source scoped and Sent is confirmed history

Send and Cmd/Ctrl+Enter SHALL deliver eligible Slack text drafts to existing conversations only under slack-text-sending, and eligible WhatsApp text/quote/mention/file drafts to verified direct/group targets under whatsapp-sending, and eligible iMessage text/file drafts to existing conversations or explicitly reviewed direct recipients under imessage-sending. WhatsApp group creation SHALL remain a separate explicit Create group action. Enter without a send modifier SHALL insert a newline, and input-method composition SHALL not trigger sending. The active source account, conversation or verified new target and reply target SHALL remain visible. New message SHALL start the eligible send from one action under the chat-navigation rules. Send SHALL save the draft revision before accepting an immutable attempt and SHALL show Sending, Sent, Not sent or Delivery uncertain from durable state. iMessage SHALL distinguish Accepted by Messages from In message history and SHALL not claim recipient delivery. It SHALL show text followed by separate file messages and retain per-part outcomes. Ineligible Slack targets, Slack staged attachments, unverified/uncreated WhatsApp targets, unready files and unsupported sources SHALL preserve local drafts with a truthful explanation and SHALL issue no provider write. They SHALL NOT create/open a remote conversation, simulate success, move a draft to Sent, issue read receipts or change provider state. Local drafts SHALL be listed in Inbox › Drafts & Sent under the Drafts tab beside held mail drafts and SHALL open in their editable composer. Sent SHALL list only actual confirmed outgoing source messages, with real target, time and available attachments, and SHALL support opening the corresponding conversation. Both tabs SHALL follow the Inbox source choice (inbox-filters). Confirmed Slack and WhatsApp sends awaiting local publication SHALL expose their Sent/synchronizing status separately from imported message rows. Accepted iMessage parts awaiting native history SHALL expose their acceptance status separately and SHALL not enter Sent as invented records. Successful sending SHALL remove only the sent draft revision, preserving newer edits. Uncertain delivery SHALL remain recoverable without automatic resend.

#### Scenario: Send from all three sources

- **WHEN** the user activates Send in a Slack, WhatsApp or iMessage message or reply draft
- **THEN** eligible Slack text and WhatsApp drafts follow their respective explicit durable sending contracts, and eligible iMessage conversation drafts follow imessage-sending, while legacy iMessage native-reply drafts require the Messages handoff or explicit conversion to an ordinary conversation draft

#### Scenario: Unsupported Slack target or attachments

- **WHEN** the user attempts to send a Slack draft without an existing conversation or with staged attachments
- **THEN** the local draft remains available, the actual limitation is explained and no provider write or outgoing record is created

#### Scenario: Imported outgoing message

- **WHEN** a provider's actual outgoing message is imported or a confirmed Slack/WhatsApp/iMessage send has been published through source ingestion
- **THEN** it appears once in Inbox Sent and opens its correct conversation without consuming an unrelated or newer local draft

#### Scenario: Resume a draft from Inbox

- **WHEN** the user opens an existing-conversation Slack text draft from Inbox Drafts
- **THEN** the editable composer restores the saved account, conversation, canonical reply target and mentions, and offers the same functional Send and recovery states as the conversation composer

#### Scenario: Resume an unsupported draft from Inbox

- **WHEN** the user opens a retained disconnected draft, an unsupported-source draft, an unverified/uncreated WhatsApp draft or one with unready files, or a Slack draft with no existing target or with staged attachments
- **THEN** it stays editable and saved locally, with a truthful explanation and no Send action that silently drops work or claims delivery

#### Scenario: Resume WhatsApp partial delivery from Inbox

- **WHEN** a WhatsApp draft or surviving attempt is resumed from Inbox after partial sending
- **THEN** the composer restores its saved preparation and per-part outcomes, and Send remaining never includes acknowledged parts or silently repeats uncertainty

#### Scenario: Resume iMessage partial delivery from Inbox

- **WHEN** an iMessage draft or surviving batch is resumed from Inbox after partial sending
- **THEN** exact recipient/service, ordered file leases and per-part outcomes return, and explicit Send remaining excludes accepted, observed and uncertain parts

#### Scenario: Resume legacy iMessage native-reply draft

- **WHEN** a saved iMessage draft has a native parent
- **THEN** it remains editable, offers Reply in Messages and cannot silently send unthreaded; explicit Send to conversation instead clears the parent in a new saved revision before ordinary Send is available

### Requirement: Source deletion respects local work and Ask retention

Disconnect with Keep SHALL retain drafts, their private copies, Slack formatting/mention metadata, WhatsApp quote/mention/recipient preparation and iMessage recipient/service preparation and durable send/create snapshots/receipts with their file leases. Disconnected attempts SHALL remain readable without provider calls or automatic delivery. Explicit Delete source data SHALL include account-scoped Chat drafts, draft files, Slack and WhatsApp send/create attempts, iMessage send batches/parts, authorizations, receipts, recipient proofs, upload facts, file leases and mention metadata, follows and conversation favorites in the deletion disclosure and cleanup. Pending deletion SHALL prevent draft changes, new send acceptance/dispatch, late confirmed-message publication, attempt recovery and late file publication. In-flight helpers SHALL be quiesced before store deletion, with post-dispatch cancellation retaining uncertainty under Keep. Contact and Search favorites without source ownership SHALL remain under their own lifecycle rules. Saved Ask sessions SHALL remain, and their source evidence SHALL follow source-record-lifecycle: Keep SHALL retain saved Ask source evidence; Delete from Brief and account Delete SHALL purge the affected source evidence, while generated questions and answers remain and their citations show Deleted from Brief.

#### Scenario: Keep then delete

- **WHEN** an account is disconnected with Keep and later its retained source data is explicitly deleted
- **THEN** drafts and recovery evidence are initially retained, then account-owned drafts, files and send evidence are cleaned up on deletion, while saved Ask sessions survive and their source evidence from that account shows Deleted from Brief

#### Scenario: Delete races with acknowledgement

- **WHEN** a Slack, WhatsApp or iMessage send/create acknowledgement arrives after the account enters deletion
- **THEN** it cannot republish an attempt, draft or source record, and saved Ask sessions remain, with that account's source evidence purged rather than restored

#### Scenario: WhatsApp Keep mirrors before helper removal

- **WHEN** Keep or store replacement would remove a WhatsApp helper store with private operation evidence
- **THEN** quiescence and durable noncredential evidence mirroring finish first, or release stays visibly pending without copying session keys

#### Scenario: Keep iMessage private work

- **WHEN** an iMessage account is disconnected with Keep while it holds a partial batch
- **THEN** its preparation, exact file leases and per-part outcomes remain readable without dispatch, while Delete later removes that account-owned work after send-process quiescence

### Requirement: Chat protects unfinished work during navigation

Brief SHALL protect staged recipients, text and attachment preparation before a durable draft exists. For prepared Slack, WhatsApp, iMessage and Teams work, Brief SHALL wait for the latest applicable local save before leaving. Navigation SHALL NOT send a message or replay a file action.

#### Scenario: Unfinished New message

- **WHEN** the user requests another screen while New message holds unsaved recipient or message input
- **THEN** Brief offers the existing leave choice and Keep editing preserves the work

#### Scenario: A chat save fails

- **WHEN** a conversation, thread or prepared draft cannot save its latest changes
- **THEN** Brief stays in the editor with its error and the unsaved work available for correction
- **AND** another editor's Leave anyway choice cannot discard that work

#### Scenario: A newer edit arrives during a save

- **WHEN** a save completes after the user changes text, recipients, supported formatting, a quote or attachments
- **THEN** Brief waits for the latest work or stays in place
- **AND** successful navigation preserves the saved draft and staged files for Resume

#### Scenario: Teams retains an older saved revision

- **WHEN** Teams retains an earlier local revision after its latest draft save fails
- **THEN** Brief keeps the latest edits visible and blocks the move until a successful save or an existing explicit discard action

### Requirement: New message lists and resumes drafts
New message SHALL show a Drafts control with the count of local chat drafts. The control SHALL open a list beside the composer, newest first. Each row SHALL show the source, the destination name and the start of the text. Choosing a New message draft SHALL load it into the same New message composer with its account, destination, text and attachments. Choosing a reply draft, which belongs to an existing conversation or quotes a message, SHALL open it in that conversation's composer with its quote. The draft open in the composer SHALL be marked in the list. Opening a draft SHALL NOT send, change or reorder it. Inbox › Drafts & Sent SHALL keep listing the same drafts. When there are no local drafts, the control SHALL show no count and the list SHALL say there are no drafts.

#### Scenario: Resume a WhatsApp draft
- **WHEN** the user opens Drafts in New message and chooses the WhatsApp draft to Priya
- **THEN** the composer shows WhatsApp, Priya, the saved text and its attachment
- **AND** the row is marked as open

#### Scenario: Switch drafts
- **WHEN** a draft is open and the user chooses another draft
- **THEN** Brief saves the open draft and loads the chosen draft

#### Scenario: Resume a reply draft
- **WHEN** the user chooses a draft that quotes a message in an existing chat
- **THEN** Brief opens that chat with the draft and its quote in the conversation composer

#### Scenario: No drafts
- **WHEN** no local chat drafts exist
- **THEN** the Drafts control shows no count and the list says there are no drafts
