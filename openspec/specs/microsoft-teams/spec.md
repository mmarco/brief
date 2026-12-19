# microsoft-teams Specification

## Purpose

Brief stores Teams chats, channel posts and replies for an authorized Microsoft work account. It protects unread state and requires explicit authorization for message actions.

## Requirements

### Requirement: Acquire Teams history without provider changes

Brief SHALL discover accessible chats, teams and channels in the verified session. It SHALL page through direct, group and meeting chats, channel posts and replies within the selected window. It SHALL request older history from Teams for each selected conversation until it reaches the start of the selected window or the first message of the conversation. It SHALL keep a separate position for each conversation and resume from that position. It SHALL preserve native identity, revisions and reply context. A history read of a message that Brief already holds SHALL keep the saved mentions, files and reactions of that message. A read of the Teams web client's store SHALL keep the saved parent and time of a held message. At the same revision, it SHALL fill in the mentions, files and reactions of a message that only a history read saved. A selected conversation SHALL count toward completion only while Brief can read it. Background reads SHALL NOT change the read marker of a conversation other than the user's own self-chat and SHALL NOT send read receipts. Brief SHALL request older history for an account only after it has verified on that account, in the last 30 days, that the request leaves the read horizon unchanged. Brief SHALL clear the Teams client stores only while no other Microsoft account in its browser profile has Teams turned on. To request older history, Brief SHALL clear only the IndexedDB, the Cache Storage and the service worker of the Teams origin in its own browser profile, load the Teams client cold, open the user's own self-chat through the people search, observe a chat-service request that the verified Teams page sends, and send it again only in that page. Brief SHALL click the self-chat result only when the page is on the Teams origin and exactly 1 self-chat result shows. Brief SHALL keep the cookies and the sign-in of the Teams origin and SHALL change no other origin. A repeated request SHALL be a GET on the Teams origin, under the same chat-service root and region as the observed request, to the messages path of a conversation, with a changed path or query only. Brief SHALL request an older-page link from an answer only when the link passes the same check, names the same conversation and carries no query name other than `view`, `pageSize`, `startTime` and `syncState`. Credentials SHALL stay in the page. Brief SHALL NOT open a conversation other than the self-chat in the Teams interface. Brief's own requests on this path SHALL NOT include a write or a read marker.

#### Scenario: A page fails during import
- **WHEN** a history request fails after a committed batch
- **THEN** Brief resumes from the last committed checkpoint without duplicates or inferred deletions

#### Scenario: A reply arrives on an older post
- **WHEN** a new reply falls inside the window and its parent predates the window
- **THEN** Brief associates the reply with the native root and shows unavailable context if the root cannot be read

#### Scenario: Read safety is unknown
- **WHEN** a read path cannot preserve unread state or the provider response changes unexpectedly
- **THEN** Brief stops that path, reports incomplete coverage and preserves prior checkpoints

#### Scenario: Membership changes
- **WHEN** a previously accessible channel denies access
- **THEN** Brief reports access loss and does not infer message deletion

#### Scenario: A conversation holds more history than the Teams web client has loaded
- **WHEN** a selected conversation has messages inside the window that the Teams web client has not loaded
- **THEN** Brief requests the older pages from Teams and saves each message once
- **AND** Brief marks that conversation complete only after a page reaches the start of the window or Teams reports no older message

#### Scenario: An import stops between two conversations
- **WHEN** an import stops after one conversation is complete and before the next one is complete
- **THEN** the next run does not read the complete conversation again from its start
- **AND** the next run continues the incomplete conversation from its saved position

#### Scenario: The unread position was not verified for the account
- **WHEN** Brief has no successful unread-position check for the account, or the check found a changed position
- **THEN** Brief sends no request for older history
- **AND** Brief saves only what the Teams web client already holds and reports partial history

#### Scenario: Teams asks Brief to slow down
- **WHEN** Teams answers a history request with a rate limit
- **THEN** Brief waits for the time that Teams names before the next request and keeps the committed pages

#### Scenario: The import window grows
- **WHEN** the user selects a longer import window after conversations are complete for a shorter one
- **THEN** Brief continues each conversation from its oldest saved position to the new start of the window

