# Paged Lists Specification

## Purpose
How Brief's long lists of records, Contacts and source cards are browsed: one capped page at a time, with Previous and Next controls and a page number, instead of loading more rows as the user scrolls.

## Requirements

### Requirement: Long lists are browsed one page at a time
The Inbox list SHALL show one page of at most 25 conversations, and the Content Records list, the People list, the Apple cards list and the Google cards list SHALL each show one page of at most 50 rows, with Inbox in its grouped latest-held-message order and the other lists in their existing order. Inbox's page size SHALL be the same in All and Unread, Standard and Prioritized, and in both the attention and Muted buckets. Inbox rows SHALL be conversations as defined by inbox-conversations; Content rows SHALL remain records. Inbox chat, native reply and email-thread histories are continuous bounded reader histories rather than page-replacement lists. A Contact's history is browsed as a conversation instead (see "A Contact's conversation loads older records above"). Scrolling to the end of a page SHALL NOT load more rows. Moving to another page SHALL replace the rows shown, never add to them. While the list has more than one page, it SHALL offer a Previous control and a Next control. Previous SHALL be unavailable on page 1. Next SHALL be unavailable when the list has no rows after the current page. A list that is known to fit on one page SHALL show its page label without the Previous and Next controls. Only one page request per list SHALL be in flight, and a reply for a page the user has already left SHALL NOT be shown.

#### Scenario: Next and Previous
- **WHEN** the user is on page 1 of Content Gmail with 120 stored messages and chooses Next twice, then Previous
- **THEN** they see messages 51–100, then 101–120 with Next unavailable, then 51–100 again, each page in newest-first order with no row repeated or skipped

#### Scenario: Reaching the bottom of a page
- **WHEN** the user scrolls to the last row of a page in a list with more than one page
- **THEN** no further rows load and the page controls are visible below the list

#### Scenario: Fast clicking
- **WHEN** the user chooses Next twice before the first page request answers
- **THEN** the list lands on one page, its label matches the rows shown, and no stale reply replaces them

#### Scenario: A list that fits on one page
- **WHEN** a list's first page has 50 rows or fewer and no next page
- **THEN** it shows all of them and its label ("Page 1 of 1 · 1–46 of 46 records"), with no Previous or Next control

#### Scenario: A list that grows past one page
- **WHEN** an import makes a one-page list's next page available
- **THEN** Previous and Next appear, with Previous unavailable on page 1

#### Scenario: Inbox groups before the page limit
- **WHEN** the latest 100 qualifying messages belong to one channel and 35 other conversations also qualify
- **THEN** Inbox page 1 contains 25 distinct conversations and page 2 contains the remaining 11, instead of collapsing a page of individual messages to one row

#### Scenario: Inbox pages hold 25 conversations
- **WHEN** Inbox Unread has 60 qualifying conversations and the user chooses Next twice
- **THEN** they see conversations 26–50, then 51–60 with Next unavailable, with no conversation repeated or skipped

### Requirement: The page label says where the user is
Each list SHALL label its position as "Page N of M", where M is the number of pages the view's stored count implies at that list's page size (25 for Inbox, 50 for the other lists), and SHALL show the range of rows on the page ("51–100 of 3,424"). When the current page has no next page, it SHALL be labelled the last page (M = N) whatever the count says. When a next page exists, M SHALL be at least N + 1. A list whose view has no stored count SHALL show "Page N" with no total. Inbox SHALL use the exact qualifying-conversation count for its page calculation and label its ranges as conversations; its All/Unread and bucket counts SHALL remain separately labelled message counts. The label SHALL be announced to assistive technology when the page changes.

#### Scenario: Count and pages agree
- **WHEN** People shows the People filter with 3,424 people
- **THEN** the label reads "Page 1 of 69" and "1–50 of 3,424"

#### Scenario: Inbox count and pages agree
- **WHEN** Inbox has 130 qualifying conversations
- **THEN** the label reads "Page 1 of 6" and "1–25 of 130 conversations"

#### Scenario: Count disagrees during an import
- **WHEN** an import commits new records while the user is on a later page, so the stored count grows
- **THEN** M updates from the new count, and the current page keeps its rows until the user asks for fresh ones

#### Scenario: Count larger than the rows that remain
- **WHEN** the user reaches a page with no next page while the count implies more pages
- **THEN** the label shows that page as the last one (for example "Page 7 of 7")

#### Scenario: Apple cards
- **WHEN** the user pages through Apple cards, which have no stored count
- **THEN** the label reads "Page 2" and the range reads "51–100"

