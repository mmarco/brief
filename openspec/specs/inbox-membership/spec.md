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
Inbox SHALL offer an Unread filter, opened from the sidebar at its own address (`/inbox/unread`), in every Inbox scope (All sources, Email only, Messaging only and each Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp, Slack and Teams source/account), with the number of unread Inbox items in that scope on the sidebar's Unread filter. Within the active 30-day window the user's read or unread choice in Brief SHALL take precedence for each item. Without a choice, Brief SHALL use Gmail's UNREAD label, Apple Mail and Outlook read flags, Slack read points or verified Teams read flags. Messages SHALL use verified incoming observations with its fixed start as fallback. WhatsApp SHALL use verified incoming observations only. The filter SHALL apply together with the selected Inbox mode's membership (Standard, or Prioritized under inbox-attention) before native-conversation grouping and newest-first cursor pagination, so a page holds up to 50 qualifying conversations and successive stable pages show each conversation exactly once. Unread SHALL NOT list a held unread record merely because it is unread: a record outside the selected mode's Inbox membership SHALL stay out of Unread and its counts and remain reachable through its conversation and existing destinations. The pressed Unread control SHALL identify the filter. Omit the routine scope line and its space. Keep the applicable bulk-read action and matching progress. The empty state SHALL explain where other unread messages remain available. The count SHALL be the scope's unread qualifying-message count; the page total SHALL separately count conversations with at least one such message. A grouped row SHALL use unread weight when any qualifying member is unread and can preview newer read context without counting it. The filter SHALL be kept in the Inbox address, so a reload, Back and a change of source or account keep it; an old `unread=1` address SHALL open it. A group whose qualifying item the user reads while the filter is on SHALL stay on the shown page until the list is next read, while the unread message count drops at once. The list is next read only by an explicit list read: Refresh, a page turn, Mark all read, leaving and reopening the view, or a change of source choice, account, view or mode. A refresh the user did not ask for (a committed sync, the read choice itself and its conversation-read job, another read-state change, the window regaining focus or a timer) SHALL NOT remove such a group from the shown page; it SHALL show the group as read, while that refresh still updates every other row, the counts and the page total. Its row SHALL retain unread weight if another qualifying member is unread. The selected reader SHALL not automatically switch targets. The filter SHALL change nothing at the provider and no stored Content.

#### Scenario: Unread filter per scope with count
- **WHEN** a Gmail account has 40 Inbox items, 3 of them unread, and the user opens Unread with that account selected
- **THEN** the sidebar's Unread count shows 3 unread messages, and Inbox lists their qualifying conversations in latest-held-message order, with a page total equal to the number of distinct conversations; under All sources the message count and qualifying groups cover every visible account's unread Inbox items

#### Scenario: Brief's own read choice wins
- **WHEN** the user opened an unread Gmail message in Brief and marked an eligible Messages message from before its account's unread start unread
- **THEN** the Unread filter leaves out the Gmail message and lists the Messages one, and both counts agree

#### Scenario: Slack unread from last_read
- **WHEN** Slack reports a DM read up to a point between two received messages, and a followed thread read up to its older reply while its channel is read to now
- **THEN** the Unread filter lists the DM's newer message and the thread's newer reply only, and after Slack reports both read the filter is empty

#### Scenario: Unread outside Inbox membership
- **WHEN** an ordinary unmuted Slack channel outside Inbox membership has unread messages, and an unread Gmail message is archived out of the Inbox
- **THEN** Unread does not list or count either, and both remain readable in their conversation or Content destination

#### Scenario: Scope is stated
- **WHEN** the user opens Unread with Prioritized and one WhatsApp account selected
- **THEN** the pressed Unread control identifies the filter, the selected account remains visible in Sources, and the routine scope line occupies no space

#### Scenario: Empty Unread explains where other unread messages are
- **WHEN** the selected scope has no unread Inbox message but a held channel message outside Inbox is unread
- **THEN** the empty state says there are no unread Inbox messages for this selection and that unread messages outside Inbox stay in their conversations, without claiming the account has nothing unread

#### Scenario: Outlook unread
- **WHEN** an Outlook Mail account has 12 Inbox messages, 2 of them unread in Outlook, and the user opens Unread with that account selected
- **THEN** the sidebar's Unread count shows 2 unread messages, and nothing is written to Outlook when the user reads them in Brief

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

### Requirement: Teams messages enter Inbox by eligibility

A received message of a direct, group or meeting chat in Teams SHALL be in Inbox. A channel message SHALL be in Inbox only when it is received and at least one of these holds in the latest held facts:
- it mentions the user with verified evidence;
- it is a reply in a discussion that the user follows.

The user SHALL follow a discussion when the user followed it in Brief, or when a held message of the discussion was sent by the user or mentions the user with verified evidence, and the user did not unfollow it in Brief. Teams gives no follow evidence, so this is the follow of the Teams Threads view. This is the rule of the requirement "Slack Inbox follows the user's own priorities", applied to Teams facts. Teams has no star, mute or VIP evidence, so those terms do not apply. A follow SHALL apply to every reply of the discussion, also to a reply that arrived before the user took part. The root post of a discussion SHALL enter Inbox only when it mentions the user. A message that the user sent SHALL NOT enter Inbox as received. A channel without an eligibility reason SHALL stay browsable from People and SHALL NOT enter Inbox.

