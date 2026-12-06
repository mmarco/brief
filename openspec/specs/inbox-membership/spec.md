# Inbox Membership Specification

## Purpose

Define which imported mail and chat records belong in Brief's Inbox, using the source's own Inbox membership for mail and message direction for chats while preserving every other imported record in Content.

## Requirements

### Requirement: Mail in Inbox follows source filing
Inbox SHALL show an imported Gmail message only when the latest committed labels include the provider's `INBOX` label and do not mark it as a draft. It SHALL show an imported Apple Mail message only when its latest committed mailbox is that account's Inbox, not a Sent, Drafts, Archive, rule destination, or Inbox subfolder. A message sent to the user's own address that the source delivered into its Inbox SHALL remain visible there. Brief SHALL use stored source membership, never a guess from the sender, unread state, message text, or whether the user has opened it.

#### Scenario: Gmail Skip the Inbox rule
- **WHEN** a Gmail filter delivers a received message without the `INBOX` label
- **THEN** Inbox omits it in All sources and the Gmail scope, while Content can still open it

#### Scenario: Gmail labels change
- **WHEN** a later successful source check records removal or addition of a message's `INBOX` label
- **THEN** that message leaves or enters Inbox accordingly, without being deleted or duplicated in Content

#### Scenario: Mail folders and self-addressed mail
- **WHEN** Apple Mail has messages in Inbox, Sent, Drafts, Archive, an Inbox subfolder, and a rule destination, and a self-addressed message is delivered into Inbox
- **THEN** Inbox shows the two messages in the account's Inbox and omits the others

#### Scenario: Apple Mail message moves
- **WHEN** a previously imported Apple Mail message moves into or out of the account's Inbox and the next source check completes
- **THEN** Inbox reflects the new mailbox without requiring a fresh import or removing the message from Content

### Requirement: Chat Inbox contains incoming messages
Imported iMessage and WhatsApp records SHALL qualify for Inbox only when the stored message direction is incoming. Outgoing messages SHALL remain available through Content and Contact conversations and as clearly labelled context in an Inbox group with a qualifying incoming message. Context SHALL not become a qualifying message or increase Inbox message counts. A group chat's incoming message SHALL be eligible regardless of who in the group sent it. A message proven deleted at source (Deleted at source, including a WhatsApp sender-deleted or deleted-for-me message) SHALL NOT qualify for active Inbox or Unread and SHALL NOT increase Inbox message counts, whatever its original direction; it SHALL remain readable, labelled Deleted at source, in Content, Search and new Ask retrieval under source-record-lifecycle.

#### Scenario: Two directions in one chat
- **WHEN** a chat contains an incoming message and an outgoing reply
- **THEN** only the incoming message qualifies and counts for Inbox, one grouped row can preview the latest held reply, and its reader, Content and the Contact conversation can show both

#### Scenario: Group and deleted message
- **WHEN** an incoming group message is later marked deleted by its sender and an outgoing group reply remains stored
- **THEN** the deleted message no longer qualifies or counts for active Inbox or Unread, the outgoing reply is available only as context or through its existing destinations, and the deleted message remains readable with its last acquired content, labelled Deleted at source, in Content, Search and new Ask retrieval

### Requirement: Every Inbox scope and count uses the same eligibility
Inbox SHALL offer All sources, Email only (Gmail, Apple Mail and Outlook Mail), Messaging only (iMessage, WhatsApp and Slack) and the available Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp and Slack source/account scopes, as one persisted source choice (inbox-filters). Within Standard, every Inbox scope SHALL apply the same existing membership rules before grouping by native conversation and newest-first cursor pagination; nonqualifying records SHALL neither create a group nor consume a page slot. A page SHALL contain at most 50 unique qualifying conversations. Inbox account counts, the Unread filter's count, the source menu's counts and the sidebar counts SHALL describe eligible messages, while page totals and ranges SHALL describe conversations and source coverage may separately report all stored Content. These units SHALL be labelled separately. A group scope (Email only, Messaging only) SHALL count exactly the sum of its visible member accounts. References to messages shown or omitted by Inbox membership describe qualifying messages; clearly labelled reader context follows inbox-conversations and does not change membership. A selected record or Inbox URL that no longer belongs to Inbox SHALL show an unavailable-in-Inbox state with a path to its Content detail when that record remains accessible, never promote it into a qualifying Inbox record. Held nonqualifying context is permitted only within a group with qualifying membership, not as an eligible direct record link. The Threads, Starred, Drafts and Sent views (inbox-filters) SHALL apply their own eligibility under the same source choice and SHALL NOT change Inbox membership.