### Requirement: The page survives opening an item
Opening a record, Contact or card from a list and coming back through Back, the reader's close control or the page's own back link SHALL show the same page, with the same filter, source and account, and SHALL return focus to the row that was opened when it is still on that page. A fresh navigation to a list (from the sidebar, a deep link or a relaunch) SHALL start on page 1. Changing the source, account or People filter SHALL return to page 1. Inbox SHALL restore focus using the group identity even if its representative message changes. Its reader SHALL restore the selected target, expanded messages/discussions and loaded reading anchor on return within that session. A Contact's conversation keeps its own position (see "A Contact's conversation loads older records above").

#### Scenario: Back to page 4
- **WHEN** the user opens the 12th row on page 4 of Content Gmail and presses Back
- **THEN** page 4 is shown with the same rows and focus is on the row that was opened

#### Scenario: Filter change
- **WHEN** the user is on page 3 of People and chooses Services
- **THEN** the list shows page 1 of Services, and the People page is not remembered for that Back entry

#### Scenario: Sidebar visit
- **WHEN** the user leaves Inbox on page 5 and later opens Inbox from the sidebar
- **THEN** Inbox starts on page 1

### Requirement: Source changes do not move the user
When stored data changes while a list is shown, page 1 SHALL refresh on its own as it does today. On any later page, the rows SHALL stay as they are and the view SHALL show its existing notice that the source changed, with a Refresh action that re-reads the current page from its start. For grouped Inbox, a source, identity, policy, bucket-membership or unread change that invalidates the grouped cursor generation SHALL instead make later pages show the changed-source notice, keep their current rows until refresh, and restart at page 1 on Refresh or attempted paging. The replacement SHALL be explicitly announced, with no mixed generations or silent skipped groups. Reader selection and its reading anchor SHALL not be reset by list refresh. Unchanged cursor generations SHALL retain ordinary page restoration. A page that is empty after Refresh SHALL offer Previous and say that its rows are no longer stored. People SHALL go back to page 1 after any change that can alter which Contacts are listed:
- a Contact decision (split, merge, kind);
- creating, editing, hiding or deleting a Contact;
- attaching, detaching or sharing an identity;
- a change to group membership, rank or level.

The Identities list SHALL also go back to page 1 after a Contact decision, an attach, a detach or a share.

#### Scenario: New mail while on page 3
- **WHEN** Gmail imports new messages while the user reads page 3 of Inbox
- **THEN** page 3 does not change, the source-changed notice appears, and Refresh announces the changed grouped order and restarts the conversation list on page 1, while the current reader and its anchor remain stable

#### Scenario: Records deleted under the user
- **WHEN** the user refreshes the last page of Content after the account's older records were deleted
- **THEN** the page says its records are no longer stored and offers Previous

#### Scenario: Deletion pending
- **WHEN** the selected account's deletion is pending
- **THEN** the list shows no rows and no page controls, and the existing cleanup-pending state is shown

#### Scenario: Adding someone to a group while on page 2
- **WHEN** the user is on page 2 of the Work VIPs tab and adds a Contact to Work VIPs from its page, then comes back
- **THEN** People shows page 1 of Work VIPs with the new member counted

### Requirement: Loading, empty and error states stay truthful
While a page request is in flight, the current rows SHALL stay visible with a loading status and both controls unavailable. A failed page request SHALL keep the previous page's rows, show the view's existing error with a Retry for that page, and leave the user on the page they were on. An empty list SHALL show the view's existing empty state and no page controls.

#### Scenario: Next fails
- **WHEN** the user chooses Next and the request fails
- **THEN** the previous page's rows and label remain, an error with Retry is shown, and Retry asks for the same next page

#### Scenario: Empty source
- **WHEN** the selected account has no stored records
- **THEN** the empty-state message is shown and no Previous, Next or page label appears

### Requirement: A Contact's conversation loads older records above
A Contact's conversation SHALL first show its newest 50 records. When older records exist, a "Load older" control at the top SHALL add the next 50 older records above the ones shown, without moving the record the user was reading. The records shown SHALL NOT be replaced, and scrolling SHALL NOT load records by itself. The conversation SHALL say how many of the Contact's records are shown ("Showing the newest 100 of 412"). When no older records exist, "Load older" SHALL be replaced by the start of the history. Only one request SHALL be in flight, and a reply for a Contact or source filter the user has left SHALL NOT be shown.

