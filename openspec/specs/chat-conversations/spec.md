# Chat Conversations Specification

## Purpose

Read the conversations Brief already stores from Slack, WhatsApp and iMessage as reliable chronological histories with source-native context and existing media actions, and prepare native replies with explicit Slack text and WhatsApp text/file delivery under their respective durable sending contracts.

## Requirements

### Requirement: Conversations are source and account scoped
Chat SHALL read live stored messages belonging to the selected source, account and native conversation. Slack SHALL distinguish public/private channels, direct messages and group messages. WhatsApp and iMessage SHALL expose their stored direct/group conversations; they SHALL NOT fabricate Slack channels or provider capabilities. Names and participant links SHALL use consolidated Contacts and truthful fallbacks, with self rendered as Me. Reaction counts, edits, service and forwarding details SHALL be shown only when stored. Context metadata SHALL retain existing visibility and SHALL NOT route or filter the conversation.

#### Scenario: Same person in different apps
- **WHEN** one Contact has an iMessage conversation and a WhatsApp conversation
- **THEN** both show the actual Contact identity but remain separate source conversations with their own messages

#### Scenario: Deleted WhatsApp message
- **WHEN** a WhatsApp message is stored as a tombstone
- **THEN** Chat shows the deletion marker with no former body, quote, reactions or attachments and never recovers the deleted content from a preview

### Requirement: Reply discussions retain native evidence

Slack discussions SHALL use the imported parent and replies in the same account and conversation, preserving missing-parent and missing-reply explanations and avoiding duplicate broadcast replies. iMessage SHALL use stored reply and thread-originator identities; unavailable parents SHALL be explicitly missing. WhatsApp SHALL show its stored quote and allow opening the quoted record when held, but SHALL NOT invent a Slack-style thread or subscription. Navigating to a message or reply SHALL open its correct conversation and focus that record, loading a bounded surrounding window when necessary.

#### Scenario: Parent outside the import window

- **WHEN** an imported Slack reply or iMessage reply refers to a parent Brief does not hold
- **THEN** its discussion identifies the missing parent, shows the held replies and states coverage without fabricated parent content

#### Scenario: WhatsApp quote

- **WHEN** a WhatsApp message quotes a stored message from its conversation
- **THEN** its quote opens that actual record, while an unavailable or deleted quote contains no invented text

In a source conversation history, a Slack original with held replies SHALL expose a reply summary that opens the shared Thread pane. Show the participants and reply count. Hover or focus SHALL reveal the recency and chevron with a visible outline. A touch layout SHALL expose the details without hover. The pane SHALL show the resolved original, chronological replies and source-owned thread composer. It SHALL distinguish held counts from reported or unknown coverage. It SHALL load on explicit open or exact-target navigation, retain bounded loading, and close without losing the reading anchor. Only one Slack thread SHALL be open per host. Supported iMessage replies SHALL retain their inline disclosure. The Reply toolbar action SHALL remain separate from discussion expansion: Slack retains its local composer action, while iMessage uses Reply in Messages under imessage-sending without sending or changing native ancestry. Explicit full discussion destinations SHALL remain reachable. WhatsApp SHALL not gain this disclosure.

#### Scenario: Two Slack originals with replies

- **WHEN** the user opens one reply summary, then opens another and closes Thread
- **THEN** the pane shows only the currently selected discussion. Close restores focus and reading position. The opens do not send, mark other messages read, call a provider or acquire media merely because a thread opened.

#### Scenario: Two inline discussions

- **WHEN** the user expands one of two iMessage originals with held native replies
- **THEN** only that original's inline replies open. Closing them restores focus without sending or changing the other original.

#### Scenario: Exact reply outside the first window

- **WHEN** a held Slack/iMessage reply outside the first loaded reply window is opened through a direct link
- **THEN** its canonical original/discussion is revealed around the exact reply, with truthful missing-parent evidence and bounded responses

### Requirement: Real file actions and media are reused
Chat SHALL expose stored attachment metadata, real acquisition/verification states and only the file actions available for that source and record. Images, audio, video and PDFs SHALL use the app's existing trusted readers. Each attachment SHALL remain with its owning message. Show a compact local thumbnail when available, or a file-type icon otherwise. Show Download for eligible on-demand files. Opening the message or scrolling the list SHALL NOT start a transfer. Save a copy SHALL offer a native local destination chooser and export the actual verified source bytes, preserving the private copy and reporting cancellation or failure honestly. Download, save-copy, reveal, retry and cancellation failures SHALL be visible. No illustrative PDF, fabricated downloaded file or renderer-supplied filesystem path SHALL be used.