Prioritized SHALL instead use the candidate expansion and attention buckets defined by inbox-attention. Within each mode, source/account scope, the All view or Unread filter, exact message counts, qualifying-group counts, lists, empty states and selected-record eligibility SHALL share that mode's rule before grouping and limits. A Prioritized-only held Slack record SHALL be readable there, while Standard SHALL explain its absence and provide a Content link. Standard account counts and the app-wide Inbox and Unread sidebar counts SHALL retain Standard membership; Prioritized SHALL separately label its bucket counts, including promoted Slack candidates.

#### Scenario: Sparse mixed feed
- **WHEN** many sent or automatically filed records sort between eligible messages from several accounts
- **THEN** a page holds up to its requested number of unique qualifying conversations, and successive stable pages show every qualifying conversation exactly once in latest-held-message order

#### Scenario: Counts and empty account
- **WHEN** a mail account has 100 imported records but only three in its source Inbox, and another account has only sent records
- **THEN** Inbox reports three eligible items for the first account, zero for the second, and retains the separate imported-record coverage without calling either account's stored total its Inbox count

#### Scenario: Slack workspace scope
- **WHEN** the user chooses a Slack workspace in the Inbox source picker
- **THEN** Inbox lists that workspace's qualifying conversations, its message count is the eligible message count, and its page total is the conversation count rather than the number of imported messages

#### Scenario: Stale selection and source picker
- **WHEN** the user follows an Inbox link to a sent or newly archived record, or opens the Inbox source picker
- **THEN** the direct record link explains that the record is unavailable in the selected Inbox mode, Content can open it if still accessible, and the picker offers All sources, Email only, Messaging only and only mail and chat sources

#### Scenario: Group scope
- **WHEN** the user chooses Email only with two Gmail accounts, one Apple Mail account and one Outlook Mail account connected
- **THEN** Inbox lists qualifying conversations from those four accounts only, newest first, and its message count equals the sum of their four account counts

#### Scenario: Different modes with explicit counts
- **WHEN** Standard contains three Slack items and Always rules add two held channel messages to Prioritized
- **THEN** Standard and its account count still report three, Prioritized counts its five candidates by bucket, and each mode's pages and reader follow its own eligibility

### Requirement: Inbox filtering preserves stored Content and source state
Inbox membership SHALL be a read of committed source facts, independent of Search indexing, Contact projection, privacy context, and Brief's local read/unread choice. It SHALL not delete or reimport records, write to a provider, or change what Search, Ask, Content, and Contact conversations can read under their existing eligibility rules. When a source is disconnected with retained data or temporarily unavailable, Inbox SHALL show the last committed eligible records with the source's actual freshness or access state; a pending deletion SHALL expose no records from that account.

#### Scenario: Retained data without source access
- **WHEN** a Gmail account is disconnected with data kept, Apple Mail access is denied, or retrieval is unavailable
- **THEN** Inbox uses the last committed membership and says that source data may be stale, without reconnecting, reading the provider, or claiming the current source Inbox is empty

#### Scenario: Read state and privacy context
- **WHEN** eligible rows have different local read states or personal, work, and ambiguous contexts
- **THEN** all remain eligible by the same source membership rule; read state and context affect only their existing presentation

#### Scenario: Pending deletion
- **WHEN** an account's imported data is pending deletion
- **THEN** neither All sources nor that account's Inbox scope lists its records or counts them as eligible