Opening a record from the conversation and coming back through Back, the reader's close control or the page's back link SHALL restore the same loaded records, the same source filter, the same scroll position, and focus on the record that was opened. A fresh navigation to the Contact (from People, Search, a deep link or a relaunch), a different Contact, a source filter change or a Contact decision SHALL open the conversation at the newest. It SHALL show the newest 50 records.

A failed "Load older" SHALL keep the records shown and offer Retry for the same older records. When source data changes, the records already shown SHALL stay in place: newer records are added at the bottom, and a record that is no longer stored says so where it was.

#### Scenario: Load older twice
- **WHEN** the user opens a Contact with 120 records and chooses Load older twice
- **THEN** the conversation shows 50, then 100, then all 120 records, oldest at the top, with no record repeated or skipped, and the start of the history replaces Load older

#### Scenario: Back from a record
- **WHEN** the user loads older records twice, opens an email near the top and presses Back
- **THEN** the same 120 records are shown at the same scroll position with focus on that email

#### Scenario: Fresh visit
- **WHEN** the user later opens the same Contact from People
- **THEN** the conversation opens at the newest 50 records

#### Scenario: Load older fails
- **WHEN** Load older fails
- **THEN** the records shown stay, an error with Retry appears at the top, and Retry asks for the same older records

### Requirement: Source conversations load older messages above
Chat source conversation and reply histories, and Inbox conversation, native reply and email-thread readers, SHALL be an explicit exception to page-replacement lists. Chat SHALL open with the newest at most 25 stored messages; Inbox SHALL open with at most 25 stored messages around its selected target. Both SHALL display messages oldest first and offer manual Load older to prepend the next at most 25 without moving the record being read. Scrolling alone SHALL NOT fetch older messages. Rendered long histories SHALL remain bounded while loaded messages remain reachable. Cursors SHALL be stable under equal timestamps, new arrivals and source-local native identities; messages SHALL not repeat or be skipped in an unchanged history. Only one older-page request SHALL be in flight per history and replies for abandoned targets SHALL be discarded. Deep links to older messages SHALL load a bounded window around the target with explicit earlier/later controls instead of silently omitting it.

#### Scenario: Equal-time messages and older history
- **WHEN** a Chat conversation has 60 records including records with identical timestamps, and the user loads older twice
- **THEN** all 60 appear exactly once in chronological order, the viewport stays on the same record and the start-of-held-history marker replaces Load older

#### Scenario: Opening loads 25
- **WHEN** the user opens a Chat conversation or an Inbox conversation that holds 120 messages
- **THEN** at most 25 messages are requested and shown, and Load older adds at most 25 more

#### Scenario: Arrival while reading older messages
- **WHEN** new messages arrive while the user is reading earlier history
- **THEN** existing rows and scroll position remain stable and newer messages become reachable without forcing a jump to the bottom

#### Scenario: Page failure and rapid navigation
- **WHEN** Load older fails or a user switches conversations before its response arrives
- **THEN** a failure retains current rows and retries the same cursor, and a response for the old conversation never replaces the current conversation

#### Scenario: Return from an attachment or record
- **WHEN** the user opens an attachment or record from a loaded conversation and returns
- **THEN** the same loaded window, account/source scope, scroll position and available focus target are restored

#### Scenario: Fresh visit and incomplete source coverage
- **WHEN** the user visits a conversation freshly and all held records fit in one window while import coverage is incomplete
- **THEN** Chat opens at the newest held messages, Inbox opens around its qualifying target, and both distinguish the start of held history from the start of the provider's history

