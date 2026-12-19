# WhatsApp linked device Specification

## Purpose

Lets Brief link its own WhatsApp Web device, one per WhatsApp account the user chooses, through the pinned wacli helper. It covers the pairing flow, account identity, custody of the session keys, the helper command boundary, link loss and unlinking.

## Requirements

### Requirement: Pairing is explicit and happens inside Brief
Brief SHALL link a WhatsApp account only when the user chooses "Add WhatsApp account", or "Link again" on an existing account, in Settings. Each such action SHALL pair a Brief-owned helper store as a WhatsApp Web linked device. Brief SHALL show the pairing QR code in its own window and SHALL replace it each time the helper rotates the code. The dialog SHALL explain where to scan it: WhatsApp on the phone, Settings, Linked devices, Link a device. Before the first code appears, the dialog SHALL state that the helper is an unofficial WhatsApp Web client that is not affiliated with WhatsApp or Meta, and that linking a device is subject to WhatsApp's terms. The user SHALL be able to cancel at any time. A stored session, a retained store, retained records or an earlier pairing MUST NOT link or enable an account without that action. The raw pairing payload SHALL reach the renderer only as a drawable code for that open dialog. It MUST NOT be logged, persisted or included in diagnostics.

#### Scenario: Successful pairing
- **WHEN** the user chooses Add WhatsApp account and scans the code shown with their phone
- **THEN** the dialog reports the linked phone number, a WhatsApp account row for that number appears in Settings as importing, and the first import starts without another prompt

#### Scenario: Code rotation and cancellation
- **WHEN** the helper rotates the code several times, and the user then cancels
- **THEN** Brief always shows the current code and never an expired one, and cancelling stops the helper, removes the unpaired store and creates no account

#### Scenario: Pairing cannot complete
- **WHEN** the helper is missing, pairing times out, the network is unavailable, or WhatsApp demands passkey verification that the helper cannot complete
- **THEN** the dialog shows a specific, actionable reason, no account is created or enabled, and no pairing payload appears in the log

### Requirement: A WhatsApp account is the paired phone number
A WhatsApp source account SHALL be identified by the phone number of the WhatsApp account its store is paired to, normalized to E.164. Several WhatsApp accounts SHALL be able to exist side by side, each with its own store, enabled state, generation, import window, run slot and Disconnect. Adding a number Brief already holds SHALL reconnect that account through the newly paired store, deleting the store it had. It MUST NOT create a second account for the same number. When "Link again" is scanned with a phone on a different number, Brief SHALL refuse the pairing, unlink and delete the new store, and leave the account, its store and its records unchanged. Operations on one WhatsApp account MUST NOT disable, pause or fence another.

#### Scenario: Two numbers side by side
- **WHEN** the user links a personal number and then a work number
- **THEN** Settings lists two WhatsApp accounts that import independently, and disconnecting one leaves the other importing

#### Scenario: Linking the same number again
- **WHEN** the user adds a number that is already a WhatsApp account in Brief, connected or with retained data
- **THEN** the existing account is reconnected with its identities and records intact, and no duplicate account appears

#### Scenario: Wrong number on Link again
- **WHEN** the user chooses Link again on the account for one number and scans with a phone on another number
- **THEN** Brief refuses the link with a message naming the expected number, unlinks the new device, and keeps the original account's records and store

### Requirement: Session keys stay inside a private Brief-owned store
Each account's helper store SHALL live under Brief's own application data, readable only by the user. The store holds the linked-device session keys that the WhatsApp protocol library owns, the helper's message mirror and its media. Brief SHALL treat the session keys as a credential that cannot be held through the operating system's secure storage, and SHALL record this as a documented exception. Brief MUST NOT open, read, copy, back up, upload or log the session keys. It SHALL read only the helper's message mirror, through a read-only connection. The helper MUST NOT read or write the user's own wacli configuration or stores outside Brief's application data. Disconnect in either retention mode SHALL delete the account's whole helper store.

#### Scenario: Store isolation
- **WHEN** the user already uses wacli with their own store and links an account in Brief
- **THEN** the user's own store and configuration are neither read nor changed, and Brief's store has owner-only permissions