#### Scenario: Older on-demand media
- **WHEN** the user opens an eligible Slack or WhatsApp message with an older on-demand attachment
- **THEN** the reader shows Download for the eligible file; only activating Download requests its acquisition

#### Scenario: Vanished local copy
- **WHEN** an attachment previously reported ready has lost its verified local copy
- **THEN** Chat shows the actual missing state and supported recovery instead of displaying a successful download

#### Scenario: Save a real copy
- **WHEN** the user chooses Save a copy for a ready attachment and confirms a local destination
- **THEN** the exported file has the exact verified source bytes, the private attachment stays available and no new provider request is made

#### Scenario: Cancel the destination chooser
- **WHEN** the user cancels Save a copy
- **THEN** no export is written, no successful-save notice appears and the original private copy remains unchanged

### Requirement: Source lifecycle states remain truthful
Chat SHALL distinguish not connected, permission denied, initial loading, import in progress, partial history, paused/throttled, session lost, retained disconnected data, archived conversation, conversation refusal, local read error and deletion pending. Source coverage SHALL come from acquisition state, not Search indexing or mock counts. Existing connect, pairing, import selection, retry, reconnect and Disconnect flows SHALL be reused. Retained messages SHALL remain readable without promising new imports or sending; deletion pending SHALL hide affected records and stop stale results from reopening them.

#### Scenario: Local permission denied
- **WHEN** iMessage cannot read its source because permission is denied
- **THEN** Chat shows the existing permission recovery and any legitimately retained data without claiming current coverage

#### Scenario: One Slack conversation refused
- **WHEN** Slack cannot access one selected conversation while others continue importing
- **THEN** only the affected conversation shows its refusal, the others remain usable and no whole-account failure is fabricated

#### Scenario: Delete during a read
- **WHEN** an account enters deletion pending while Chat has a read in flight
- **THEN** its records disappear, the late response is discarded and the existing cleanup status is shown

### Requirement: Conversation mute state uses acquired native facts
Chat SHALL respect acquired Slack conversation mute flags and WhatsApp mute metadata available through its currently pinned helper store, without provider writes or acquiring metadata when the rail is toggled. Known muted conversations SHALL show a small crossed-bell indicator with accessible Muted text in navigation, including favorite shortcuts. Muting SHALL NOT hide the conversation, mark messages read, fabricate zero unread counts, change recent order or change global Inbox/Search/Ask behavior. Unread emphasis for a muted navigation row SHALL be subdued while its actual unread count and selected state remain distinguishable. Unmuted, unknown and unsupported states SHALL be distinct in the read contract; unknown or unsupported metadata SHALL NOT assert that notifications are enabled. iMessage native mute acquisition SHALL remain unsupported in this release.

#### Scenario: Muted Slack channel and DM
- **WHEN** stored Slack channel or DM mute flags are true
- **THEN** their navigation rows show the accessible crossed-bell indicator, remain reachable and preserve actual unread counts and recency

#### Scenario: Unsupported iMessage and unknown WhatsApp
- **WHEN** iMessage mute information is unavailable or a WhatsApp chat has not acquired mute metadata
- **THEN** no confirmed-muted or confirmed-unmuted claim is fabricated and the conversation remains usable with existing coverage notices

### Requirement: WhatsApp mute metadata updates independently of message import
A successful read of known WhatsApp conversation mute metadata during existing source acquisition SHALL update locally stored account/conversation metadata even when no message is added or revised. A conversation whose acquired mute metadata is unchanged SHALL NOT be rewritten. Only successfully validated explicit per-conversation evidence SHALL clear a known mute. Failed, absent, unvalidated partial or stale-generation reads SHALL NOT clear prior known facts or invent unmuted state; omission from a partial scan SHALL NOT imply unmuted. A timed mute SHALL stop displaying as muted when its acquired expiry passes, including after app resume, without waiting for a new message; a confirmed permanent mute SHALL remain muted until explicit acquired metadata changes it. Retained disconnected accounts SHALL retain their last known metadata with truthful source status. Deleting accounts SHALL hide it immediately and remove it through existing account cleanup. Acquisition SHALL remain read-only, preserve source message payloads and run under existing account generation/retention fences.

