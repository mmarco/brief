# inbox-filters Specification

## Purpose
Makes Inbox the one place to catch up. Its sidebar filters (Unread, Threads,
Starred, Drafts & Sent) and one persisted source choice cover mail and chats
together, and every list and count follows that choice.

## Requirements

### Requirement: One Inbox source choice scopes every filter and persists
The Inbox source menu SHALL offer these options, in order:
1. All sources.
2. Email only (Gmail, Apple Mail and Outlook Mail).
3. Messaging only (Messages, WhatsApp and Slack).
4. A separator, then each available Gmail, Apple Mail, Outlook Mail, Messages,
   WhatsApp and Slack source.

Choosing a single source with more than one account SHALL also offer an
Account choice, whose default is all of that source's accounts.

Each option SHALL show what the open view holds under that option, counted in
the open view's unit. A pending count SHALL be shown as pending, never as zero.

The source choice is one value for all of Inbox:
- It SHALL apply to All, Unread, Threads, Starred, Drafts and Sent, to their
  counts and to the sidebar counts.
- It SHALL persist across views, navigation and relaunch.
- A link that names a source or account SHALL open within that scope and SHALL
  become the current choice.
- It SHALL NOT scope Search, Ask, Today, People, Content or the Chat rail's own
  source selection. An Ask citation opens its thread beside the answer, not in
  Inbox, and SHALL leave the choice unchanged.
- An Inbox address that names a source which cannot be an Inbox choice (such as
  Apple Notes) SHALL open Content: the record it names, else that source's
  Content list. Such an address SHALL NOT change or save the choice, and SHALL
  NOT be rewritten to the saved choice.

If the saved choice names an account that is gone or being deleted, or a source
with no remaining accounts, Inbox SHALL fall back to All sources. A saved choice
that can no longer be read SHALL also fall back to All sources, and SHALL show a
visible notice. A retained disconnected account SHALL remain selectable while
its records are retained.

#### Scenario: Email only across filters
- **WHEN** the user chooses Email only on Unread and then opens Starred and Drafts & Sent
- **THEN** each view lists only Gmail, Apple Mail and Outlook Mail items, and each sidebar count agrees with its view

#### Scenario: Relaunch keeps the choice
- **WHEN** the user chooses one Gmail account and relaunches Brief
- **THEN** Inbox opens on that Gmail account, and the sidebar counts describe that account

#### Scenario: Account deleted
- **WHEN** the saved choice is a Slack workspace whose data the user then deletes in Settings
- **THEN** Inbox shows All sources without showing any row from that workspace, even briefly

#### Scenario: Link into another scope
- **WHEN** the source choice is Email only and the user opens an Inbox address that names a WhatsApp message
- **THEN** Inbox opens that exact message under WhatsApp, and WhatsApp becomes the current choice for every filter

#### Scenario: Ask citation leaves the choice
- **WHEN** the source choice is Email only and the user opens an Ask citation to a WhatsApp message
- **THEN** the thread opens beside the Ask answer, and Inbox still opens under Email only afterwards

#### Scenario: A non-Inbox source in an Inbox address opens Content
- **WHEN** the source choice is Messages and the user opens an Inbox address that names Apple Notes and a note
- **THEN** that note opens in Content, and Inbox still opens under Messages afterwards

#### Scenario: Menu counts
- **WHEN** Unread is open and the user opens the source menu
- **THEN** each option shows the unread qualifying messages it would show, and Email only plus Messaging only equals All sources for visible accounts

#### Scenario: Outlook Mail with two accounts
- **WHEN** a personal and a work Outlook Mail account are connected and the user chooses Outlook Mail
- **THEN** the menu offers an Account choice defaulting to both accounts, and choosing the work account limits every view and count to it

### Requirement: Each Inbox view has its own address and list head
Each view, and each state of the Unread and Starred filters on All, SHALL have
a stable address:

| View or filter state | Address |
|---|---|
| All | `/inbox` |
| All with Unread on | `/inbox/unread` |
| All with Starred on | `/inbox/starred` |
| All with Unread and Starred on | `/inbox/starred?unread=1` |
| Threads | `/inbox/threads` |
| Drafts | `/inbox/drafts` |
| Sent | `/inbox/sent` |

The list title SHALL be Inbox in every state of All. An existing `/inbox/unread`
or `/inbox/starred` address SHALL open All with that filter on. Where another
requirement names the Unread view or the Starred view, it SHALL apply to All
with that filter on.

Back, Forward and reload SHALL restore the view, its page and its selected
item. Old addresses SHALL open the equivalent view:
- `/inbox?unread=1` opens All with Unread on.
- `/chat` and `/chat/unread` open All with Unread on.
- `/chat/threads` opens Inbox Threads.
- `/chat/drafts` opens Inbox Drafts.

Opening one of these redirects SHALL keep the record or group it names, and
SHALL keep the source or account it names.

The list pane SHALL start with a title band. The view title SHALL use the Title role.
All SHALL omit the routine scope and count line, including when Unread is on. The list SHALL reserve no space for the omitted line. Drafts and Sent tabs and counts, specific notices and the eligible Standard Mark all read action SHALL remain available.

The subnav SHALL center Sources. Prioritized / Standard SHALL sit on the left
on All while Starred is off. Filters and the available Sort control SHALL sit as a group
on the right, with Sort at the end. Filters and Sort SHALL be icon buttons with
no visible label; each SHALL keep an accessible name and a tooltip. The Sources
trigger SHALL read "All sources" while the source choice is All sources. The
visible labels SHALL be in title case, except "All sources".
The subnav SHALL omit the standalone View and Attention rules triggers.
At the 444 CSS pixel list width the controls SHALL stay on one line.
Narrower panes SHALL keep all controls reachable without horizontal overflow.

Sources SHALL provide source and account selection, status, Inbox views and
Refresh Inbox in every view. Threads, Drafts, Sent and All with Starred on
SHALL keep one sort order (newest first) and omit the mode and Sort controls.

#### Scenario: Old Unread address
- **WHEN** the user reloads an old `/inbox?source=gmail&unread=1` address
- **THEN** All opens with the Unread filter on, Gmail as the source choice and the same item selected

#### Scenario: Old Chat address
- **WHEN** the user opens `/chat/threads`
- **THEN** Inbox Threads opens under the current Inbox source choice, and message conversations remain in the sidebar