### Requirement: Inbox and Unread open from a warm first page
While the window is open, Brief SHALL keep these views ready in the window for Inbox All and Inbox Unread, both for the saved Inbox source choice (inbox-filters) and both in Newest first order: page 1 in Standard mode, page 1 of Needs your attention in Prioritized mode, and the conversation and message counts of Caught up and Muted by rule. It SHALL read them shortly after launch and read them again after committed source changes, local read choices, attention rule changes, Done marks, a change of the saved source choice and window focus, reading once after a burst of changes settles and, while changes keep arriving, no later than 3 s after the burst began. Brief SHALL run at most 1 round of these reads at a time: a change that arrives during a round SHALL cause 1 more round after that round ends. An ordinary committed change (an import page, a local read choice, a star, a Contact decision) SHALL NOT drop a prepared page or prepared counts: they stay ready until the next read replaces them, so a list opened during an import still opens from page 1 at once. While a Disconnect requested in Settings is in progress, Brief SHALL drop the prepared pages and counts and prepare none until it ends. Opening one of these lists with page 1 ready SHALL show that page without waiting for a read, then refresh page 1 quietly in place as page 1 already does. Opening Prioritized with counts ready SHALL show the Caught up and Muted by rule counts in their section headings without waiting for a read, then refresh them quietly in place. A ready page or count SHALL only be shown for the exact view it was read for, never for another source choice, account, mode, section, order or filter, and SHALL never replace the rows of a list already on screen. Prepared counts SHALL NOT be shown as rows, and opening a collapsed section SHALL load that section's page as before. The rows of Caught up and Muted by rule, Threads, Starred, Drafts and Sent SHALL NOT be prepared, and later pages SHALL NOT be prepared ahead. Prepared pages and counts SHALL be kept only in the window's memory, never in browser storage, and SHALL be dropped when a relaunch, account removal or account deletion makes them out of date: main SHALL mark the change announcements that retention makes when an account stops importing or its records are deleted, a prepared page holding a row of that account SHALL be dropped as soon as the announcement arrives, and all prepared counts SHALL be dropped at that announcement. Inbox under All sources, Email only or Messaging only SHALL request its conversations without first waiting for its source coverage, because main already hides deleting and disconnecting accounts; a single-source Inbox SHALL still wait for its source's coverage so an account being deleted is never shown.

#### Scenario: Open Inbox from the sidebar
- **WHEN** Brief has been open for a few seconds and the user chooses Inbox in the sidebar
- **THEN** Prioritized shows page 1 of Needs your attention and the counts of all 3 sections for the saved source choice without waiting for a reader read, and a quiet refresh then applies any newer rows and counts in place

#### Scenario: Open Unread from the sidebar
- **WHEN** Brief has been open for a few seconds and the user chooses Unread in the sidebar
- **THEN** Prioritized shows the unread page 1 of Needs your attention and the unread counts of Caught up and Muted by rule without waiting for a reader read

#### Scenario: Select Standard after the open
- **WHEN** Brief has been open for a few seconds, Inbox is open in Prioritized and the user selects Standard
- **THEN** page 1's Standard conversations appear without waiting for a reader read

#### Scenario: Open a collapsed section
- **WHEN** Prioritized opened with prepared counts and the user expands Muted by rule
- **THEN** the section keeps its count, reports its loading state and shows its own page 1 when the read answers, never a prepared count as a row

#### Scenario: A rule changes while Inbox is closed
- **WHEN** the user changes an attention rule or marks a conversation Done, then opens Inbox after the next prepared read lands
- **THEN** Needs your attention and the section counts follow the change on the first paint

#### Scenario: A message arrives while Inbox is closed
- **WHEN** a sync commits a new Inbox message while the user is on Today, and they then open Inbox
- **THEN** the prepared page already contains the new conversation, or the quiet refresh adds it without a page change notice

#### Scenario: Open Inbox during an import
- **WHEN** an import keeps committing pages for an account whose conversations are on the prepared page, and the user chooses Inbox in the sidebar before the next prepared read lands
- **THEN** the prepared page 1 appears at once, and the quiet refresh then applies the newer rows in place

#### Scenario: Changes arrive during a round of prepared reads
- **WHEN** an import announces more changes while a round of prepared reads is still running
- **THEN** no second round starts until the first round ends, and 1 more round then reads the newer state

#### Scenario: A view that was not prepared
- **WHEN** the user opens Inbox for one Gmail account that is not the saved source choice, opens Prioritized in Oldest first order, or opens Starred
- **THEN** no prepared page or count is shown and the list loads and reports its loading state as before

#### Scenario: Source choice changes
- **WHEN** the user changes the source choice from All sources to Email only and later opens Unread from the sidebar
- **THEN** Unread shows the Email only page and counts once they are prepared, never the All sources page or counts

#### Scenario: Prepared read fails
- **WHEN** preparing a page or a count fails, for example because the reader worker is restarting
- **THEN** opening that list loads the missing page or count normally and shows the same loading and error states as before; no error appears while the list is closed

#### Scenario: Chat Unread from the rail
- **WHEN** the user opens a retired Chat Unread link after Brief has been open for a few seconds
- **THEN** Inbox Unread for the saved Inbox source choice appears from its prepared page without waiting for a read, and no separate Chat Unread page is prepared or shown

#### Scenario: Account deleted while Inbox is closed
- **WHEN** the user deletes an account's data in Settings and then opens Inbox
- **THEN** no conversation from that account appears, even briefly, and no section heading shows a count prepared before the deletion