### Requirement: Slack Inbox follows the user's own priorities
Standard Inbox SHALL show an imported Slack message only when it is incoming (not sent by the user, not a system message) and at least one of these holds in the latest committed facts:
- it is in a DM or group DM;
- it is in a conversation the user starred in Slack;
- its sender is one of the user's VIPs in Slack, and its conversation is not muted;
- it mentions the user directly (not `@here`, `@channel` or `@everyone`);
- it is a reply in a thread the user follows, and its conversation is not muted.

A muted conversation SHALL contribute only direct mentions, unless it is starred. Slack's own algorithmic channel ranking SHALL NOT decide Inbox membership. A change in starred, muted, VIP or thread-following state recorded by a later check SHALL move messages into or out of Inbox without deleting or duplicating them.

This is Standard membership and SHALL continue to define the existing MCP inbox/unread filters. Prioritized alone SHALL support the held-message Always expansion in inbox-attention. Neither attention settings nor changing modes SHALL alter provider stars, mutes, VIPs, subscriptions or acquisition selection.

#### Scenario: Busy channel
- **WHEN** an imported, unstarred channel has 200 new messages, one of which mentions the user and three of which reply in a thread the user follows
- **THEN** Inbox shows those four, and Content shows all 200

#### Scenario: Muted channel
- **WHEN** a muted, unstarred channel has a direct mention of the user, an `@channel` announcement and a VIP's message
- **THEN** Inbox shows only the direct mention

#### Scenario: Star added later
- **WHEN** the user stars an imported channel in Slack and the next catalog read records it
- **THEN** that channel's incoming messages enter Inbox

### Requirement: Slack unread state comes from Slack
A Slack message in Inbox SHALL read as unread when it is newer than the user's last read point that Slack reports for its conversation, or for its thread when it is a thread reply. The Messages and WhatsApp unread start SHALL NOT apply to Slack. The user's own read or unread choice in Brief SHALL win over Slack's state, and Brief SHALL NOT write any read state to Slack.

#### Scenario: Read in Slack
- **WHEN** the user reads a DM in Slack and the next unread-count read records the new last read point
- **THEN** that DM's messages read as read in Brief's Inbox

#### Scenario: Marked unread in Brief
- **WHEN** the user marks a Slack message unread in Brief
- **THEN** it stays unread in Brief even after Slack reports it read, and Slack is not told