#### Scenario: A direct chat message
- **WHEN** another person sends a message in a direct chat
- **THEN** the conversation is in Inbox

#### Scenario: An ordinary channel post
- **WHEN** another person posts in a channel, the post does not mention the user and the user takes no part in its discussion
- **THEN** the post is not in Inbox, and the channel shows the post when opened from People

#### Scenario: A verified mention
- **WHEN** a channel post mentions the user with verified evidence
- **THEN** the post is in Inbox

#### Scenario: A reply to the user's discussion
- **WHEN** another person replies in a discussion that the user started or replied in
- **THEN** the discussion is in Inbox and in Threads

#### Scenario: A reply before the user took part
- **WHEN** another person replies in a discussion, and the user replies in that discussion later
- **THEN** the earlier reply of the other person is in Inbox

#### Scenario: A reply after a mention
- **WHEN** a reply of a discussion mentions the user with verified evidence, and a later reply does not
- **THEN** both replies are in Inbox, and the root post is not in Inbox when it does not mention the user

#### Scenario: A discussion followed in Brief
- **WHEN** the user follows a discussion in Brief in which the user took no part
- **THEN** the replies of the discussion are in Inbox, and its root post is not

#### Scenario: An unfollowed discussion
- **WHEN** the user unfollowed a discussion in Brief and a new reply arrives that does not mention the user
- **THEN** the discussion does not enter Inbox

### Requirement: Read status covers the last 30 local dates everywhere

For Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp, Slack and Teams, Brief SHALL apply one read window before any local choice, source state or fallback.
The window SHALL include local midnight 29 dates before today and exclude local midnight tomorrow.
An older message or a message without a valid timestamp SHALL have no active read status, badge, unread count or read action.
Historical content SHALL remain available under its existing access rules.
This rule SHALL NOT erase original source fields or saved user choices.
All readers, counts, Chat, contact conversations, history, filters and Ask SHALL agree on message eligibility.

#### Scenario: The oldest eligible date

- **WHEN** one message arrives at the oldest midnight and another arrives 1 millisecond before it
- **THEN** only the first can be unread, even across a daylight saving change or a wider displayed date range

#### Scenario: An explicit choice expires

- **WHEN** a user marks an eligible message unread and its date leaves the window
- **THEN** the message leaves unread results and counts even if the source still reports it unread
- **AND** neither content nor provider state changes

#### Scenario: Mixed ages in one conversation

- **WHEN** one eligible member is unread and a second unread member is too old
- **THEN** the group has unread weight and counts only the eligible member
- **AND** after that member becomes read the older message cannot keep the group unread

### Requirement: Incoming chat status requires the correct source evidence

Within the window, Brief SHALL prefer an explicit local choice over the newest verified individual observation.
For iMessage only, a missing observation SHALL use the fixed start set 7 days before first activation.
Reconnect, reimport, removal and restoration SHALL preserve that start.
An outgoing message SHALL NOT acquire inferred unread status.

#### Scenario: Existing WhatsApp flags

- **WHEN** a chat has 371 incoming records with only the legacy fallback and 1 individually confirmed unread record
- **THEN** Brief shows 1 unread on first read without a sync or a mass local read choice
- **AND** when the source confirms that message as read, Brief shows 0

#### Scenario: A positive count without an identity

- **WHEN** WhatsApp reports 1 unread without individual evidence or a qualifying local choice
- **THEN** no message or chat badge appears and the chat is absent from Unread
- **AND** the chat remains available in All under the same membership rules

#### Scenario: Local choice and a source update

- **WHEN** an eligible WhatsApp message marked unread in Brief later receives a verified read observation
- **THEN** the local choice wins while eligible and the provider receives no write

#### Scenario: Missing Messages flag

- **WHEN** an eligible incoming iMessage has no local choice or source flag
- **THEN** the original account start still determines its fallback until a flag arrives or the record expires

### Requirement: Teams read evidence applies to eligible individual messages

Brief SHALL apply verified Teams evidence only to the matching live incoming message within the shared read window. Brief SHALL preserve explicit local choices, channel eligibility and the existing rules for grouping and counting unread messages. Without individual evidence or an eligible local choice, Brief SHALL show no unread badge.

#### Scenario: A quiet chat changes in Teams
- **WHEN** Brief commits a verified change for a message without a local choice
- **THEN** its badge, Unread membership and applicable counts reflect the same state on the next read
- **AND** Chat and Ask agree for the same eligible message and scope

#### Scenario: A local choice overrides a verified position
- **WHEN** the user marked an eligible message read in Brief and Teams places it after the read position
- **THEN** Brief keeps that message read and sends no provider write
- **AND** a local unread choice likewise wins over a source read while the message is eligible

#### Scenario: A boundary covers excluded messages
- **WHEN** a position spans an outgoing, deleted, inaccessible or expired message
- **THEN** the excluded message contributes no source unread badge or count
- **AND** a delayed observation cannot restore status outside the 30 local dates

#### Scenario: A channel post qualifies for Inbox
- **WHEN** a mention qualifies a channel post for Inbox but Teams supplies no verified individual status
- **THEN** the post stays in Inbox without a source unread badge
- **AND** a read position alone cannot add an otherwise ineligible post or reply to Inbox