#### Scenario: A history import loads the Teams client cold
- **WHEN** a run requests older history for an account
- **THEN** Brief first saves what the Teams web client already holds, then clears the IndexedDB, the Cache Storage and the service worker of the Teams origin in its own browser profile
- **AND** the cookies and the sign-in of the Teams origin stay, and no other origin changes
- **AND** Brief opens the self-chat through the people search and opens no other conversation
- **AND** Brief observes the chat-service request that the Teams page sends after the self-chat opens and sends the changed request in that page
- **AND** Brief returns no header value, cookie or token to Node and writes none to a log, an error or a report

#### Scenario: The Teams page sends no request to observe
- **WHEN** the Teams page sends no chat-service request within the observe time after the cold load
- **THEN** Brief stops the history read with a named error and sends no history request
- **AND** Brief keeps the saved messages and reports partial history

#### Scenario: The people search shows no unique self-chat result
- **WHEN** the people search shows no self-chat result, more than 1, or the page is not on the Teams origin
- **THEN** Brief clicks no result and sends no history request
- **AND** Brief keeps the saved messages, reports partial history and delays the next history read

#### Scenario: A history page holds a message that Brief already saved
- **WHEN** a history page returns a later revision of a message that Brief saved with mentions, files or reactions
- **THEN** Brief keeps the saved mentions, files and reactions of that message

#### Scenario: An older-page link points elsewhere
- **WHEN** an answer's older-page link names another origin, another root or region, or another conversation
- **OR** the link carries a query name other than `view`, `pageSize`, `startTime` and `syncState`
- **OR** the link is a link that this read of the conversation already requested
- **THEN** Brief does not request the link, stops that conversation for the run and keeps its saved position
- **AND** Brief does not save the link as the position of the conversation

#### Scenario: A cold store changes its unread fields by itself
- **WHEN** Brief checks the unread position after a cold load
- **THEN** Brief compares only after the unread fields of the store stay the same over 2 consecutive reads
- **AND** a change of the read conversation counts as a failed check, also when another conversation changed in the same way

#### Scenario: The store shows no read horizon for the test conversation
- **WHEN** the settled baseline of the test conversation holds neither `properties.consumptionhorizon` nor `properties.consumptionHorizonBookmark`
- **THEN** the unread-position check fails, Brief sends no request for older history and stores no check result

#### Scenario: The stored unread-position check is older than 30 days
- **WHEN** a run needs older history and the stored check of the account is older than 30 days
- **THEN** Brief checks the unread position again before any other request for older history

#### Scenario: A message that only a history page saved reaches the store read
- **WHEN** the next read of the Teams web client's store finds a message at the same revision as a message that only a history page saved
- **THEN** Brief keeps the saved parent and time of the message
- **AND** Brief saves its mentions, files and reactions, and the Inbox shows it when it mentions the user

#### Scenario: Another Microsoft account uses Teams in the same browser profile
- **WHEN** a run needs older history and another Microsoft account has Teams turned on
- **THEN** Brief does not clear the Teams client stores and sends no request for older history
- **AND** Brief saves what the Teams web client already holds and reports partial history

#### Scenario: Access to a selected conversation is gone
- **WHEN** Teams denies access to a selected conversation
- **THEN** Brief reports access loss and does not infer message deletion
- **AND** the conversation does not count toward completion and causes no further clear of the Teams client stores

#### Scenario: Teams answers an older-page link with an error twice
- **WHEN** a conversation stops twice in a row with a status error on the same saved older-page link
- **THEN** Brief removes that link, and the next read of the conversation starts at its newest page

#### Scenario: One history request does not answer in time
- **WHEN** a history request has no answer within its time limit
- **THEN** Brief stops that conversation for the run, keeps its saved position and continues with the other conversations

#### Scenario: The observed request is gone during a history read
- **WHEN** the Teams page loads a new document during a history read and the observed request is gone
- **THEN** Brief ends the history read for the run, keeps the committed pages and reports partial history

### Requirement: Channel posts and replies

Brief SHALL support creating and reading posts and replies in existing channels and editing and deleting the user's own posts and replies where permitted. Brief SHALL NOT create, modify or delete channels.

#### Scenario: Send a channel post or reply
- **WHEN** the user submits a new post or a reply in an existing channel
- **THEN** Brief verifies the account, team, channel and selected root before dispatch and never substitutes a new post for a reply

#### Scenario: Correct or remove a channel message
- **WHEN** the author edits or confirms deletion of a post or reply
- **THEN** Brief verifies the message ID, thread, revision, ownership and permission and leaves the channel unchanged