#### Scenario: Diagnostics stay clean
- **WHEN** a pairing, check or download fails
- **THEN** logs and diagnostics contain error codes and counts only, never key material, pairing payloads, message text, phone numbers of counterparts or media bytes

### Requirement: Helper operations separate acquisition from authorized composition

Brief SHALL run a helper version pinned by digest, and SHALL restrict acquisition to these operations: pairing, pairing status, unlinking, a bounded one-shot sync, a per-chat older-history request, a lock-free media download into a Brief-chosen path, and a request that the user's own phone re-upload expired media, made only for a message the user opened and narrowed to that message. A separate narrowly allowlisted composer path SHALL support explicit selected-number verification, text/quote/person-mention/file sending, ordinary group-chat creation and exact operation-status reads under whatsapp-sending, and the explicit sending or removal of the user's own emoji reaction on one named message under message-reactions. Each external write SHALL require a durable action authorization bound to the selected account, store and immutable payload. Acquisition and status checks SHALL not acquire that authorization. Edit, delete, revoke, forward, mark-read or mark-unread, archive, pin, mute, available/typing presence, polls, community/broadcast creation, group administration, profile changes, contacts import and arbitrary local store cleanup SHALL remain unreachable. The composer path SHALL not use the legacy send retry wrapper or log content in command diagnostics. Every sync SHALL announce the linked device as unavailable, never available, so the user's phone keeps its own notifications. The child process SHALL receive a minimal environment that contains no API key or Brief credential. The helper's line-delimited events SHALL be framed on newline characters only, so a Unicode line or paragraph separator in any value cannot split or stall an event. A helper that is missing, fails its digest, exits abnormally or emits malformed events SHALL be reported as unavailable. It MUST NOT be reported as an empty successful import.

#### Scenario: Command allowlist

- **WHEN** the helper client is asked to build any command outside the allowed set
- **THEN** it refuses before spawning a process, and tests pin the exact allowed commands and flags

#### Scenario: Protocol traffic of a linked device