#### Scenario: Mute changes with no new messages
- **WHEN** a successful scheduled WhatsApp acquisition observes changed mute metadata for an already held conversation without message mutations
- **THEN** the visible Chat navigation updates its mute indicator without reopening Chat or reimporting history

#### Scenario: Timed and permanent mute
- **WHEN** an acquired timed mute expires or a permanent mute remains in force
- **THEN** the timed indicator clears at expiry or resume and the permanent indicator remains, with no provider write or recency change

#### Scenario: Store unavailable and stale generation
- **WHEN** the helper store read fails, omits a conversation, or completes after the account generation changes
- **THEN** known eligible metadata is preserved, no false unmute is applied and a deleting account cannot be restored

#### Scenario: Unchanged mute metadata
- **WHEN** scheduled WhatsApp acquisitions read the same mute metadata for every conversation
- **THEN** no conversation's stored metadata is rewritten

### Requirement: Source messages share the Brief action toolbar

Each held Slack, iMessage and WhatsApp message in channel/DM histories and discussion panes SHALL expose the same top-right Star, React, Reply, Mark unread and Show more toolbar used by catch-up messages. React SHALL be offered for Slack and WhatsApp messages only, under message-reactions; an iMessage message SHALL have no React control. Star SHALL be the exact-message star under message-stars. Show more SHALL contain Open record, opening the selected stored Content record, and Copy message. Copy message SHALL put the message text that Brief holds on the system clipboard without a change, and only after the user selects it. A message with no held text SHALL show no Copy message. If the clipboard refuses the text, the message SHALL say that the copy failed and SHALL NOT report a copy. Mark unread SHALL use blue action colour and always set only that record locally unread, including outgoing/already-unread records; it SHALL NOT toggle to read or change provider read points. Explicit unread intent SHALL not be immediately undone by current-row visibility marking. In the shared Inbox and Ask live reader, Slack and WhatsApp Reply SHALL act on that reader's reply box (inbox-conversations, "The conversation reader ends with a reply box") and SHALL NOT leave the reader. Elsewhere, Reply SHALL navigate to the current exact-account native discussion/local composer for Slack. A Slack reply in a Thread that shows its own reply field SHALL have no Reply control, because that field already replies in the thread; its other controls SHALL keep their order. The original message in that Thread SHALL keep Reply. A reply shown where no thread field is present SHALL keep Reply: in an expanded discussion of a conversation history, in the Threads feed, in a preview and in a Contact history. In every host, Slack Reply SHALL retain the canonical parent from any reply; iMessage SHALL expose Reply in Messages and use the stored-record native handoff under imessage-sending without creating a reply draft, copying local work or claiming an exact message selection; WhatsApp SHALL use its ordinary conversation composer with a removable quote bound to that exact live stored message and sender under whatsapp-sending, without inventing a thread or subscription. A missing/deleted quote target SHALL require explicit removal or replacement before quoted sending. Existing drafts and history/Back positions SHALL survive. Explicit Slack text sending is available from the prepared composer under slack-text-sending; Reply activation itself SHALL not send. Explicit WhatsApp sending SHALL follow whatsapp-sending; iMessage conversation text/file sending SHALL follow imessage-sending; native threaded replies SHALL be completed in Messages.

Controls SHALL be visible on hover, keyboard focus and while their menu is open, and directly reachable without hover on touch/compact layouts. Accessible names, tooltips, visible focus, keyboard menu navigation, Escape dismissal and focus restoration SHALL be provided. Toolbar reveal SHALL neither obscure content nor alter row height/reading anchors. Recycled/removed rows SHALL not transfer menu state or target identity. Mount, reveal and menu opening SHALL issue no target/history/detail acquisition, automatic read mutation, star write, reaction request or media grants. Explicit action failure SHALL expose message-scoped recovery; missing/deleting records SHALL never navigate or mutate another target. Retained local records SHALL remain usable independently of source permission and Search indexing. Existing informational reply counts, explicit Open full record for abbreviated bodies and supported file actions SHALL remain available.

#### Scenario: Native discussion Reply

- **WHEN** Reply is activated on a Slack root or response in either the conversation or its discussion pane
- **THEN** the same actual source/account/canonical parent is used, the existing local reply composer receives focus without overwriting draft text, and no provider write occurs

#### Scenario: Slack Reply in the Inbox reader