### Requirement: Inbox can show only unread items
Inbox SHALL offer an Unread filter, opened from the sidebar at its own address (`/inbox/unread`), in every Inbox scope (All sources, Email only, Messaging only and each Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp and Slack source/account), with the number of unread Inbox items in that scope on the sidebar's Unread filter and in the list head. An item SHALL count as unread by exactly the existing per-record unread rule: the provider's state (Gmail's UNREAD label, Apple Mail's read flag, Outlook's read flag, Slack's read points, and for Messages and WhatsApp the account's fixed unread start), overridden by the user's own read or unread choice in Brief. The filter SHALL apply together with the selected Inbox mode's membership (Standard, or Prioritized under inbox-attention) before native-conversation grouping and newest-first cursor pagination, so a page holds up to 50 qualifying conversations and successive stable pages show each conversation exactly once. Unread SHALL NOT list a held unread record merely because it is unread: a record outside the selected mode's Inbox membership SHALL stay out of Unread and its counts and remain reachable through its conversation and existing destinations. The list head SHALL say, in words, that Unread lists only unread messages in Inbox for the selected mode and source choice, and the empty state SHALL say that unread messages outside Inbox stay in their conversations. The count SHALL be the scope's unread qualifying-message count; the page total SHALL separately count conversations with at least one such message. A grouped row SHALL use unread weight when any qualifying member is unread and can preview newer read context without counting it. The filter SHALL be kept in the Inbox address, so a reload, Back and a change of source or account keep it; an old `unread=1` address SHALL open it. A group whose qualifying item the user reads while the filter is on SHALL stay on the shown page until the list is next read, while the unread message count drops at once. The list is next read only by an explicit list read: Refresh, a page turn, Mark all read, leaving and reopening the view, or a change of source choice, account, view or mode. A refresh the user did not ask for (a committed sync, the read choice itself and its conversation-read job, another read-state change, the window regaining focus or a timer) SHALL NOT remove such a group from the shown page; it SHALL show the group as read, while that refresh still updates every other row, the counts and the page total. Its row SHALL retain unread weight if another qualifying member is unread. The selected reader SHALL not automatically switch targets. The filter SHALL change nothing at the provider and no stored Content.

#### Scenario: Unread filter per scope with count
- **WHEN** a Gmail account has 40 Inbox items, 3 of them unread, and the user opens Unread with that account selected
- **THEN** the sidebar's Unread and the list head show 3 unread messages, and Inbox lists their qualifying conversations in latest-held-message order, with a page total equal to the number of distinct conversations; under All sources the message count and qualifying groups cover every visible account's unread Inbox items

#### Scenario: Brief's own read choice wins
- **WHEN** the user opened an unread Gmail message in Brief and marked a Messages message from before its account's unread start unread
- **THEN** the Unread filter leaves out the Gmail message and lists the Messages one, and both counts agree

#### Scenario: Slack unread from last_read
- **WHEN** Slack reports a DM read up to a point between two received messages, and a followed thread read up to its older reply while its channel is read to now
- **THEN** the Unread filter lists the DM's newer message and the thread's newer reply only, and after Slack reports both read the filter is empty

#### Scenario: Unread outside Inbox membership
- **WHEN** an ordinary unmuted Slack channel outside Inbox membership has unread messages, and an unread Gmail message is archived out of the Inbox
- **THEN** Unread does not list or count either, and both remain readable in their conversation or Content destination

#### Scenario: Scope is stated
- **WHEN** the user opens Unread with Prioritized and one WhatsApp account selected
- **THEN** the list head names Unread, says it lists unread messages in Inbox for Prioritized and that account, and shows the separately labelled conversation and unread-message counts

#### Scenario: Empty Unread explains where other unread messages are
- **WHEN** the selected scope has no unread Inbox message but a held channel message outside Inbox is unread
- **THEN** the empty state says there are no unread Inbox messages for this selection and that unread messages outside Inbox stay in their conversations, without claiming the account has nothing unread

#### Scenario: Outlook unread
- **WHEN** an Outlook Mail account has 12 Inbox messages, 2 of them unread in Outlook, and the user opens Unread with that account selected
- **THEN** the sidebar's Unread and the list head show 2 unread messages, and nothing is written to Outlook when the user reads them in Brief

#### Scenario: A read chat conversation stays while its read job finishes
- **WHEN** Unread page 1 shows two unread Messages conversations and the user chooses one, so Brief marks its whole conversation read and a later sync commits
- **THEN** the chosen row stays on the shown page, drawn read, the unread message count and the page total drop at once, the reader keeps the chosen conversation, and the other row is unchanged

#### Scenario: Refresh removes the read row
- **WHEN** the user then presses Refresh, turns the page or changes the source choice
- **THEN** the list is read again and the conversation no longer appears in Unread

### Requirement: Outlook Mail Inbox follows Outlook's Inbox folder
Inbox SHALL show an imported Outlook Mail message only when its latest committed folder is the account's Inbox folder and it is not a draft. This covers both Focused and Other, which are in the same Inbox folder. A message in any other folder SHALL stay in Content and SHALL NOT qualify for Inbox, whether that folder is Archive, a user folder, Sent Items or Drafts. A later check that records a move SHALL move the message into or out of Inbox without deleting or duplicating it.

#### Scenario: Archived in Outlook
- **WHEN** the user archives an Inbox message in Outlook and the next check records the move
- **THEN** the message leaves Brief's Inbox and stays in Content under Archive

#### Scenario: Focused and Other
- **WHEN** one message is in Focused and another in Other in Outlook's Inbox
- **THEN** both qualify for Brief's Inbox

### Requirement: Outlook Mail unread state comes from Outlook
An Outlook Mail message in Inbox SHALL read as unread when Outlook's read flag says it is unread. The user's own read or unread choice in Brief SHALL win over Outlook's flag, and Brief SHALL NOT write any read state to Outlook.

#### Scenario: Read in Outlook
- **WHEN** the user reads a message in Outlook and the next check records its read flag
- **THEN** it reads as read in Brief's Inbox and leaves the Unread filter

#### Scenario: Marked unread in Brief
- **WHEN** the user marks an Outlook message unread in Brief
- **THEN** it stays unread in Brief after Outlook reports it read, and Outlook is not told

### Requirement: Messages and WhatsApp unread starts once and lasts until read
Each iMessage and WhatsApp account SHALL have one fixed unread start, recorded the first time the account is activated, equal to that activation time minus seven days. An incoming message with no Brief read or unread choice SHALL read as unread when its source timestamp is at or after its account's unread start, and as read when it is earlier. The unread start SHALL never move afterwards: not as time passes, and not on Refresh, Retry, Reimport, a Disconnect that keeps data and a later reconnect, a Disconnect that deletes data and a later reconnect of the same account, a WhatsApp relink of the same number, a wider import window, an older-history request or a change of the Mac's clock. An account that was already connected when this rule first applies SHALL receive the moment it first applies minus seven days as its unread start, so its unread messages at that moment stay unread and its read ones stay read. A Brief read or unread choice SHALL always win over this rule. The rule SHALL apply to every place that shows or counts Messages or WhatsApp unread state: Inbox and Inbox Unread, sidebar and account counts, the Chat rail, conversation histories, Threads, Content, Contact conversations, the Ask thread pane, and Ask's `unread` filter. Applying the rule SHALL NOT write a Brief read choice, a choice revision, a provider read state, a read receipt or a typing or presence signal. Messages arriving while an import or a check runs SHALL follow the same rule. Outgoing messages SHALL keep their existing presentation and SHALL NOT qualify for Inbox.

#### Scenario: First connection seeds the previous seven days
- **WHEN** a Messages store is connected for the first time and holds incoming messages received 6 days 23 hours ago and 7 days 1 hour ago
- **THEN** the first is unread, the second is read, and Inbox Unread and its counts list only the first

#### Scenario: An unopened message passes seven days
- **WHEN** an incoming WhatsApp message received after the unread start is never opened and more than seven days pass
- **THEN** it is still unread in Inbox Unread, the Chat rail and its conversation, and its counts are unchanged

#### Scenario: A new message after the initial import
- **WHEN** the initial import has finished and a new incoming message arrives on a later check
- **THEN** it is unread until the user opens it or marks it read, however long that takes

#### Scenario: Reimport, keep-Disconnect and relink keep the start
- **WHEN** the user Reimports an account, or disconnects it keeping data and reconnects, or relinks the same WhatsApp number
- **THEN** the unread start is unchanged, every Brief read or unread choice is kept, and no message becomes unread or read because of the reconnection

#### Scenario: Delete and reconnect never reseed
- **WHEN** the user disconnects an account with Delete and later connects the same Messages store or WhatsApp number again
- **THEN** the account keeps its original unread start, and restored messages read as they would have without the Delete, with any Brief choice still held winning

#### Scenario: Older history requested later
- **WHEN** a later older-history request or a wider import window brings in incoming messages timestamped before the unread start
- **THEN** they read as read, and messages at or after the start keep their state

#### Scenario: Upgrade freezes the current view
- **WHEN** a profile with a connected Messages account is opened by the first build with this rule
- **THEN** the messages that were unread in the last seven days stay unread, older ones stay read, nothing changes visibly at that launch, and from then on none of them turns read by age

#### Scenario: A Brief choice wins either way
- **WHEN** the user marks a message from before the unread start unread, and opens an unread message after it
- **THEN** the first is unread and the second read, both survive relaunch, and neither is changed by later checks

#### Scenario: Other sources keep their provider state
- **WHEN** Gmail, Apple Mail, Outlook Mail and Slack messages are in the same Inbox scope
- **THEN** their unread state still comes from their provider's state overridden by Brief's choices, and the Messages and WhatsApp unread start does not apply to them

#### Scenario: Nothing reaches the source
- **WHEN** the unread start applies to an account's messages
- **THEN** no read receipt, read state, typing or presence signal is sent, and the Mac's Messages app and the phone show the messages as they did before