- **WHEN** an enabled account runs a check that receives new messages
- **THEN** the only traffic Brief causes is what the WhatsApp Web protocol requires of a linked device (session keys, message receipts, history requests and, for a message the user opened, media re-upload requests to the user's own phone), and the user's contacts see no read receipt, typing state, online presence or message from Brief

#### Scenario: Separator inside an event

- **WHEN** a chat name or message preview inside a helper event contains U+2028 or U+2029
- **THEN** the event is parsed whole and the run continues

#### Scenario: Composer and acquisition cannot exchange authority

- **WHEN** a sync/status call supplies a send-shaped request or an old authorization is replayed with different content
- **THEN** the helper refuses the write before dispatch and leaves source data unchanged

#### Scenario: Reaction uses the authorized path

- **WHEN** the user adds a reaction to a held WhatsApp message
- **THEN** the helper accepts it only with a durable authorization bound to the account, the store, the target message and the emoji, and a sync or status call cannot send it

### Requirement: Link loss is visible and recoverable
When WhatsApp revokes Brief's linked device, the helper reports the session logged out. This happens when the user removes the device on the phone, and when WhatsApp expires a device left offline for too long. Brief SHALL then stop that account's acquisition and show "Link again" on its row. It SHALL keep every imported record, file and checkpoint, and SHALL NOT treat the loss as deletion evidence. Link again SHALL pair a fresh store and bind it to the account only after verifying its number, because the number is known only after the scan and a phone on another number must never pair into the account's store. The old store SHALL then be deleted, and the next walk SHALL update or confirm the account's records by identity without duplicating any. Other WhatsApp accounts and other sources SHALL be unaffected.

#### Scenario: Device removed from the phone
- **WHEN** the user removes Brief from Linked devices on their phone and a scheduled check runs
- **THEN** the account shows Link again, its messages stay browsable and searchable, and no further check runs for it until it is linked again

#### Scenario: Brief closed for weeks
- **WHEN** Brief was not running long enough for WhatsApp to expire the linked device
- **THEN** the next launch reports Link again for that account instead of an empty or failed import, and after linking again the messages from the gap arrive as far as WhatsApp delivers them

### Requirement: Disconnect unlinks the device

Disconnect of a WhatsApp account, whether it keeps or deletes imported data, SHALL release the account's helper only after account-owned work is fenced and every actual helper owner has quiesced. Keep SHALL first mirror noncredential operation receipts and required verified provider facts into Brief-owned private recovery storage. Failed quiescence or local mirroring SHALL leave Disconnect pending with acquisition disabled; unavailable old evidence SHALL remain explicitly unavailable or uncertain rather than be fabricated. Session keys SHALL never be copied. Release then has two steps. First, Brief SHALL ask WhatsApp to unlink the device, so it disappears from the phone's Linked devices. Then Brief SHALL delete the account's helper store. When the unlink cannot reach WhatsApp, Brief SHALL still delete the store, and SHALL report that the device may still be listed on the phone until the user removes it there. The release SHALL be journaled with the retention operation, and SHALL be retried at boot until the store is gone. Retained records and copies SHALL stay in Brief's own database and file store. Reconnecting after a Disconnect SHALL pair a new store.

#### Scenario: Keep, offline

- **WHEN** the user disconnects a WhatsApp account with deletion off while the Mac is offline
- **THEN** the account is disabled and fenced, its helper store is deleted, its records stay browsable as retained data, and Settings says the phone may still list the device

#### Scenario: Crash during release

- **WHEN** Brief exits after unlinking but before the store was fully removed
- **THEN** the next boot finishes removing the store before any WhatsApp work runs, and the retention choice is unchanged

#### Scenario: Acknowledgement retained across Keep

- **WHEN** a send/create acknowledgement exists in the helper store when Keep is accepted
- **THEN** its private noncredential receipt is durably preserved before unlink/store deletion and disconnected status is readable without provider access

### Requirement: Message content survives changes in visibility

Brief SHALL read the complete message text or media caption from the current WhatsApp Web message associated with the loaded row. Brief SHALL preserve emojis, line breaks and formatting characters. A fallback SHALL use only complete content attributable to that message. Brief SHALL exclude quoted text, controls, placeholders and encoded media from the body.

#### Scenario: Scrolling hides the text

- **WHEN** a loaded message keeps its identity and text while WhatsApp removes its visible text
- **THEN** Brief imports the same text before, during and after scrolling, including on the first read of an offscreen message

#### Scenario: Reply with an emoji

- **WHEN** the primary value is unavailable and a complete reply includes a quoted message and an emoji image
- **THEN** Brief imports the reply with its emoji and keeps the quote separate

#### Scenario: Media with and without a caption

- **WHEN** a video has a caption and an image has no caption
- **THEN** Brief preserves both attachments, stores only the video caption as text and reports the image body as source-empty

### Requirement: Incomplete reads cannot replace reliable imports

Brief SHALL retry an incomplete read within the source limits. If the read remains incomplete, Brief SHALL set the item aside without committing an empty replacement or a new decoding failure. Confirmed source changes SHALL take precedence over prior content.

#### Scenario: Partial read during history loading

- **WHEN** an older-history read lacks reliable text for a known message and a new message
- **THEN** Brief retains the known message and its attachments, keeps both items eligible for retry and imports the other valid messages

#### Scenario: A caption disappears

- **WHEN** a read cannot establish whether a previously stored caption was removed
- **THEN** Brief keeps the caption until WhatsApp confirms a change

#### Scenario: Confirmed changes

- **WHEN** WhatsApp confirms a shorter edit, a caption removal or a deletion
- **THEN** Brief applies the change to the same record and a stale read cannot restore the superseded content

### Requirement: Existing imports recover automatically

Brief SHALL revisit eligible imports during bounded background checks, even when chat previews remain unchanged. Brief SHALL use current evidence for the same account, chat and message. Brief SHALL respect the import window, local read choices, connection generation, retention decisions and retry limits. Diagnostics SHALL contain only counts and reason codes.

#### Scenario: Previously failed messages and missing captions

- **WHEN** WhatsApp supplies current content for a failed message, an incomplete caption or text that lost emojis
- **THEN** Brief repairs each existing record automatically and its Chat and search results reflect the corrected content
- **AND** another identical check creates no duplicate record or redundant content version

#### Scenario: An older message is unavailable

- **WHEN** a target lies beyond the current page and the bounded history read cannot reach it
- **THEN** Brief records an unresolved outcome, continues with other chats and leaves the original record intact
- **AND** an earlier readable version alone cannot authorize restoration

#### Scenario: An unread chat or interrupted check

- **WHEN** a chat is unread or the worker yields before completing its repair
- **THEN** Brief reads available messages without opening the chat or marking it read and resumes incomplete work without losing committed progress

#### Scenario: Connection or lifecycle changes

- **WHEN** the account disconnects, its generation changes or the record is deleted, purged or suppressed before commit
- **THEN** Brief discards the stale repair and cannot restore the content or cause a provider write

#### Scenario: Interactive captions and legacy history notices

- **WHEN** WhatsApp supplies an interactive caption or confirms that a failed import matches an empty history notice
- **THEN** Brief imports the caption or records the matching notice as empty at the source
- **AND** Brief does not create new notice records or replace readable messages with empty notices

### Requirement: WhatsApp acquisition diagnostics

Brief SHALL log local startup and compatibility outcomes for WhatsApp sync without provider identifiers, credentials or content. It SHALL report aggregate unread observations separately from history completion.

#### Scenario: A batch completes
- **WHEN** a sync reads a verified WhatsApp page
- **THEN** Brief records the runtime version, the batch result and the aggregate unread comparison or its unavailability

#### Scenario: The runtime is incompatible
- **WHEN** a compatibility check fails
- **THEN** Brief records a bounded failure category and preserves the original failure without a new provider request

### Requirement: Bounded older history continuation

Brief SHALL continue eligible older chats after a completed history batch within the existing scheduled page budget. It SHALL respect backoff, cancellation and early yield.

#### Scenario: More chats remain
- **WHEN** a completed history dispatch leaves other eligible chats
- **THEN** Brief requests the next bounded batch through the same account owner until the budget ends or no eligible chat remains

#### Scenario: The worker starts with no held rows
- **WHEN** a currently listed chat has live records and its older history remains eligible
- **THEN** Brief uses its stored timestamp range to resume history without a new message in that chat

#### Scenario: A repair has one page available
- **WHEN** multiple repairs are due and only one chat page can commit
- **THEN** Brief requests one repair and reports the remaining work

### Requirement: Direct message history replay

Brief SHALL skip new direct messages that match a live record under the other direct key type on account, message ID, timestamp and direction. It SHALL preserve existing records and exclude groups from this comparison.

#### Scenario: A direct message returns with a LID
- **WHEN** the same account already holds that message under a phone key with matching time and direction
- **THEN** Brief skips the new copy and keeps the existing record

### Requirement: Reversible local replay repair

An explicit repair SHALL verify the expected count, retain source versions and files, preserve explicit read choices and queue projection changes in the same transaction. It SHALL NOT delete provider messages or retry an outbound operation.

#### Scenario: The count changes
- **WHEN** the number of eligible pairs differs from the expected count
- **THEN** Brief changes no records

#### Scenario: The archived key returns
- **WHEN** a later import returns a locally archived key
- **THEN** Brief keeps the archived copy out of active reads

### Requirement: Listed recent gap without a timestamp

Brief SHALL retry listed recent gaps after their backoff even when no live stored row supplies a timestamp.

#### Scenario: A chat has no stored span
- **WHEN** a listed chat has a due recent gap without a stored span
- **THEN** the history worker includes that chat without inventing a timestamp or declaring completion

### Requirement: Album membership is kept from WhatsApp
When WhatsApp marks a message as a member of a media album, import SHALL store the album's identity on that message's source record, taken from WhatsApp's own album link in the same account and chat. Import SHALL NOT infer album membership from time, sender or media type. Reading the album link SHALL use the existing read-only acquisition operations and SHALL NOT open a chat, mark a message read, download media or add a helper operation. A message without an album link SHALL store none. A later import of the same message SHALL add or correct the album identity as a revision of that record.

#### Scenario: Album members imported
- **WHEN** import reads four photo messages that WhatsApp links to one album
- **THEN** each of the four source records holds the same album identity

#### Scenario: Message without an album link
- **WHEN** import reads a single photo message with no album link
- **THEN** its source record holds no album identity

#### Scenario: Earlier import without the field
- **WHEN** a message imported before this change is read again and WhatsApp links it to an album
- **THEN** the record gains the album identity as a new revision and no other field changes