#### Scenario: Toolbar per view
- **WHEN** the Unread filter is on and the user turns the Starred filter on
- **THEN** Prioritized / Standard and Sort disappear, the list title stays Inbox, both filters show as active, and Sources and Filters remain in the subnav

#### Scenario: Old Starred address
- **WHEN** the user reloads a saved `/inbox/starred` address
- **THEN** All opens with the Starred filter on, the Filters button shows the count 1, and the same item selected

#### Scenario: Attention rules from the toolbar
- **WHEN** any Inbox view is open
- **THEN** the toolbar holds no Attention rules button, and the People filter popup holds the Attention settings action (inbox-attention)

#### Scenario: One toolbar line at the reference width
- **WHEN** All is open at a 1440 CSS pixel window with the list pane at its 444 CSS pixel reference width
- **THEN** Prioritized / Standard, "All sources", the Filters icon and the Sort icon are on one line, the Sources trigger is centered, and the 2 icons end at the right inset without clipping

#### Scenario: All title line

- **WHEN** All opens with a Gmail account available for New message
- **THEN** the first list band shows Inbox, and Send via in the sidebar-opened composer offers the eligible Gmail account
- **AND** All shows no routine scope and item-count subheading

#### Scenario: Compact Unread list head

- **WHEN** the user enables Unread in Prioritized or Standard
- **THEN** the routine membership explanation, aggregate counts and their layout space disappear
- **AND** current matching progress or a relevant list notice remains visible when applicable

### Requirement: Unread offers Mark all read for the current source choice

Standard Unread SHALL offer Mark all read at its default date range when Starred, People and Attachments filters are clear. Prioritized SHALL omit this source-wide action.

Mark all read SHALL save only Brief's local read choices. It SHALL NOT change a
provider read point, a read receipt or Slack's last-read data.

Its progress and outcome SHALL be reported truthfully:
- Large operations SHALL report progress and SHALL be cancellable.
- A partial failure SHALL report what was not marked.
- Retrying SHALL be safe.
- A message that arrives after invocation SHALL stay unread.

#### Scenario: Mark all read in one workspace
- **WHEN** the source choice is one Slack workspace and the user marks all read
- **THEN** that workspace's unread Inbox messages become read in Brief, other accounts keep their unread state, and no Slack read point changes

#### Scenario: Message arrives during Mark all read
- **WHEN** a new unread message arrives while Mark all read is running
- **THEN** the original messages are marked read and the new message stays unread

#### Scenario: Narrowing filter withholds Mark all read
- **WHEN** the Attachments filter is on and the user turns the Unread filter on
- **THEN** Mark all read is not shown, and it returns when the filter is turned off

### Requirement: Starred lists conversations starred in a source or in Brief
Starred SHALL list every held conversation in the source choice that has at
least one star, whether or not it belongs to Inbox membership. A conversation
has a star when it has any of these:
- A source star that no Brief choice removed:
  - Gmail's STARRED label on a held message;
  - Apple Mail's flag on a held message;
  - Outlook's flag on a held message;
  - Slack's starred conversation;
  - a WhatsApp starred message acquired for a held message.
- An exact-message star (message-stars) on a held live message, using its
  effective star. A synced Gmail or Outlook message star is that message's
  source star, not a second star.
- A Brief conversation star.