### Requirement: Explicit Teams message operations

Brief SHALL support new direct and group chats and messages in existing chats. The user SHALL be able to edit and delete their own messages where Teams permits. Brief SHALL support verified mentions, attachment send and download, reaction addition, change and removal, and explicit mark read and unread where available. It SHALL NOT offer conversation administration.

#### Scenario: Start a group chat
- **WHEN** the user confirms recipients and submits the first message
- **THEN** Brief verifies the exact recipients and sends through Teams only if they match

#### Scenario: Edit or delete a message
- **WHEN** the author submits an edit or confirms deletion
- **THEN** Brief verifies ownership, destination and revision and updates the same message only after Teams confirms the result

#### Scenario: A policy blocks an operation
- **WHEN** a requested operation is unavailable or the message belongs to another author who alone can edit it
- **THEN** Brief refuses the operation and preserves the provider record

#### Scenario: A file or mention cannot be verified
- **WHEN** the selected file or mentioned identity differs from the native draft
- **THEN** Brief blocks submission and reports any upload that already occurred

#### Scenario: Change a reaction or read marker
- **WHEN** the user selects a supported reaction or read state
- **THEN** Brief verifies the resulting provider state separately from local attention choices

### Requirement: Recover uncertain Teams actions safely

Brief SHALL persist a scoped attempt before each remote effect. It SHALL verify the account, target and requested result. It SHALL NOT automatically repeat an uncertain action.

#### Scenario: Teams shows Sending before a restart
- **WHEN** the app restarts without a confirmed result
- **THEN** Brief checks provider evidence without resending and blocks duplicate submission while the result remains uncertain

### Requirement: Search, People, priorities and Ask use scoped Teams evidence

Brief SHALL use the existing source, account mode, visibility, retention and deletion rules for all Teams results, counts and links. Ask SHALL remain read-only. Priority matching SHALL use the configured provider and separate default-off consent for earlier Teams context and sent replies.

#### Scenario: Inspect a search result or citation
- **WHEN** a user selects a Teams message from Messages search or an Ask citation
- **THEN** Brief opens the exact authorized message in context and supports return to the originating view
- **AND** an unavailable or deleted target exposes no stale body or file

#### Scenario: Resolve identities and groups
- **WHEN** a Teams participant matches a Contact by name only
- **THEN** Brief keeps the suggestion separate until qualifying evidence or explicit recognition exists
- **AND** Brief distinguishes observed participants from a current roster and never edits Teams membership

#### Scenario: Match a priority
- **WHEN** the user permits earlier messages for a priority decision
- **THEN** Brief limits context to eligible earlier turns in the same direct chat or rooted thread, excludes sent replies without consent and scores only the target
- **AND** withdrawal invalidates affected decisions and prevents future use of excluded evidence

### Requirement: Inspect content and expose only supported actions

Brief SHALL render inert message text and use stored attachment IDs and main-owned grants for file actions. Brief SHALL expose native actions only for verified destinations and supported permissions. Displayed participant names, emoji or file metadata SHALL NOT establish write access.

#### Scenario: Preview or transfer a file
- **WHEN** a message contains an attachment
- **THEN** Brief previews authorized held content, identifies unavailable files and revokes access on removal
- **AND** a transfer requires a verified operation and explicit user action, with separate upload and send outcomes

#### Scenario: An action loses support
- **WHEN** the account, permissions, target, reaction, mention or selected file cannot be verified
- **THEN** Brief suppresses the unavailable action or explains why the existing draft is blocked and performs no substitute write

### Requirement: Teams retains inline emoji without loading media

Brief SHALL preserve literal Unicode and recognized emoji alternatives from Teams rich text in their original order. Brief SHALL use the same conversion for supported Teams input paths. It SHALL exclude arbitrary image labels, active content and external image requests.

#### Scenario: Inline and standalone emoji

- **WHEN** Teams supplies a supported emoji image between words or as the only message content
- **THEN** Brief retains the corresponding emoji exactly once, with surrounding text intact

#### Scenario: Unknown image

- **WHEN** an image has an untrusted label or no supported emoji representation
- **THEN** Brief omits the label, makes no network request and treats uncertain loss as insufficient evidence to erase stored content

### Requirement: Teams permits verified extraction corrections at equal revision