- **WHEN** Reply is activated on a Slack response in a conversation open in Inbox
- **THEN** Inbox stays open, the reader's reply box becomes a thread reply to the response's canonical parent and takes focus without overwriting draft text, and no provider write occurs

#### Scenario: Explicit unread and failure

- **WHEN** Mark unread is activated on a displayed outgoing/read/already-unread record or its mutation fails
- **THEN** only that record is set locally unread, the visibility effect does not immediately undo success, and failure is reported without a success claim or a provider mutation

#### Scenario: Keyboard, touch and recycled rows

- **WHEN** controls are reached without hover or a menu-owning row leaves the history window
- **THEN** keyboard/touch users can operate them with visible focus and appropriate dismissal, and the old menu cannot act on a replacement message

#### Scenario: Retained or removed target

- **WHEN** acquisition is unavailable but a record is retained, or a record/account is removed during an explicit action
- **THEN** legitimate retained actions use existing local owners independently of indexing, while removed targets report unavailable and never reopen stale or cross-account evidence

Toolbar order SHALL be Star, React (Slack and WhatsApp only), Reply (Reply in Messages for iMessage; none on a Slack reply in a Thread), Mark unread, Show more. Starring SHALL keep the reading anchor and any expanded discussion open, as Mark unread does. Starring a message SHALL NOT change its conversation's Favorite or Brief conversation star.

Standalone live Slack/iMessage/WhatsApp Content details SHALL expose the same exact-record toolbar, retaining their existing source-specific metadata and source-opening controls. Frozen Ask source copies SHALL not gain live actions.

#### Scenario: Star does not change favorites

- **WHEN** the user stars an original or reply in any source history/discussion, including one inside an expanded discussion
- **THEN** only that message is starred (Only in Brief for Slack and iMessage), the conversation Favorite, drafts and read state are unchanged, and the discussion stays expanded at the same reading position

#### Scenario: WhatsApp Reply prepares an exact quote

- **WHEN** Reply is activated on a held live WhatsApp message in any shared live reader
- **THEN** the exact-account conversation composer receives the selected quote without overwriting saved text, sending, or obtaining a media grant

#### Scenario: iMessage native reply handoff

- **WHEN** Reply in Messages is activated on a held live iMessage message in a conversation, discussion, Inbox, Threads, live Ask reader, Content detail or Contact history
- **THEN** its stored record authorizes the Messages handoff without sending or overwriting drafts, and unsupported conversation selection shows the instruction to choose the conversation/message in Messages

#### Scenario: React in the toolbar

- **WHEN** the user reveals the toolbar of a Slack message, a WhatsApp message and an iMessage message
- **THEN** the Slack and WhatsApp toolbars show React between Star and Reply, the iMessage toolbar shows no React, and revealing a toolbar requests no reaction

#### Scenario: Reply in a Thread

- **WHEN** the user reveals the toolbar of a Slack reply in an open Thread, and then the toolbar of the Thread's original message
- **THEN** the reply shows Star, React, Mark unread and Show more with no Reply, the original message keeps Reply, and the Thread field stays the reply target

#### Scenario: Reply in an expanded discussion

- **WHEN** the user expands a Slack discussion in the Threads feed and reveals the toolbar of one of its replies
- **THEN** the reply keeps Reply, which opens the discussion with its reply field in focus as before

#### Scenario: Copy message

- **WHEN** the user opens Show more on a held message with text and selects Copy message
- **THEN** the clipboard holds that message's text as Brief holds it, a status says the message is copied, and no provider request, read change or navigation occurs

#### Scenario: Message without text

- **WHEN** the user opens Show more on a message for which Brief holds no text
- **THEN** the menu shows Open record and no Copy message

### Requirement: Adjacent source messages form compact sender runs

Slack histories SHALL use a flat dense transcript with one sender/avatar heading per adjacent sender run and small gaps between messages; iMessage and WhatsApp SHALL use grouped left incoming/right outgoing bubbles. Grouping SHALL be presentation only and preserve every message's stable record identity, full body availability, timestamp access, accessible sender label, reactions/edits/forwarding/deletion evidence and individual action target. Direction SHALL not rely on color alone. Tombstones SHALL never reveal former content.