A source star that a Brief-local "not starred" choice removed (see "A
conversation star is one Brief choice") SHALL NOT list the conversation, SHALL
NOT be named as an origin and SHALL NOT count in the Starred count. The Starred
list, its count, the row and reader controls, Chat Favorites and the attention
star facts SHALL all use the same effective star.

Order and paging:
- Rows SHALL be grouped by native conversation, with the existing
  account-scoped identity. There SHALL be no separate top-level section for
  individual messages or for favorite conversations.
- Rows SHALL be ordered by latest held message, newest first.
- Rows SHALL be paged by cursor, 25 per request and at most 50 per response.

What a row shows:
- The row's star control SHALL be set, whatever the star's origin. The user
  SHALL be able to remove the star from the row. One message's star also
  changes from the message's own Star.
- Line 3 of the row SHALL name every origin, for example "Starred in Gmail",
  "Flagged in Apple Mail", "Flagged in Outlook", "Starred channel in Slack" or
  "Starred in Brief". It SHALL add "Not synced" when any of the group's message
  stars is not synced.
- A row whose conversation has one or more starred messages SHALL say how many
  (for example "2 starred messages") and SHALL expose each starred message,
  newest first, with its sender, time and a short excerpt. Each SHALL be
  reachable by keyboard and SHALL open the reader at that exact message. The
  group's starred messages SHALL be read on demand in pages of at most 50.

Opening the row itself SHALL select the conversation's latest starred held
message, or its latest held message when the star is on the conversation.

Rows SHALL NOT appear from:
- records that are deleted, retained Deleted at source, or whose account is
  pending deletion;
- Outlook messages that are no longer in a held folder;
- Slack system events.

Unknown source star state SHALL be distinct from not starred. This includes a
source whose stars were never acquired, or an older Gmail profile before its
labels are read. Starred SHALL say which sources' stars are not yet known, and
SHALL NOT imply that the source has none. A source with no stars of its own
(Messages) SHALL say so in its empty state. The empty state SHALL explain how to
star a conversation or a message in Brief.

#### Scenario: Mixed stars
- **WHEN** a Gmail thread has a starred message outside the Gmail Inbox, a Slack channel is starred in Slack, an iMessage conversation has a Brief star and a WhatsApp chat has one starred message
- **THEN** Starred lists all four conversations, newest first, each naming its origin and each with a set star control that the user can remove

#### Scenario: Two starred messages in one conversation
- **WHEN** the user stars two messages in one Slack channel that has no conversation star
- **THEN** Starred shows one row for the channel saying "2 starred messages", lists both messages, and choosing either opens the reader at that exact message

#### Scenario: Starred message and conversation favorite together
- **WHEN** a WhatsApp chat is a Brief Favorite and also has one starred message
- **THEN** it appears once, naming "Starred in Brief" and "1 starred message", and opening the listed message selects that message

#### Scenario: Messages only
- **WHEN** the source choice is Messages and nothing has a Brief star
- **THEN** Starred is empty and explains that Messages has no stars of its own and how to star a conversation or a message in Brief

#### Scenario: Star removed in the source
- **WHEN** a later Gmail check reports the STARRED label removed from the only starred message of a thread with no Brief star and no pending local choice
- **THEN** the thread leaves Starred on its next read, and its records remain in Content

#### Scenario: Not synced star
- **WHEN** an Outlook message star is Not synced
- **THEN** its conversation is listed with "Not synced", and the message keeps its local star

#### Scenario: Flagged in Outlook
- **WHEN** an Outlook message in Archive is flagged in Outlook
- **THEN** its conversation is listed in Starred with "Flagged in Outlook", and that message's own Star shows it starred

#### Scenario: Source star removed in Brief
- **WHEN** the user removed the star of a channel starred in Slack and that channel has no other star
- **THEN** Starred does not list the channel, the Starred count does not include it, and the next Slack check does not list it again

### Requirement: A conversation star is one Brief choice
Each Inbox conversation SHALL have one star control on its row, in every view.
The control SHALL be set when the conversation has a star of any origin (see
"Starred lists conversations starred in a source or in Brief") and SHALL be
not set otherwise. No read-only star SHALL replace the control or stand beside
it.

The reader of a Slack, WhatsApp or Messages conversation SHALL show that same
conversation star. The reader of a Gmail, Outlook Mail or Apple Mail
conversation SHALL show one star: the exact-message star of the selected
message (message-stars). That reader SHALL NOT show a conversation star. The
row control SHALL follow the selected message's star as it follows a star of
any other origin.

Where the control shows:
- The row control SHALL be a direct star button beside More. A not-set star
  SHALL appear on row hover, keyboard focus or a coarse pointer. A set star
  SHALL stay visible.
- The reader SHALL offer Star and Remove star with the S shortcut. In a mail
  reader, S SHALL star or unstar the selected message only. S SHALL act in the
  Inbox reader only; a mail thread in the Assistant, on a Contact page or in
  Knowledge SHALL NOT take S.

Remove star SHALL remove every star of the conversation in Brief:
- It SHALL remove the Brief conversation star.
- It SHALL unstar each held live Gmail or Outlook message of the conversation
  whose effective star is on, through message-stars. Each of those messages
  SHALL show Saving, Synced or Not synced as message-stars defines.
- It SHALL record a Brief-local "not starred" choice for each held live Apple
  Mail or WhatsApp message of the conversation that the source starred, and
  for a Slack conversation that Slack starred. It SHALL send nothing to those
  sources.
- It SHALL remove each Only in Brief message star of the conversation.

Star on a conversation that is not starred:
- For a Gmail or Outlook conversation, it SHALL star the latest held live
  message of the conversation through message-stars, with that message's sync
  status.
- For an Apple Mail conversation, it SHALL set a Brief-local mark on that
  account's native mail thread, or on the message when it has no thread.
- For a Messages, WhatsApp or Slack conversation, it SHALL add that
  conversation's Brief-local Chat Favorite. Adding or removing either SHALL
  change the other.
- It SHALL remove a Brief-local "not starred" choice on the conversation.

How the choice behaves:
- The choice made in Brief SHALL win in Brief. A later source check SHALL NOT
  restore a star that a Brief-local "not starred" choice removed. That choice
  SHALL stay until the user stars the conversation, or that message, again in
  Brief.
- Brief SHALL send a provider write only for Gmail and Outlook, only after
  the user's Star, Remove star or Retry, and only with the account's star-sync
  consent. Without that consent the choice SHALL stay with Not synced and the
  reason that message-stars defines.
- While a Brief-local "not starred" choice hides a source star, the control
  SHALL say so in its tooltip and accessible description, for example
  "Still starred in Slack" or "Still flagged in Apple Mail". Brief SHALL NOT
  claim that the source changed.
- The choice SHALL persist across relaunch.
- It SHALL NOT change Inbox membership, read state or stored Content.
- It SHALL survive a retained Disconnect, with no provider write.
- It SHALL be removed with its account's data when that is deleted.
- An account pending deletion SHALL refuse a new choice.
- A failed save of the choice in Brief SHALL restore the previous state and
  offer Retry. A failed provider write SHALL keep the choice and show Not
  synced.

#### Scenario: Star a WhatsApp conversation in Inbox
- **WHEN** the user stars a WhatsApp conversation from its Inbox row and then opens the Chat rail
- **THEN** the conversation appears under Chat › Favorites, appears in Starred with "Starred in Brief", and WhatsApp is unchanged

#### Scenario: Star a mail thread and relaunch
- **WHEN** the user stars a Gmail thread from its Inbox row on an account that granted star sync and Gmail accepts the change
- **THEN** the latest held message of the thread shows starred and Synced, the thread is in Starred with "Starred in Gmail" after relaunch, and no other message is changed

#### Scenario: Remove a Gmail star from the row
- **WHEN** a Gmail thread has two messages starred in Gmail and the user chooses Remove star on its Inbox row
- **THEN** the row control is not set at once, Gmail receives one unstar write for each of the two messages, the thread leaves Starred, and the next Gmail check finds neither message starred

#### Scenario: Remove a Slack star from the row
- **WHEN** a channel is starred in Slack and the user chooses Remove star on its Inbox row
- **THEN** the channel leaves Starred and Chat › Favorites, nothing is sent to Slack, the control's tooltip says "Still starred in Slack", and the channel stays not starred in Brief after the next Slack check

#### Scenario: Remove an Apple Mail flag from the row
- **WHEN** a message is flagged in Apple Mail and the user chooses Remove star on its conversation's Inbox row
- **THEN** the conversation leaves Starred, that message's own Star shows not starred, and Mail is unchanged

#### Scenario: Star again after a Brief-local removal
- **WHEN** the user removed a Slack-starred channel's star in Brief and then chooses Star on its row
- **THEN** the channel is in Starred with "Starred in Brief" and "Starred channel in Slack", and nothing is sent to Slack

#### Scenario: No star-sync consent
- **WHEN** the user chooses Remove star on a thread starred in Gmail on an account without the star-sync grant
- **THEN** the row control is not set, the row says "Not synced" where the conversation is still listed, the message offers "Review Google permissions", and no Gmail write is made until the user grants the permission and chooses Retry

#### Scenario: Save fails
- **WHEN** saving a conversation star fails because the database is busy past its retry budget
- **THEN** the star returns to its previous state, a Retry is offered and Starred does not change

#### Scenario: S in a mail reader stars the selected message
- **WHEN** an older message of a Gmail thread is selected in the reader and the user presses S
- **THEN** that message shows starred with its sync status, no other message changes, and the thread's Inbox row star is set

#### Scenario: One star in a mail reader
- **WHEN** a Gmail, Outlook Mail or Apple Mail conversation opens in the Inbox reader
- **THEN** the header shows one star control, the selected message's, and no star on its first line

#### Scenario: Another message of the thread is starred
- **WHEN** a mail thread is starred through a message that is not the selected one
- **THEN** the reader's star is not set, the row star is set, and the user can remove every star from the row

### Requirement: Drafts & Sent lists drafts and sent messages from every source
Drafts & Sent SHALL have two tabs, Drafts and Sent, each with its own address,
count and cursor pages of 25.

Drafts SHALL list, under the source choice, newest first:
- Brief's local chat drafts. These SHALL open in their editable local composer,
  which saves on this Mac, and SHALL offer no Send that cannot complete.
- Gmail DRAFT messages and Outlook drafts in a held folder. These SHALL offer Edit draft, which opens a local copy in the shared composer. If a copy is active, it SHALL resume that copy. They SHALL keep Open in Gmail or Open in Outlook while the provider draft is available.
- Apple Mail messages in a Drafts mailbox. These SHALL keep Open in Apple Mail. If Brief supports import for the Apple Mail draft, it SHALL use the same local copy flow.
- Private mail preparation not yet represented by a current imported provider draft. It SHALL say "Saved in Brief" and open its existing logical composer, whose save state identifies any pending or failed provider save. A verified provider write binding SHALL present the logical draft once. Ambiguous bindings SHALL remain separate with a conflict state. An active local copy with a verified import origin SHALL appear once as Saved in Brief. If Brief still holds the original, the row SHALL retain its provider-open action.

Sent SHALL list, under the source choice, newest first:
- imported outgoing Messages, WhatsApp and Slack messages;
- Gmail messages with the SENT label;
- Apple Mail messages in a Sent mailbox;
- Outlook Mail messages in the Sent Items folder.

Each Sent row SHALL open its conversation or mail thread with that message
selected.

Each row SHALL lead with its recipient ("To …"). It SHALL show the subject when
there is one, an excerpt, its source and account, and where it lives: "Saved in
Brief", "Draft in Gmail", "Draft in Apple Mail", "Draft in Outlook" or "Sent". Private mail preparation SHALL use "Saved in Brief", and private send attempts SHALL never be represented as imported Sent messages.

Opening a Drafts or Sent row SHALL NOT mark anything read.

A source with nothing held SHALL show an empty state that does not imply the
source has no drafts or sent mail. This covers Gmail drafts outside the import
window, and an Apple Mail account whose Sent mailbox is not imported.

#### Scenario: Mixed drafts
- **WHEN** the user has a Slack local draft, a WhatsApp local draft and a Gmail draft held in Brief
- **THEN** Drafts lists all three newest first, the two local drafts open editable with "Saved on this Mac", and the Gmail draft offers Edit draft and Open in Gmail

#### Scenario: Reopen an imported email draft
- **WHEN** the user opens a provider draft in Brief, saves edits and returns to Drafts after restart
- **THEN** Drafts lists the active copy once as Saved in Brief and reopens its last saved revision
- **AND** the provider-open action opens the original if the provider draft is still available

#### Scenario: Sent under Messaging only
- **WHEN** the source choice is Messaging only
- **THEN** Sent lists only imported outgoing Messages, WhatsApp and Slack messages, and no Gmail, Apple Mail or Outlook Mail sent message

#### Scenario: Localized Apple Mail folders
- **WHEN** an Apple Mail account files sent mail in a mailbox whose decoded path is "Sent Messages" or "[Gmail]/Sent Mail"
- **THEN** those messages are listed in Sent, and messages in other mailboxes are not

#### Scenario: Outlook draft and sent
- **WHEN** an Outlook Mail account holds a draft in Drafts and a message in Sent Items
- **THEN** Drafts lists the draft as "Draft in Outlook" with Edit draft and Open in Outlook, and Sent lists the sent message, which opens its conversation with it selected

#### Scenario: Private recovery while indexing is unavailable
- **WHEN** a provider save failed before import and Brief restarts while Search is unavailable
- **THEN** Drafts shows the recovered private preparation as "Saved in Brief", and it opens the existing logical composer, which shows the provider-save failure, without inventing imported mail

#### Scenario: Rotating Apple draft identity
- **WHEN** a verified native replacement changes its stored message identity and acquisition observes it later
- **THEN** the verified private binding follows the successor without merging another same-subject draft or changing source-record identity rules

### Requirement: Threads in Inbox follows the source choice
Threads SHALL show the relevant-discussion feed defined by chat-catch-up for the
Messages and Slack accounts within the Inbox source choice.

Scopes with no threads:
- Under Email only, or a single Gmail or Apple Mail source, Threads SHALL show
  an empty state. It SHALL explain that mail threads stay together in their
  conversation in Inbox, and SHALL offer to show Messaging only. It SHALL do so
  without reading the feed.
- Under WhatsApp alone, Threads SHALL explain that WhatsApp replies are quotes
  read within the conversation.

Opening a thread SHALL show its original and replies in the Inbox reader, with
the existing native reply, read and file behaviour.

#### Scenario: Email only
- **WHEN** the user opens Threads with Email only chosen
- **THEN** the empty state explains mail threads and offers Show Messaging only, and no thread read is issued

#### Scenario: Messaging only
- **WHEN** the source choice is Messaging only and a Slack thread mentions the user while an iMessage discussion is followed
- **THEN** both appear in Threads, each naming why it is there, its original and its latest two replies

### Requirement: Inbox All and Unread open in Prioritized by default

When an All or Unread list address specifies no mode, Inbox SHALL select Prioritized. Standard SHALL remain selectable. Each explicit mode SHALL survive reload and history navigation. Threads, Starred, Drafts and Sent SHALL keep their own views.

#### Scenario: Open Inbox from the left navigation

- **WHEN** the user opens All or Unread from the left navigation without an explicit mode
- **THEN** Inbox shows Prioritized on the first render and uses the selected source and filters

#### Scenario: Return to a Standard visit

- **WHEN** the user selects Standard and reloads or returns to that visit through history
- **THEN** Inbox shows Standard with that visit's filters and selected item

#### Scenario: Open an existing message link

- **WHEN** the user opens an existing Standard message link with no mode in its address
- **THEN** Inbox opens the linked message in Standard with its existing source and selection

### Requirement: Prioritized shows the attention sections without introductory copy

The Prioritized center pane SHALL omit the sentence “A message waits in Needs your attention until you reply or mark it done.” Prioritized SHALL show the waiting groups, the two secondary sections, their counts, empty and error states, and current matching progress as defined in inbox-priorities.

#### Scenario: Open Prioritized

- **WHEN** the user opens Prioritized
- **THEN** the waiting list appears without the introductory sentence

### Requirement: The Filters row holds the Inbox filters
The Filters button SHALL open and close a Filters row directly under the
subnav. The row SHALL hold, in this order, the filters available in the view:
1. The Unread filter, on All only.
2. The Starred filter, on All only.
3. The People filter, on All only, once it is available.
4. The Attachments filter, labelled “Attached”, on All only, once it is available.
5. The date range, on All, Unread, and Starred.
6. A small × icon button at the end of the row, shown while at least 1 filter is active. When the date picker is present, the button SHALL sit immediately to its right. At the 444 CSS pixel list width, all filters and the clear button SHALL fit on one line. At narrower widths, the picker and clear button SHALL stay together. The button SHALL have a visible keyboard focus indicator and the tooltip and accessible name "Clear filters".

Unread and Starred SHALL be toggle buttons with a pressed state. Starred SHALL
show the filled star glyph before its label.

What each toggle does:
- Unread on SHALL narrow the list to conversations with an unread qualifying
  message, by the existing Unread rule. Prioritized / Standard, Sort, People
  and Attachments SHALL work as they did on the Unread view.
- Starred on SHALL list every held starred conversation in the source choice,
  whether or not it belongs to Inbox membership, as "Starred lists
  conversations starred in a source or in Brief" defines. It is the one filter
  that can add rows.
- Unread and Starred on together SHALL list the starred conversations that
  hold an unread message. Any unread held message of the conversation counts,
  also one that is outside Inbox membership, because the Starred list is not
  limited to the Inbox. This list can therefore show a conversation that the
  Unread count does not include.
- While Starred is on, People and Attachments SHALL show as unavailable with
  the reason "Not available with Starred", and turning Starred on SHALL clear
  them. Turning Starred off SHALL make them available again.
- Turning a toggle on or off SHALL open page 1 and SHALL keep the source
  choice. It SHALL update the active Inbox visit without adding a Back step,
  as app-navigation-history requires for filters. Reload SHALL keep the
  toggles.
- A selected item that the new list does not hold SHALL stay open in the
  reader.

Counts:
- The Unread and Starred toggles SHALL show no count. Each toggle's visible
  label and accessible name SHALL be its name only.
- The Sources menu and the sidebar SHALL keep their counts. A pending or
  unavailable count SHALL NOT stop a toggle from working.

Threads, Drafts and Sent SHALL show none of these 4 filters.

The source and account choices SHALL be in Sources in the subnav.

A filter is active when it narrows the list: a source choice other than All
sources, Unread turned on, Starred turned on, a People choice (one Contact or
Favorites), the Attachments filter turned on, or a date range other than the applicable default. Each SHALL count once. The Attention settings action in the
People popup is not a filter and SHALL NOT count. An active
filter's trigger SHALL name its value and use Outline, Hover Wash and Ink at rest.
Hover and keyboard focus SHALL use the design system's Press Blue treatment. The Filters button SHALL be an icon button. It SHALL show the number of active
filters beside its icon and SHALL show no number when none is active. Its
accessible name SHALL be "Filters" with no active filter and SHALL include the
number otherwise ("Filters, 2 active").

Brief SHALL remember in the profile whether the Filters row is open, across
views, navigation and relaunch. While the row is closed, the Filters badge SHALL keep the active filter count.
Sources SHALL name the active source or account in its label, and SHALL read "All sources" while none narrows the list. Unread, Starred,
People and Attachments SHALL retain their names and states when the row opens.
Opening an address that has Unread or Starred on SHALL NOT open a closed row;
the Filters badge SHALL show the count.

"Clear filters" SHALL set the source choice to All sources and SHALL clear the
Unread, Starred, People and Attachments filters. It SHALL reset the date range to the resulting mode default and keep the filters row open. It SHALL NOT change the view,
Prioritized / Standard or the Sort choice.

#### Scenario: Source menu in the Filters row
- **WHEN** the user chooses Email only in Sources
- **THEN** every view, count and sidebar count follows Email only exactly as before, the source trigger reads Email only with the selected filter treatment, and the Filters button shows 1

#### Scenario: Closed row keeps the scope visible
- **WHEN** the source choice is one Gmail account and the user closes the Filters row and relaunches Brief
- **THEN** the Filters row stays closed, the Filters button shows 1, and Sources names the Gmail account

#### Scenario: Clear filters
- **WHEN** the source choice is Messaging only, a Contact is chosen in People, and the user activates Clear filters
- **THEN** the source choice becomes All sources, the Sources trigger reads "All sources", the People filter clears, the list returns to page 1, and Prioritized / Standard and Sort keep their values

#### Scenario: Turn Unread on
- **WHEN** All is open in Prioritized with a Contact chosen in People and the user turns Unread on
- **THEN** the list shows that Contact's unread conversations in Prioritized, the address is `/inbox/unread`, the Filters button shows 2, and Back leaves Inbox as it did before the toggle

#### Scenario: Starred adds rows
- **WHEN** a Gmail message is starred and archived, and the user turns Starred on
- **THEN** the list shows its conversation, newest first with the other starred conversations, and Prioritized / Standard and Sort are not shown

#### Scenario: Unread and Starred together
- **WHEN** 6 conversations are starred, 2 of them hold an unread message, and the user turns Unread and Starred on
- **THEN** the list shows those 2 conversations, Starred still counts 6, and Mark all read is not shown

#### Scenario: Starred makes People unavailable
- **WHEN** a Contact is chosen in People and the user turns Starred on
- **THEN** the People filter clears, People and Attachments show as unavailable with "Not available with Starred", and both work again after Starred is turned off

#### Scenario: Count unavailable
- **WHEN** the reader worker restarts while the Starred count is first read
- **THEN** the Starred toggle shows no number rather than zero, and turning it on loads the list with its own loading and error states

#### Scenario: Toggles without counts
- **WHEN** the Filters row is open and Brief holds 40 unread qualifying messages and 3 starred conversations under the source choice
- **THEN** the toggles read "Unread" and "Starred" with no number, their accessible names are "Unread" and "Starred", and the sidebar keeps its unread count

#### Scenario: Date range appears at the end of the available filters

- **WHEN** the user opens Filters in All
- **THEN** the date range follows Attachments and appears before Clear filters if the action is available

#### Scenario: One filter line at the reference width

- **WHEN** Unread is on at the 444 CSS pixel list width with Last 14 days selected
- **THEN** Unread, Starred, People, Attached, Last 14 days and the clear icon fit on one line without clipping, with available space distributed between controls and the clear icon at the far right

#### Scenario: Clear with the keyboard

- **WHEN** Unread is the only active filter and the user activates the clear icon with the keyboard
- **THEN** the full list returns, the icon disappears, and focus returns to the date picker

### Requirement: Inbox keeps the date range for the app session

The Filters row in Inbox All, Unread, and Starred SHALL show the selected date range. Prioritized All and Unread SHALL start at Last 14 days. Standard and Starred SHALL start at Last 30 days. Brief SHALL keep the Prioritized selection separately from the Standard and Starred selection for the app session. Clear filters SHALL restore the applicable default.

#### Scenario: Return during the app session

- **WHEN** the user selects Last 3 months and returns to Inbox from another page
- **THEN** Inbox keeps Last 3 months until the user changes it, clears the filters, or fully relaunches Brief

#### Scenario: Switch modes

- **WHEN** a user selects Last 30 days in Prioritized and opens Standard, then returns from Priorities
- **THEN** each mode retains its own selection until reset or relaunch

### Requirement: Inbox offers preset and custom date ranges

Prioritized SHALL also offer Last 14 days as the first preset. It SHALL include today and the preceding 13 local calendar dates, from local midnight on the oldest date up to but excluding local midnight tomorrow. The existing presets SHALL follow in this order: Last 30 days, Last 3 months, Last 12 months, Last year, Year to date, and Custom. Use the device's local calendar. Include today in Last 30 days. Last year SHALL cover the previous calendar year. Year to date SHALL start on January 1 of the current year. Custom SHALL accept a positive whole number of months inside the dropdown.

#### Scenario: Invalid custom range

- **WHEN** the user submits zero or a value that is not a whole number of months
- **THEN** Inbox shows an input error and keeps the current date range

### Requirement: Inbox groups and counts records in the selected date range

The date range SHALL combine with applicable filters, including People → Favorites and Starred. Apply the range before grouping, paging, or counting the list, sections, and pages. A range other than the applicable mode default SHALL count as one active filter. Explicit reader links, conversation history, and the separate priority Done lists and counts retain their existing scopes.

The selected range SHALL restrict visible rows independently of the shared 30-day read window.
No filter, view or bulk action SHALL extend read eligibility.

#### Scenario: Change the range with Favorites selected

- **WHEN** the user applies a valid custom month count with People → Favorites selected
- **THEN** Inbox keeps Favorites selected and starts each list at its first page
- **AND** Prioritized shows counts for the qualifying waiting conversations and messages

#### Scenario: A wider date range

- **WHEN** a user selects Last 3 months in Standard
- **THEN** older content stays available but no message outside the last 30 local dates contributes an unread badge or count
- **AND** switching back to Prioritized does not rewrite the status of any eligible message

### Requirement: Inbox rows offer read actions on hover
For records inside the active read window on All, Unread and Starred, each eligible conversation row SHALL offer a read
action in its visible More menu:
- "Mark as read" when the conversation holds an unread qualifying message. It
  SHALL save Brief's read choice for every unread qualifying message in the
  conversation, for mail threads as for chats. A message that arrives after
  the action SHALL stay unread. Opening a conversation keeps its current read
  behavior.
- "Mark as unread" otherwise. It SHALL save Brief's unread choice for the
  row's target message.

The action SHALL save only Brief's local read choices. It SHALL NOT change a
provider read flag, a provider read point, a read receipt or Slack's last-read
data. The action SHALL NOT open the conversation or change the selection.

The row, its unread styling and the sidebar and list counts SHALL update
at once. In Unread, a row marked read SHALL stay in place until the user
refreshes, changes page or leaves the view, as an opened row does. A failed
save SHALL restore the previous state and SHALL show an alert with Retry.

#### Scenario: Mark a Slack conversation read from the row
- **WHEN** an Unread row for a Slack channel holds 3 unread messages and the user selects Mark as read from More
- **THEN** the 3 messages become read in Brief, the Unread count drops by 3, the row stays in place with read styling, the reader does not open, and no Slack read point changes

#### Scenario: Mark a mail thread read from the row
- **WHEN** a Gmail thread holds 3 unread messages and the user activates Mark as read on its row
- **THEN** all 3 messages become read in Brief, the row shows read styling, the Unread count drops by 3, and no Gmail label changes

#### Scenario: Keyboard access
- **WHEN** the user opens More from the row using the keyboard
- **THEN** the read action and eligible Brief star are reachable by keyboard with accessible names

#### Scenario: Failed save
- **WHEN** the read choice cannot be saved
- **THEN** the row returns to its previous read state and an alert offers Retry

#### Scenario: No eligible target

- **WHEN** every message on a row is outside the active read window
- **THEN** the row omits both read actions and keeps other applicable actions

### Requirement: All and Unread lists can be sorted
All and Unread SHALL offer a Sort menu with these options:
- Newest: newest first. This is the default in Standard, within each Prioritized group, and on the Unread filter.
- Oldest: oldest first.
- Unread: on All only. Conversations that hold an unread qualifying
  message come first, each part newest first. Brief SHALL preserve explicit sort choices across views.

The Sort button SHALL be an icon button with no visible label. It SHALL have the accessible name and the tooltip "Sort: <option>", which name the current option. The menu SHALL mark the current option with a check. The stored choice values SHALL NOT change. Brief SHALL remember the Sort
choice in the profile, across views, navigation and relaunch. When Unread
is saved and the user opens Unread, Unread SHALL use Newest and
SHALL keep the saved choice for All.

The order SHALL apply to every page of the list. While no conversation's
messages or read state change, paging SHALL show no duplicate or missing
conversation. A read choice made while paging can move a conversation between
the parts of the Unread order, and a later page can then show it again in its new
place. A change of Sort SHALL return the list to page 1
and SHALL keep the selected item open in the reader. In Prioritized, the order
SHALL apply inside each priority group and Always. Threads, Starred, Drafts and Sent SHALL not
offer Sort.

#### Scenario: Oldest first across pages
- **WHEN** All holds 60 conversations and the user chooses Oldest and pages forward
- **THEN** page 1 starts with the conversation whose latest held message is oldest, page 2 continues in that order, and no conversation appears twice or is missing

#### Scenario: Unread first on All
- **WHEN** the user chooses Unread in Sort on All
- **THEN** every conversation with an unread qualifying message is listed before every conversation without one, and each part is newest first

#### Scenario: Saved Unread first on Unread
- **WHEN** the Unread order is saved and the user opens the Unread view
- **THEN** the Unread view lists newest first, its Sort button reads Newest, its menu offers only Newest and Oldest, and All still opens in the Unread order

#### Scenario: Sort icon names the order
- **WHEN** All is open with Oldest saved and the user moves the pointer to the Sort icon
- **THEN** the button shows no text, its accessible name and tooltip are "Sort: Oldest", and its menu marks Oldest

#### Scenario: Default on a fresh visit

- **WHEN** one priority has a newer read conversation and two older unread conversations and there is no saved sort choice
- **THEN** the two unread conversations appear before the read conversation, with the newer unread conversation first

### Requirement: The People filter narrows the list to one Contact or to Favorites
On All and Unread, the People filter SHALL let the user make 1 People choice: 1 Contact, or Favorites. The two SHALL be mutually exclusive. The list SHALL then hold only conversations in which the chosen Contact, or at least 1 current Favorite, takes part, under the current source choice. A conversation qualifies when at least 1 of its held messages has a party that Brief associates with such a Contact, by the same association rule that the Contact's own records use. Favorites SHALL use Brief's existing Favorites membership. A conversation that several Favorites share SHALL be listed once. The filter SHALL select whole conversations: a listed row, its counts, its unread state, its target and its reader SHALL be the same as without the filter.

The People popup SHALL open from a compact trigger with the person icon. It SHALL hold, in this order:
1. The Attention settings action, pinned above a rule (inbox-attention). It SHALL stay visible while the choices scroll and while the user searches.
2. Everyone, checked when there is no People choice. Choosing it SHALL clear only the People choice.
3. Favorites, with the count of current Favorites. A pending or unavailable count SHALL show no number.
4. A rule, then Contacts, with name search over Contacts.

The popup SHALL keep distinct states for loading, no matches and unavailable Contacts. The trigger and the list head SHALL name the choice: the Contact's name, or "Favorites".

Brief SHALL make the Favorites choice in the Inbox read itself. It SHALL NOT filter only the shown page, SHALL NOT send one read for each Favorite, and SHALL NOT make a provider read. A choice of Favorites with no Favorites SHALL give an empty list with its own text, never the unfiltered list. A change in Favorites membership SHALL refresh the list, and a cursor from the earlier membership SHALL be refused or replaced coherently.

The People filter SHALL scope the open list, its pages and the list head counts. It SHALL NOT scope the sidebar count, the View selector counts, the source menu counts, Threads, Starred, Drafts, Sent, Search, Ask or MCP. It SHALL persist across pages, Back, Forward and reload through the Inbox address, and across moves between All and Unread. Opening Threads, Starred, Drafts or Sent SHALL clear it. It SHALL NOT persist across relaunch.

If the chosen Contact is deleted or merged, the filter SHALL clear and the list SHALL show a notice that the Contact is no longer available.

#### Scenario: Anna's conversations by email only
- **WHEN** the source choice is Email only and the user chooses Anna Lindqvist in People
- **THEN** the list holds only Gmail, Apple Mail and Outlook Mail conversations in which one of Anna's identities is a participant, the list head reads "Email only · Anna Lindqvist" with its counts, and the sidebar count does not change

#### Scenario: Whole conversations under People
- **WHEN** Anna sent a read message in a thread and another person later sent an unread message in it, and Unread is open with Anna chosen
- **THEN** the thread is listed, its row shows the other person's unread message as today, and its unread count is the thread's full unread count

#### Scenario: Favorites across pages and sources
- **WHEN** 3 Contacts are Favorites, they take part in 60 conversations across Gmail, Slack and WhatsApp, and the user chooses Favorites and pages forward
- **THEN** every page holds only conversations with at least 1 Favorite, a conversation with 2 Favorites appears once, no conversation is missing or repeated across pages, and the trigger and the list head read "Favorites"

#### Scenario: Favorites with Attachments and a source choice
- **WHEN** Favorites is chosen, Attachments is on and the source choice is Email only
- **THEN** the list holds only mail conversations that have an attachment and a Favorite participant, and the Filters button shows 3

#### Scenario: No Favorites
- **WHEN** the user has no Favorites and chooses Favorites
- **THEN** the list is empty and says that no conversation with a Favorite matches this selection, and the unfiltered list is not shown

#### Scenario: Favorite replaces a Contact
- **WHEN** Anna Lindqvist is chosen and the user chooses Favorites
- **THEN** the Contact choice clears, the address names Favorites only, and the Filters count stays at 1 for People

#### Scenario: Everyone
- **WHEN** Favorites and Attachments are active and the user chooses Everyone
- **THEN** the People choice clears, Attachments stays on, and the list returns to page 1

#### Scenario: Mark all read is withheld
- **WHEN** a Contact or Favorites is chosen in People and the user opens Unread
- **THEN** Mark all read is not shown, and it returns when the People filter is cleared

#### Scenario: Contact deleted while chosen
- **WHEN** the chosen Contact is deleted from People
- **THEN** the People filter clears, the list returns to its unfiltered state for the source choice, and a notice says that the Contact is no longer available

#### Scenario: Contacts unavailable
- **WHEN** the Contacts read fails while the popup is open
- **THEN** the popup says that Contacts are unavailable, the Attention settings action, Everyone and Favorites stay usable, and the current People choice does not change

### Requirement: The Attachments filter narrows the list to conversations with attachments
On All and Unread, the Attachments filter SHALL be an on/off filter. When it
is on, the list SHALL hold only conversations in which at least 1 held message
has at least 1 attachment that its source reported, under the current source
choice and any People filter. The filter SHALL select whole conversations, as
the People filter does.

An attachment counts whether or not its file is downloaded, copied or still
available. An image that the reader draws in place in a mail body (an image
part with a Content-ID), a sticker and a file that the source reports as
deleted SHALL NOT count. A message for which the source reports no
attachment SHALL make no conversation qualify. The filter SHALL scope the open list, its
pages and the list head counts only, as the People filter does, and SHALL
persist the same way.

#### Scenario: Mail with attachments
- **WHEN** the source choice is All sources and the user turns on Attachments
- **THEN** the list holds only conversations with at least 1 held message that has a reported attachment, and the list head names the filter with its counts

#### Scenario: Signature logos do not count
- **WHEN** a mail thread's only attachments are inline images in its signature
- **THEN** the thread is not listed while Attachments is on

#### Scenario: Not-downloaded file counts
- **WHEN** a WhatsApp chat's only attachment is a media file that Brief did not download
- **THEN** the chat is listed while Attachments is on

### Requirement: Inbox views open from the toolbar
The desktop and compact sidebars SHALL show Inbox as one shared destination. The sidebars SHALL NOT show a disclosure control or links for the Inbox views. The sidebar's New message action SHALL include eligible email accounts in its Send via selector. Selecting an email account SHALL use the existing email compose rules and keep the existing compose address reachable. Activating New message while the email composer is open SHALL focus the same composer.

The Sources popover SHALL expose an Inbox views entry with the current view. The nested menu SHALL list All, Threads, Drafts & Sent in that order. It SHALL NOT list Unread or Starred, which are filters in the Filters row. All SHALL be marked in every filter state of All. The menu SHALL mark the open view with a check. Drafts & Sent SHALL be marked while Drafts or Sent is open, and SHALL keep the separate Drafts and Sent addresses and tabs.

Navigation:
- Choosing Inbox in the sidebar SHALL open the All view.
- Choosing a view in the menu SHALL open that view's address as a new history entry, on page 1, and SHALL move focus to a stable target in the list.
- A move from All to another view SHALL clear the Unread, Starred, People and Attachments filters.
- Back and Forward SHALL restore the view, its page and its selected item.

Counts:
- Inbox in the sidebar SHALL show the unread count in every Inbox view.
- Each menu option SHALL show its count under the current Inbox source choice:
  - All: no count;
  - Threads: Threads destinations with at least one unread held reply;
  - Drafts & Sent: drafts.
- The counts SHALL be the view's own totals. They SHALL NOT be derived from the page that is open, and the Filters row SHALL NOT change them.
- A count of zero, a pending count and an unavailable count SHALL show no number. A pending count SHALL NOT be shown as zero.
- A failed count SHALL keep a permissible earlier value, and the view SHALL still open.

Current place:
- Inbox in the sidebar SHALL carry the "you are here" rule in every Inbox view.

Each menu option SHALL have an accessible name that includes its count. Inbox views SHALL have an accessible name that includes the open view. The menu SHALL work with the keyboard. Escape SHALL close the current panel and return focus to the control that opened it.

#### Scenario: Open Inbox from the sidebar
- **WHEN** the user chooses Inbox in the sidebar
- **THEN** the All view opens, the sidebar shows no view links under Inbox, and Inbox shows the unread count

#### Scenario: Choose a view in the toolbar
- **WHEN** All is open and the user chooses Threads from Sources → Inbox views
- **THEN** Threads opens on page 1, Inbox views names Threads, focus lands on a stable target in the list, and Back returns to All with its page and selected item

#### Scenario: Menu order and check
- **WHEN** the user opens Inbox views on All
- **THEN** the menu lists All, Threads, Drafts & Sent in that order, All has the check, and the menu holds no Prioritized / Standard choice

#### Scenario: Counts follow the source choice
- **WHEN** the source choice is Email only and two Slack threads have new replies
- **THEN** Threads shows no count in the menu, and Drafts & Sent and the Unread and Starred filters count only Gmail, Apple Mail and Outlook Mail items

#### Scenario: Count unavailable
- **WHEN** the reader worker restarts while the Drafts & Sent count is first read
- **THEN** Drafts & Sent shows no number rather than zero, and opening it loads the list with its own loading and error states

#### Scenario: Filters carry between All and Unread
- **WHEN** the Unread filter is on with a Contact chosen in People and the user chooses Threads in Inbox views, then All
- **THEN** Threads opens with no filter from the Filters row, and All opens with Unread, Starred, People and Attachments off

#### Scenario: Compact sidebar
- **WHEN** the sidebar is opened as a sheet at a compact width and the user chooses Inbox
- **THEN** the sheet closes, All opens, the subnav shows Sources, and focus lands on a stable target in the list

#### Scenario: Compose keeps one session

- **WHEN** the user opens the email composer and activates New message again
- **THEN** the second activation focuses the existing composer with its draft intact
- **AND** the Inbox list title band has no compose entry

### Requirement: Inbox pane scrolling keeps window controls in place

Inbox SHALL contain scrolling within the workspace. In the desktop split view, the sidebar, list and reader SHALL scroll their content independently. The app toolbar and Settings footer, Inbox toolbar, visible pane-level pager, reader header and reply action SHALL stay in place during pane scrolling. At short heights, the sidebar navigation can scroll within its own pane.

#### Scenario: Scroll the list or reader

- **WHEN** the user scrolls the Inbox list or the open conversation in the desktop split view
- **THEN** the contents of that pane move, and the other panes and their controls stay in place

#### Scenario: Reach a pane boundary

- **WHEN** the user continues a scroll gesture at the top or bottom of an Inbox pane
- **THEN** the window stays in place and no blank space appears outside the workspace

### Requirement: Microsoft Teams is an Inbox source choice

The Inbox source menu SHALL list Microsoft Teams as a source when a Microsoft work account holds Teams data, with one entry per account when there are several. Microsoft Teams SHALL belong to Messaging only. The saved Inbox source choice, the address of an Inbox view and every filter SHALL treat a Teams choice as they treat each other source choice. The counts beside each choice and beside each view SHALL include Teams conversations by the same counting rules. The Chat source selection SHALL NOT change which Teams conversations Inbox shows.

#### Scenario: Choose Teams alone
- **WHEN** the user chooses Microsoft Teams in the Inbox source menu
- **THEN** All, Unread, Starred, Threads, Drafts and Sent list only Teams conversations of the shown accounts, and the choice is saved

#### Scenario: Choose another source
- **WHEN** the user chooses Slack in the Inbox source menu
- **THEN** no Teams conversation is listed in any Inbox view

#### Scenario: Teams is cleared in the Chat selector
- **WHEN** MS Teams is not selected in the Chat source selector and the Inbox source choice is All sources
- **THEN** Inbox lists Teams conversations and counts them

#### Scenario: Teams data is kept after disconnect
- **WHEN** a Microsoft account is disconnected with its Teams data kept
- **THEN** Microsoft Teams stays in the menu with its disconnected state, as for each other source