Brief SHALL permit a local correction at the same native revision only when fresh authorized evidence reproduces the prior extraction and proves the correction. The exception SHALL preserve immutable message facts and citation history. Existing deletion precedence SHALL apply.

#### Scenario: Verified correction

- **WHEN** an accessible message has matching identity, author, parent, time and native revision and the old conversion exactly reproduces its stored body
- **THEN** Brief can commit the verified extraction improvement once on the same record without changing the provider revision or unrelated metadata

#### Scenario: Conflict or unavailable cache history

- **WHEN** evidence conflicts, the message is deleted or the selected cache lacks the item
- **THEN** Brief refuses the correction, preserves deletion and access restrictions and retains partial coverage where applicable
- **AND** no read marker, receipt or other provider change occurs

### Requirement: Distinguish a Teams pass from history coverage
Brief SHALL report current pass activity separately from coverage of the selected conversations. Brief SHALL preserve committed history when a pass reaches its limit or stops.

#### Scenario: Continue after interruption
- **WHEN** a new Teams worker starts after a failed pass
- **THEN** Settings shows active import and current counts without a stale stopped warning
- **AND** the scheduler acknowledgement alone cannot mark the pass complete or update the last successful import

#### Scenario: Bounded pass
- **WHEN** the worker exhausts its page budget with selected history remaining
- **THEN** Brief shows partial coverage and a next check time only if scheduled
- **AND** the next pass resumes at committed checkpoints without an account sign-in warning

#### Scenario: Selection changes
- **WHEN** a prior worker returns after a selection or generation change
- **THEN** its result cannot replace the current activity, counts or error

### Requirement: Protect Teams origin maintenance
Brief SHALL isolate Teams history maintenance from sibling work and preserve the existing shared-profile, GET-only and self-chat restrictions.

#### Scenario: Cold load with another feature active
- **WHEN** history requires a permitted Teams origin reset while another Teams target is active
- **THEN** Brief waits for protected work, pauses affected Teams targets and revalidates them after the reset
- **AND** Outlook targets retain their pages and session

#### Scenario: Unsafe reset
- **WHEN** another Microsoft account has Teams enabled in that profile or read safety cannot be established
- **THEN** Brief refuses the unsafe step and reports the specific limitation without claiming account sign-out

### Requirement: Verified Teams chat positions identify individual messages

Brief SHALL accept a stable read position only for the verified member of the selected direct, group or meeting chat. The position MUST identify the last message read in the same ordered message sequence. The latest message and the chat's read flag MUST agree with the position. Brief SHALL reject ambiguous positions, unsupported formats and evidence from other members.

#### Scenario: A settled position separates incoming messages
- **WHEN** the verified position equals the second of 3 ordered incoming messages and Teams confirms the third as the latest unread message
- **THEN** the first 2 are read and the third is unread
- **AND** a later verified position at the third message clears that unread status

#### Scenario: An uncertain position
- **WHEN** the position is missing, zero, malformed, unstable or inconsistent with the latest message or read flag
- **THEN** Brief makes no position-based observation for that chat
- **AND** the failure does not block other verified chats

#### Scenario: A manual reminder has no message target
- **WHEN** Mark as unread changes only a chat flag, count or unverified bookmark
- **THEN** Brief infers no individual unread message from that change
- **AND** Brief does not assign the reminder to the latest message

#### Scenario: A verified manual change identifies a boundary
- **WHEN** controlled checks prove a manual action identifies an exact boundary and a newer observation supplies that verified form
- **THEN** Brief applies it only to the covered messages, even if the position moved backward
- **AND** a subsequent verified read clears the corresponding source badges

### Requirement: Teams channel evidence stays within its proven scope

Brief SHALL keep chat positions separate from channel posts and reply threads. A channel, thread or post indicator alone SHALL NOT confer individual read status. Channel uncertainty SHALL NOT block verified chat updates.

#### Scenario: A channel has a read position without proven coverage
- **WHEN** a channel reports a position but its scope over individual posts or replies is unknown
- **THEN** Brief assigns no source badge from that position
- **AND** accessible posts and replies remain available under existing membership rules

#### Scenario: One thread changes independently
- **WHEN** an observation refers only to replies in one thread
- **THEN** it cannot change the parent post, another thread or another channel
- **AND** Brief requires independent proof before it can use the observation for any reply