A run SHALL require the same source, account, native conversation, native discussion context, direction, exact stable sender identity and local calendar day, with adjacent timestamps no more than five minutes apart. Unknown sender identities, nonmonotonic/unknown times, system notices, deleted messages, selected-message markers and history discontinuities SHALL break runs. Equal display names SHALL not establish equality. An unknown loaded predecessor SHALL begin a new run. Grouping SHALL not sort, merge or deduplicate records and SHALL retain exact native ordering. Contact, Chat and Inbox details SHALL use these source run rules for the same source. Contact history SHALL break a run when a different source, account or conversation is interleaved. The host SHALL retain its own scope and position.

#### Scenario: Consecutive messages and a new sender

- **WHEN** the same held sender posts three messages within five minutes and another sender follows
- **THEN** the first three form a compact visual run, the next begins a new run, and all four retain separately operable actions and timestamps

#### Scenario: Equal names across boundaries

- **WHEN** adjacent messages have equal display names but different sender identities, accounts, conversations, days or discussion contexts
- **THEN** they do not share a run or action identity

#### Scenario: Arrival and virtualization

- **WHEN** older messages prepend, live messages arrive, a media row changes height or virtualized rows recycle
- **THEN** stable record keys and reading anchors remain intact, group boundaries are recomputed from held neighbors, and menus/actions cannot move to another record

### Requirement: WhatsApp starred messages are acquired beside records
During existing WhatsApp acquisition, Brief SHALL read the user's starred messages from the pinned helper store and SHALL store, per account, which held messages are starred and when, beside the source records and never as a record revision or a change to the WhatsApp payload. A successful read SHALL update stored starred facts even when no message is added or revised; only a complete validated read SHALL clear a star, and a failed, partial, unvalidated or stale-generation read SHALL NOT clear prior facts or claim none are starred. A starred fact whose message is not held SHALL be kept and SHALL qualify its conversation only once that message is held. Acquisition SHALL stay read-only (no star, unstar or other helper write), run under the existing account generation and retention fences, keep retained disconnected accounts' last known facts, hide them at once for deleting accounts and remove them with the account's data. A helper store that lacks starred facts SHALL leave WhatsApp stars unknown, never none.

#### Scenario: Star added on the phone
- **WHEN** the user stars a held WhatsApp message on their phone and the next scheduled acquisition reads the store without importing a new message
- **THEN** the conversation appears in Inbox Starred with "Starred in WhatsApp" without reimporting history

#### Scenario: Partial read
- **WHEN** a WhatsApp acquisition fails after reading part of the starred list
- **THEN** previously stored stars are kept and no star is cleared until a complete read succeeds

#### Scenario: Older helper store
- **WHEN** the helper store has no starred table
- **THEN** WhatsApp stars are reported unknown, Starred says so for WhatsApp, and acquisition of messages continues

### Requirement: Reaction counts and people in message views

Contact, Chat and Inbox message views SHALL show one chip per stored emoji with its reaction count. A reaction that the user requested under message-reactions and that the source has not confirmed SHALL count in its chip, or SHALL draw its own chip, with the pending or not-confirmed mark that message-reactions defines. Hover or keyboard focus SHALL show the people who used that emoji and the count of unavailable names. The source count SHALL take precedence when the source provides it. Activating a chip SHALL open its attribution details, including any existing Contact links, and for a Slack or WhatsApp message the action for the user's own reaction that message-reactions defines.

#### Scenario: Multiple people use the same emoji
- **WHEN** two stored reactions use the same emoji and one uses a different emoji
- **THEN** the message shows two chips with counts of 2 and 1
- **AND** each chip reveals only its own attribution on hover or focus

#### Scenario: Slack reports partial attribution
- **WHEN** Slack reports 3 reactions and Brief can identify 2 of the people
- **THEN** the chip shows a count of 3
- **AND** its tooltip shows the two names and says 1 name is unavailable

#### Scenario: No stored reactions
- **WHEN** a message has no stored reactions to show and no requested reaction that is pending, not confirmed or failed
- **THEN** the view omits the reaction row

#### Scenario: Requested reaction on a message without reactions
- **WHEN** the user requests 👍 on a message that has no stored reactions
- **THEN** the reaction row shows one 👍 chip with a count of 1 and the pending mark

In Slack, the reaction row SHALL align with the body text. Use 4 px between the last message line box and reactions, and 6 px before a following reply summary. Keep the reaction chip and Add reaction target independently accessible.

#### Scenario: Slack reaction and reply summary spacing
- **WHEN** a Slack message has a reaction and a reply summary
- **THEN** reactions align with the body, start 4 px below it, and end 6 px before the summary. The same treatment is visible across the source hosts.
