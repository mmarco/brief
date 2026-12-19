# Inbox — detail AGENTS.md points to

Inbox uses the same foreground/background readonly lanes as Content, Contacts, provider Chat and saved Ask. Initial loads, selection, expansion, explicit paging/Refresh/Retry and Back use foreground; warm refills and quiet event/timer revalidation with usable data held use background. First-result automatic retries stay foreground. Main retains qualification, generation fences, file verification and actions. See foreground reader acceptance.

## Read and manage a message

The detail pane scrolls vertically through the entire email. The original email frame adjusts to the body after layout and image changes. Keep horizontal scrolling for wide tables.

To remove a held record, select **Show more** on that record. Select **Delete from Brief**. Review the record and the scope before you confirm. Cancel returns focus to the menu button. Provider actions remain separate.

In the account content view, use **Import issues** to inspect records with known gaps. Check the saved parts and the suggested action. An account or conversation gap can lack individual records. Do not infer missing message counts.

## Saved Teams conversations

Microsoft Teams is an Inbox source (unify-teams-shared-surfaces, migrations 127 and 128). The Inbox source menu lists Microsoft Teams under Messaging, with its counts and one entry for each account. Teams rows interleave by date with the rows of the other sources in the one Inbox list. The list has one sort, one cursor and one pager. Teams has no separate Inbox section. The shared counts, filters and reader apply to Teams as to Slack.

A received message of a direct, group or meeting chat enters Inbox. A channel message enters Inbox only for one of these reasons (`INBOX_WHERE.teams`, `src/db/chat/adapters/teamsInbox.ts`). This is the Slack rule on Teams facts:

- It mentions you. Only a verified mention counts.
- It is a reply in a discussion that you follow.

You follow a discussion when you follow it in Brief, or when you sent or were mentioned in a message of the discussion, and you did not unfollow it in Brief. This is the follow of the Threads view. It applies to every reply, also to a reply from before you took part. The root post of a discussion enters Inbox only when it mentions you.

An ordinary channel post does not enter Inbox. Open the channel from People. Your own messages are never received messages.

Provider unread is the read fact of a verified Teams observation. A message without that fact is read. A read choice in Brief overrides it (`record_read_state`). Stars, Favorites, drafts and follows use the shared stores of every chat source: `message_stars`, `chat_favorites`, `chat_drafts` and `chat_follow_overrides`. A Teams conversation star is its Chat favorite, as for Slack. Teams has no provider star. Done, Mark unread and priority answers use the shared owners.

Threads includes Teams discussions in the shared feed. Drafts and Sent list Teams rows as ordinary outbox rows. Sent requires held evidence that the message is yours. Pending attempts never appear as sent messages. See [Teams](sources/teams.md) for the remaining limits and [Teams validation](validation/teams.md) for live checks and restrictions.

## Source attention inheritance

Prioritized includes Standard candidates plus the existing Slack sender/type
promotion and five-source held incoming conversation Always/exact-star promotion.
Sender, conversation or matching message-type Never vetoes Always; Unknown
contacts default Never. A source conversation mute beats its stars. An explicit
local conversation choice replaces only that layer; Reset restores inheritance.
An exact message star affects only that message. Standard, unread flags, source
payloads and MCP inbox/unread membership do not change. Finite mutes refresh at
expiry and app resume/clock changes. Missing source evidence is incomplete,
unsupported preferences are not false unmuted values. Conversation/member
catalogs in Attention rules read only local acquired facts in pages of at most
fifty. Capabilities and validation.

See also: [Inbox conversations](designs/inbox-conversations.md).

The Inbox (`/inbox`) groups qualifying held messages before paging. All sources
merges Gmail, Apple Mail, Outlook Mail, Messages, WhatsApp, Slack and Microsoft Teams by the latest held message
in either direction; Email only, Messaging only or one source/account can be
chosen instead (see "Views, addresses and the source choice"). `src/db/inbox/inboxConversations.ts`
owns source/account/native conversation identity (mail thread IDs, iMessage chat
GUIDs, WhatsApp JIDs, Slack conversation IDs and Teams conversation IDs). Missing mail thread IDs are
singletons, never grouped by sender or subject. Standard previews the latest held message. Prioritized previews and opens the newest qualifying waiting message from the assigned group. Each waiting conversation appears once, under its first matching active priority or under Always. The All and
Unread list heads, coverage and the sidebar's Inbox/Unread counts remain
**message** counts; page controls and bucket headings explicitly name
**conversations**, with separate qualifying-message totals. Search, Ask and MCP
still use the existing per-record Inbox/unread predicates (`INBOX_WHERE`,
`UNREAD_SQL`); stars, drafts, sent and Threads are not tool-visible.

Incoming Gmail, Apple Mail and Outlook Mail conversation rows use the eligible
Contact name first, then the latest representative email's stored From name,
then its address. Each email supplies its own fallback. A nameless email does
not borrow another message's name. Outgoing `To` labels and shared-address
labels keep their existing rules. The actual address remains in sender details.
The fallback does not approve a Contact name, change Known status or grant a
Contact photo. Other sources, Content, reader headers, Search and Ask keep their
existing labels. See [Inbox naming requirements](../openspec/specs/inbox-conversations/spec.md).

Outlook Mail joins these rules per Microsoft account
([Outlook Mail](sources/outlook-mail.md)). Its Inbox membership is the Inbox
folder (`provider_inbox`), its unread state is Outlook's read flag
(`provider_unread`) overridden by the user's choice in Brief and never written
back, and its native thread is Graph's `conversationId`. Every Outlook branch
reads held messages only (`OUTLOOK_HELD_SQL`, `m.held=1`), so a message moved
to Deleted Items or Junk leaves Inbox, Unread, Starred and Drafts & Sent at once.
Outlook takes per-source Attention rules exactly as Gmail does (direct, group,
replies, Cc and broadcasts; never mentions), and conversation rules and stars as
Gmail does (its flag is the message star): migration 072 rebuilds
`inbox_message_attention` and `attention_conversation_overrides` to admit
`outlook-mail`.

## Prioritized sections and the waiting rule

Prioritized displays Needs your attention. It groups waiting conversations by their
first matching active priority, followed by Always. For your information and Muted by rule stay pinned at the bottom of the list. Open either section to see its conversations. Brief classifies each message on read,
using its effective attention settings, stored priority answers and Done marks.

**The waiting rule.** `attentionSql` in `src/db/inbox/inboxAttention.ts`
returns the per-row expressions `waiting` and `doneHidden` (from `turnSql`).
Pages (`prioritizedFilter`), counts (`attentionCountSql`) and the per-record
test (`recordAttentions`, through `attentionSection` in
`src/shared/web/attention.ts`) use the same SQL parts, and
`inboxAttention.differential.test.ts` proves that they agree. An incoming
message waits when no Done mark covers it and one of 2 paths applies:

- **The Always path.** It has an Always fact: the sender's setting, the
  conversation's effective setting, or an exact-message star. A message-type Always rule alone puts an eligible message in For your information. An Always conversation also needs an unanswered incoming message. There is
  no held, live sent message of the user is in the same account and native
  conversation with a strictly later `timestamp`, and no reply mark of a reply
  sent in Brief covers it. A sent message in the same millisecond is not later.
- **The priority path.** Priority matching is on, and the message has a stored
  match with an active priority (`PRIORITY_MATCH_SQL`; see
  [Priorities](priorities.md)). A reply does not end this path: the message
  waits until a Done mark covers it, the match or the priority's active state
  goes away, or an effective Never applies.

"Incoming" is the same per-source test that decides candidates: a message of
the user never waits, also when it is in Inbox. "Done" means a Done mark of the
conversation is at or after the message's `timestamp`.

So `alwaysWait` is `always AND NOT answered`, `waiting` is `incoming AND NOT
done AND (alwaysWait OR priorityMatch)`, and `doneHidden` is `incoming AND done
AND (alwaysWait OR priorityMatch)`. Each part is 0 or 1, never NULL. Needs your
attention is `candidate AND NOT muted AND waiting`. For your information is
`candidate AND NOT muted AND NOT waiting AND NOT doneHidden`. A Done mark thus
hides a message that would wait from every section; it counts as done in its
group (see "Done counts and done rows"). A Done mark on a message that would
not wait leaves it in For your information. A featured message whose settings
are all By priority and that matches no active priority is in For your
information: By priority adds no wait of its own. With matching off, only the
Always path decides. The time is
`m.timestamp` (integer ms) for all seven sources, Slack included, whose list order
stays on `ts`. A message with no time sorts at `-8640000000000001`: any sent
message with a time answers it, and it waits while nothing does. The
conversation is the one that the list groups by: the account plus the native
conversation column (`INBOX_NATIVE_COLUMN`). For Slack that is the channel or
direct message, not the thread, so a post anywhere in a channel answers the
earlier messages in it. A message with an empty native value is its own
conversation: no sent message answers it, and it waits until Done. The
last-sent lookup matches the bare native column, so each source's
`(account_id, <native>, timestamp)` index serves it.

**One definition of "sent".** A reply is a message that the Sent tab of Drafts
& Sent lists. `sentWhereSql(source, alias)` in `src/db/inbox/inboxSentRule.ts`
holds the rule for each source: Gmail `provider_sent=1`; Outlook Mail
`provider_sent=1 AND held=1`; Apple Mail a message in a Sent role mailbox
(`@attentionMailSent`, from `appleMailRoleMailboxKeys(db, 'sent', …)`); iMessage,
WhatsApp, Slack and Teams the adapter's `outgoingWhere`. `inboxOutbox.ts` re-exports it,
and `recordStreams` takes its Gmail, Outlook Mail and chat Sent streams from it.
Apple Mail's Sent tab keeps one stream per Sent mailbox key. The rule lives in its
own leaf module because `inboxAttention.ts` cannot import `inboxOutbox.ts`
without an import cycle through the chat adapters. A draft is never a reply,
and a message with no known direction is not a reply. The turn test also
applies the Sent tab's held-row rule (`inboxHeldWhere`): a live record, for
Slack no system message, and for Outlook Mail a held folder. Known gap
(TODOS.md): a sent Apple Mail message filed outside Sent is not a reply.

**Done marks.** Each waiting row has a Done for now button on its first line,
before the date (`InboxDoneButton`); the More menu does not offer Done. Its
help text says that the conversation leaves the list and counts as done. Done
for now writes one local mark for an account-scoped conversation
(`inbox_conversation_done`, migration 092; owner
`src/db/inbox/conversationDone.ts`). A row of this table means only that the
user chose Done, and its `updated_at` is the time of that choice: a reply sent
in Brief writes `inbox_conversation_answered` instead (migration 098; see
"Replies sent in Brief"). The key is the key of
`attention_conversation_overrides`: `source`, `account_key`, `identity_kind`
(`native`, or `record` for an empty native value) and `native_conversation_id`.
`done_through` is the `timestamp` of the newest message that the row showed
(`representative.timestamp`; a row with no time sends the floor). The mark
covers every held message of that conversation at or before that value, also a
message that Brief holds later with an older time. A message that arrives after
the row was drawn and before the click still waits. Main owns the write: the
typed channel `setConversationDone({ conversation, through })`
(`brief:setConversationDone`) runs `setConversationDone` in one immediate
transaction, through `writeWithoutHolding`, and returns `{ replaced }`, the value
it replaced. `through: null` clears the mark. Each Done stores the value it
replaced in `previous_done_through` and the time of that earlier mark in
`previous_updated_at` (migration 098). Undo, from the toast or from a done row,
calls `undoConversationDone` (`brief:undoConversationDone`): it writes both back,
or removes the row when there was no earlier mark. So an earlier Done keeps its
own value and time, and messages that an earlier Done covered stay covered. One
level of undo is kept. The same value twice writes nothing. After a saved Done
the toast says "Conversation marked done" with Undo. A conversation with no held live row is refused
(`attention-conversation-missing`), and so is a value that is not a safe integer
(`invalid-conversation-done`). A refusal reaches the window as its code and
announces nothing; the row stays and the list head area shows an alert with
Retry. A successful write announces `attention-done` and a source change, and
the triggers of 092 raise the account's attention revision, so the generation
and the cursors move. Done changes no read state, star, rule, priority, stored
match or Contact, and makes no provider request and no model request. Marks stay when an account is disconnected or
deleted, as conversation overrides do, and have no effect while the account is
not visible.

**Replies sent in Brief.** Only a reply in an existing conversation clears it,
and only the messages that wait by the Always path. A reply never clears a
message that waits by the priority path. A forward, a new message and an
uncertain or failed send clear nothing.

- **Mail:** when an attempt records the change to `sent-confirmed` and its
  thread kind is `reply` or `reply-all`, `EmailSendCoordinator` calls
  `onReplyConfirmed(parentRecordId, sentAt, accountId)` once. `sentAt` is the
  attempt's dispatch time. An attempt with no dispatch time writes no mark.
  Main wires it to
  `createReplyConfirmedMarker` (`src/main/ipc/inbox.ts`), which runs
  `markConversationAnswered`: the parent must be held and belong to the
  attempt's account, and the mark is the smaller of the conversation's newest
  held `timestamp` and `sentAt`. The mark goes to `inbox_conversation_answered`
  (`answered_through`), never to the Done row, so it does not count as Done.
  A later mark stays. It announces only a write.
  A failure of the hook does not change the reported send state. The next
  source check then holds the sent message, which clears the conversation by
  the normal rule.
- **Slack and WhatsApp:** an acknowledged send is published to local history as
  a held sent record, which clears the conversation by the normal rule. No mark
  is written.
- **iMessage:** a part clears the conversation when Messages history shows it as
  a held sent record. "Accepted by Messages" alone clears nothing.

**Counts, pages and the reason.** The rules preview uses all three classifications. Prioritized Inbox pages only Needs your attention. It shows the waiting conversation and message totals for the current filters. A done-hidden message is in no count of the 3 sections. On the real profile, the counts read for all accounts has a median of
839.6 ms in its worst state, under its 1,000 ms budget, with no new index
(`docs/validation/hot-reads.md`, "After prioritized-attention-by-turn").
`recordAttentions` adds `deciding` (from `decidingReason`) and `sender` (the
holder Contacts and a name) to each row of the bounded page. The Inbox shows no
reason (compact-inbox-density-and-controls D3): the Why control, the Why panel,
the deciding sentence (`decidingSentence`, now deleted), the provenance line and
"<Name> wrote last" are removed, with no replacement. The facts stay on the row
data: the sender card leads with the displayed person's profile, shows the source and account together below the identity, and uses `sender`. Only **View profile** opens the Contact. A known unavailable profile has no link. The source details and actions remain outside it. A divider starts Attention rules for one editable Contact. Reset sits beside that heading only for an explicit override. Matched priority appears only when the target matches a priority while matching is on. The sections, counts and quick actions
use the rest. Standard has no attention facts: there the card uses the Contact
that the row's own Contact pass found for the name the trigger shows (`who.contact`
or `who.shared`; on a channel or group row, the writer's `who.senderContact` or
`who.senderShared` from `rowPerson`). A "To …" row offers a setting only when it
names one recipient. Classification and the attention reads do not change. The Ask and
MCP tools read no section or reason, so their surface does not change.

**Writes from a row re-read in place.** After Done for now, its Undo, Mute
conversation, or a save or Reset in the sender card, the page calls each
section's `reread()` (`useInboxConversationPages`): a section re-reads its shown
page at its own cursor, never page 1, and a collapsed section re-reads its
counts only; a later page also re-reads its counts. The next read of the same
page of the row's section decides what follows the write. If the row is still
there, the sender card stays open and no notice shows. If the row left, the card
closes, a save in the card shows a toast that names the change with Undo, and
the focus moves to the row now in its place, else to the section's list. Main
refuses a later page's cursor after a generation change
(`inbox-conversations-changed`), and every row write changes the generation. That
page keeps its rows and says "Rules or records changed." with Refresh this page.
The row's own target then decides: the page reads it in its section with
`resolveInboxConversationTarget` (with context). If the conversation has no
message left in the section, the row is held out of the shown page and the
steps above apply. If it still has one, the row and its card stay. Undo on that
page brings the held-out row back once its target is in the section again. The
next read of the page drops the rows that it held out.

**Row summaries.** A waiting row shows its source preview immediately. A sparkles icon follows a generated summary. Each completed batch appears immediately. The first page after a restart restores saved wording for the same authorized message and summary model. Hover over the row or focus it with the keyboard to see one line of the original wording. The row keeps its height. Open the conversation for the complete message. See [Priorities](priorities.md#row-summaries) for eligibility and provider use.

**Priority groups** (add-inbox-priorities D7). While Priority matching is on and
at least one priority is active (`priorityGroupsInUse`), Needs your attention
lists its conversations in groups, in this order:

1. The active priorities with a Today mark, by quadrant and then by rank.
2. The other priorities of Urgent and important, by rank.
3. The other priorities of Important and not urgent, by rank.
4. One group named Always for the waiting conversations that match no active
   priority.

The priorities owner keeps this order in `inbox_priorities.group_position`
(NULL for a priority that is not active). A message's group is the smallest
`group_position` among its matches with active priorities, else Always
(`priorityGroupRankSql`). A conversation shows once, in the smallest group
among its waiting messages. Inside a group the Sort choice orders the
conversations. Each row carries its group (`priorityGroup`: a priority id, its
text and its Today mark, or Always), and the renderer draws a static subheader for each qualifying group (`InboxPriorityGroupHeader`). A Today-marked priority's
subheader starts with "Today:". When matching is off or no priority is active,
Always still labels the waiting conversations. Its Done disclosure remains available when the count is positive.

**Paging with groups.** The page cursor carries the group rank before the time
position, as Unread first's cursor carries its part. The scope key includes
whether groups are in use, so a cursor from the other state is refused: as
stale (`inbox-conversations-changed`) when a later write moved the generation,
else as `invalid-inbox-conversation-cursor`. When groups are in use, step 1 names
every group of every account with its group rank (`accountGroups` with
`nameAll`), and the page reads its headers from those named groups
(`groupedHeaders`), never through the time-index walk (`walkedHeaders`). Pages keep the group order with no duplicate and no missing
conversation. Each group pages independently. Earlier groups do not consume a later group’s page budget.

**Done counts and done rows** (add-inbox-priorities D8;
`src/db/inbox/priorityDone.ts`, `hooks/usePriorityDone.ts`). A group's count is
the number of conversations with done-hidden messages whose Done row has
`updated_at` at or after `inbox_priority_state.reset_at`. A conversation counts
once, in the smallest group among its done-hidden messages. While groups are not
in use, every done conversation counts in Always. The counts and the done list
take the section's source, account and All or Unread choice; People,
Attachments and Sort do not narrow them. `reset_at` starts as the migration
time, so Done marks from before migration 098 count as 0; Reset on the
Priorities page sets it to now.

- **Show done items.** When a group has done conversations, its subheader shows
  a **Show done items (N)** button with the number of done conversations. The page reads the counts (`brief:listPriorityDoneCounts`) together
  with the priorities, and again on the Inbox changes `attention-done` and
  `priorities`, after each Done or Undo, and each time Needs your attention
  accepts a new generation (a read, a rule, a mute, a Contact or a source
  change). Each read reads every open done list again too. The button's
  accessible name includes the count, and its description names the group.
- **Done rows.** Select **Show done items** to see the group’s done conversations directly below the
  subheader, before its waiting rows. Select **Hide done items** to collapse them. The rows load only when the
  user opens the list (`brief:listPriorityDoneConversations`, pages of 50 read
  to the end). A done row opens its conversation in Standard scope
  (`bucket=done`), because a done message is not in Needs your attention.
- **Take back a Done.** Each done row has a control that calls
  `undoConversationDone`. The messages of that last Done wait again, the row
  returns to the waiting rows and the count goes down by 1. Messages that an
  earlier Done covered stay done.
- **A conversation in both places.** A conversation with a newer waiting message
  and older done messages shows in the waiting rows and in the done list.
- **A group with only done conversations** keeps its subheader and done toggle
  and no waiting row, in its own `li`. The page does not know the rank of a page
  break, so `placeDoneOnlyGroups` (`InboxPriorityGroupHeader.tsx`) places such a
  group by the ranks of the shown rows:
  1. If a waiting row with a known, greater rank is on the page, the group
     shows just before the first such row. This applies only on the first page,
     or when the page's first row with a known rank has a lower rank than the
     group. Otherwise the group belongs to an earlier page.
  2. If no waiting row on the page has a greater rank, the group shows after the
     last waiting row, on the last page only.
  3. With no waiting row at all, every such group shows there, in rank order.
  4. A row with an unknown rank (no group, or a group that is not in the
     priorities snapshot) keeps its place and decides nothing.
  5. With matching off, Always labels both waiting and done conversations.

  Known limit: a group with only done conversations whose rank falls between
  the last row of one page and the first row of the next page shows on no
  page. The fix needs the rank of the previous page's last row, which the
  pager does not keep.
- **Failure.** A done list that cannot be read shows "Could not load done
  conversations." with Retry under the group, and keeps the rows it showed. A
  failed counts read keeps the last counts and shows no error; the next change
  reads them again.

**Refresh while matching runs** (D9). A batch of answers moves the attention
revision only when it adds or removes a match. Main announces the Inbox change
`priorities` at most once in 5 seconds during a run, and after each saved
priorities write. `useInboxConversationPages` treats it like `attention-done`:
it re-reads the counts and the shown pages in place, with no reload by the
user.

**List layout.** The scroll pane contains Needs your attention, its priority groups, and Always as the last group. The section header holds its disclosure and page controls. Matching progress appears in the pane while the matcher runs. Existing rows stay available while new results arrive.

## Unread state

Brief shows read status for today and the previous 29 local calendar dates. Older messages stay in history
and search. A wider view shows them without unread badges or read actions. The list and counts refresh
when the local day changes, even without a new import.

Inside this window, the user's choice in Brief takes priority. Otherwise `UNREAD_SQL` checks Gmail labels,
iCloud Mail and Outlook flags, Slack thread or conversation read points, and verified observations for
Teams, Messages and WhatsApp. [Teams chat positions](sources/teams.md#read-status-in-teams-chats) cover
saved messages even when the cache omits their content. Individual Teams flags remain available as a fallback.
Missing evidence preserves the previous verified observation.
Only Messages uses the original unread start as a fallback.

A WhatsApp unread count cannot identify a message. Brief shows only individually verified unread messages
and explicit local choices. A stable zero can confirm a read only for incoming IDs that both snapshots cover.
The check opens no chat and sends no read receipt.

The same rule applies to Inbox, the sidebar, Chat, Threads, Content, Contact conversations and Ask.
Expiry preserves original content and saved choices. Brief removes expired chat observations in batches.

**A chosen group stays on Unread page 1** (fix-unread-held-row-and-approval-card): choosing a conversation under
Unread holds it (`hold`, `hooks/useInboxConversationPages.ts`), so the re-reads the user did not ask for (a committed
sync, the choice's own read write and conversation-read job, other read-state changes, focus, timers) keep it at its
shown place, drawn read. Only an explicit list read removes it: Refresh, Retry, a page turn, Mark all read, leaving and reopening the
view, or a change of source choice, account, view or mode (a list that closes releases its holds). A group whose records left Brief (an account's removal, a Delete from Brief) is never kept, and at
most 25 are held, so page 1 stays within 50 rows. Counts, the page total and
warm pages stay the server's, so the total drops at once.

## Views, addresses and the source choice

Inbox is one page (`pages/InboxPage.tsx`). Each view value has its own address
(consolidate-inbox-filters; `INBOX_VIEW_PATHS`): All `/inbox`, Unread
`/inbox/unread`, Threads `/inbox/threads`, Starred `/inbox/starred`, and Drafts &
Sent `/inbox/drafts` and `/inbox/sent`.

**Unread and Starred are filters of All** (move-unread-starred-to-filters). The
view values `unread` and `starred` and their addresses stay, but the user turns
them on and off with 2 toggles in the Filters row, not in Inbox views:

| Unread | Starred | Address |
| --- | --- | --- |
| off | off | `/inbox` |
| on | off | `/inbox/unread` |
| off | on | `/inbox/starred` |
| on | on | `/inbox/starred?unread=1` |

A toggle opens page 1 as a new history entry. It keeps the source choice, the
mode and the open conversation. Starred clears People and Attachments, and its
address keeps the `mode` of All, so Starred off opens All or Unread in the
same mode. A conversation that the new list does not hold stays open: the
reader resolves it under the other list's scope (`fallbackScope`,
`components/inbox/InboxConversationReader.tsx`).

`inboxAddressRedirect` (`pages/InboxRedirects.tsx`) checks each address before
the page reads a list. An unknown view opens All. An old `?unread=1` address is
rewritten (replace) to `/inbox/unread` with its other parameters. A named view
drops a stray `unread` flag, except Starred, where `unread=1` is the address of
both filters. The retired Chat
addresses `/chat` and `/chat/unread` (→ Unread), `/chat/threads` and
`/chat/drafts` redirect with `replace`, keep their query (`RetiredChatRoute`, `pages/InboxRedirects.tsx`). The sidebar opens All. Open Inbox views in Sources to choose All, Threads or Drafts & Sent. Prioritized / Standard applies to All while Starred is off. A new list visit
with no mode in its address opens Prioritized. An explicit selection stays in
the visit address for reload and history navigation. Older Standard links that
name a message or conversation still open that target in Standard.

**Title, Sources and Filters.** The first band shows the view title. Select **New message** in the sidebar to open the compose panel. The title is Inbox on All with any state of the Unread and Starred filters. The second band centers Sources, which reads "All sources" until a source choice narrows the list. All shows Prioritized and Standard at the left while Starred is off, with the Filters and Sort icon buttons at the right. Open Filters to reach, in this order, Unread, Starred, People, Attachments, the date range, and Clear filters. Threads, Drafts and Sent omit these filters. The Unread and Starred toggles show no count; the sidebar and the Sources menu show the counts (`useInboxFilterCounts`). While Starred is on, People and Attachments stay in the row, unavailable, with the reason "Not available with Starred". People includes the Attention settings action. The Filters button counts Unread and Starred like the other filters, also while the row is closed, and an address with a filter on does not open a closed row. Clear filters turns Unread and Starred off and opens All. The profile retains the source choice, Filters row expansion and Sort. All shows its scope in Sources and its totals in the list and pager. Unread, Drafts & Sent and Starred retain their dedicated summaries and notices.

**Date range.** Prioritized starts at Last 14 days, including today. Standard and Starred start at Last 30 days. Each selection lasts for the app session, with a separate range for Prioritized. Clear filters restores the current mode’s default. A wider display range can include older saved matches. New model requests cover only the last seven dates. Bulk Mark all read is available in Standard Unread at its default range when other narrowing filters allow it.

Needs your attention starts expanded. Waiting conversations appear under static gray priority subheadings, followed by Always. Each subheading shows its unread conversation count. Hover the subheading or focus its action to see Show done items when available. Hover preserves the text and background colors. Within each priority and Always, the default sort shows the newest qualifying message first, regardless of read state. An explicit sort overrides this order.

**Row read actions.** A row on All, Unread or Starred offers Mark as read or
Mark as unread in its More menu. The date stays visible while the menu is open. Mark as read saves Brief's choice for
every unread message of the conversation: a chat through its Mark read job,
a mail thread through `markInboxConversationRead` (one transaction in
`markConversationRead`, `src/db/inbox/inboxConversations.ts`, over All's Inbox
membership, so a message arriving later stays unread). Mark as unread saves
the row's target. Opening a mail thread still marks only its target. Under
Unread a row marked read stays on the page until an explicit list read, as a
chosen row does.

Opening a row keeps the current Inbox list page, scroll position and open
sections. The row shows as selected while its reader loads. In Prioritized
Inbox, the selection identifies the section where you opened the row.

**The source choice** (`InboxSourceChoice`, `src/shared/web/inboxConversations.ts`)
is All sources, Email only or Messaging only (`{kind:'group'}`; the groups derive
from `SOURCE_DESCRIPTORS`' `chat` flag: a chat source is Messaging, every other
Inbox source is Email), or one source with one account or all its accounts. Every
Inbox read, count and warm page takes it, and cursors bind it with the view
(`scopeKey`), so a cursor from another choice or view is refused. It is saved in
the profile (`inbox_navigation_state`, [migration 070](migrations.md), a singleton row with
`choice_json` and `filters_shown`; owner `src/db/inbox/inboxNavigation.ts`),
never in prefs or browser storage. `inboxNavigation` / `setInboxNavigation`
(`src/main/ipc/inbox.ts`) read it in main and write it through
`writeWithoutHolding`, announcing `onInboxLocalChanged` (`kind:
'inbox-navigation'`). A saved choice naming an unknown, deleting or gone account
reads as All sources with `notice: 'unreadable'`; the sidebar says "Saved Inbox
source unavailable. Showing All sources." until the user picks a source, and a
pick then saves even when it equals the fallback. The renderer holds the choice
in `InboxChoiceProvider` (`lib/inboxChoice.tsx`, mounted in `AppShell`): a late
saved-choice read never overrides a newer pick, and a refused save restores the
last confirmed choice and says "Could not save the Inbox source." In addresses
the choice is `only=email|messaging`, or `source` with an optional `account`
(`inboxChoiceFromParams` / `inboxChoiceToParams`); `group=` keeps meaning the
selected conversation. An address whose choice differs from the last one applied
wins and is saved (a saved or old address, or Back, opens in its source and makes
it the choice); an address without one is rewritten from the saved choice. An
address naming a source that cannot be a choice (Apple Notes, a calendar;
`inboxAddressContentSource`) opens its record, or that source, in Content, and is
neither saved nor rewritten. Ask
citations open their thread beside the answer (ask-chats), not in Inbox, so they
leave the choice unchanged. Until the saved choice has loaded, no list, count or warm page reads
under the provider's All-sources default (`useInboxUrlChoiceState().loaded`).

**Sort** (harmonize-inbox-view-controls D4). All and Unread send `sort`
(`newest`, `oldest` or `unread`) in `InboxConversationScope`. The schema
refuses a sort other than `newest` on Threads, Starred, Drafts and Sent. It
refuses `unread` together with `unread: true`, also on Prioritized Unread. When
Unread first is saved, Unread sends `newest` (`inboxListSort`), and All keeps
Unread first. The reader's target request does not send `sort`, so a new order
never closes the reader. Prioritized sends the same `sort` to each bucket, so
the order applies inside each section. Warm first pages are kept per sort
(`inboxWarmKey`).

- Newest first is the default and the order from before this change.
- Oldest first is the exact reverse of Newest first. A conversation's place is
  still its latest held message, so the conversation whose latest message is
  oldest comes first.
- Unread first reads 2 parts in 1 cursor stream. Part 1 holds the
  conversations with an unread qualifying message, part 2 the others. Each part
  is newest first. Part membership comes from the Unread read's groups. Rows,
  counts and targets come from All's qualification, so each row equals its
  Newest first row. The totals equal Newest first's totals on every page. The
  cursor records the part of its last row.

The cursor generation does not include local read choices. A read choice made
while paging can therefore move a conversation from part 1 to part 2, and a
later page can show it again in its new place. The spec accepts this repeat:
the no-duplicate guarantee holds while read state does not change. A read
revision in the generation would restart the list on every read, and a
snapshot of part membership would need new storage. Both cost more than a rare
repeat.

**People and Attachments filters** (D5, D6, D10). Both select whole
conversations. Each adds one condition to `inboxQualification`: the message's
conversation identity (`identitySql`) is in a set of conversation identities
for its account. People has two choices, mutually exclusive: one Contact, or
Favorites (compact-inbox-density-and-controls D5). For one Contact, People reads
its set once per request through `conversationsOfContact`
(`src/db/contacts/contactRelations.ts`), from the Contact's identities through
`partyOfContactSql`. For Favorites, `conversationsOfFavorites` reads, in one
statement for each account set, the union of the sets of every current
Favorite (`favoriteContactIds`, by `contactFavoriteSql`), by the same
association rule. A hidden Contact is not a member, as in People › Favorites.
A conversation that several Favorites share is listed once.
With no Favorites the sets are empty: the list is empty and says "No
conversations with a Favorite for this selection.", never the unfiltered list. Attachments reads its set
through `conversationsWithAttachments` (`src/db/source/sourceAttachments.ts`).
Every message of a listed conversation qualifies as it does without the
filter. A listed row, its counts, its unread state, its target and its reader
therefore do not change. The Attachments set is also held per committed state
(`readMemo`, keyed by the accounts): page 2, the other Prioritized bucket and a
repeat read use it again, and any commit reads it again.

- **Scope.** The filters scope the open list, its pages and the list head's
  counts only. They do not change the sidebar counts (`inboxFilterCounts`),
  the source menu counts, Threads, Starred, Drafts, Sent, Search, Ask or MCP.
  Under a filter, the list head's messages come from the filtered list read's
  own step-1 total (`messageCount`; Prioritized uses its waiting total), never
  from the sidebar counts. Unread withholds Mark all read while a filter is on
  (D9).
- **Address.** All and Unread keep the filters in the address: `contact=<id>`
  or `people=favorites`, and `attachments=1` (`inboxFilterParams`,
  `setInboxFilterParams`, `withInboxFilterParams` in
  `src/shared/web/inboxConversations.ts`). An empty `contact`, or one longer
  than 1,024 characters, is not a filter, and `attachments` counts only as `1`.
  An address with both `contact` and `people=favorites` reads as the Contact
  only, so a read never gets both; the zod schema refuses both. The profile does not save the filters, so
  they do not persist across relaunch. Threads, Starred, Drafts and Sent
  ignore them. A source choice keeps them. Clear filters removes both.
- **View selector.** The Inbox views menu lists All, Threads and Drafts &
  Sent. All has the check while Unread or Starred is on. Its Threads and
  Drafts & Sent options drop `contact`, `people=favorites` and `attachments`.
  The Unread toggle keeps them; the Starred toggle drops them.
- **Cursors.** `inboxConversationScopeKey` includes `sort`, `contactId`,
  `favorites` and `attachments`, and a Favorites cursor's generation includes
  the current Favorites (`favoriteContactIds`), so a cursor from before a
  Favorite is added, removed or hidden is refused. A cursor from another sort, another
  People choice or another Attachments state is refused through the
  existing path (`invalid-inbox-conversation-cursor`), and an Unread first
  cursor's part must match its sort. Because the key now holds `sort`, a
  cursor kept across the update that added it is refused once.
- **People.** The popup's Favorites count is the People page's Favorites total
  (`listPeopleFavoritesPage({ limit: 1 }).total`). Brief reads it when the
  Filters row opens and again each time the People popup opens. A pending or
  failed read shows no number. The picker searches Contacts by name
  (`listContactsPage({ filter: 'all' })`, the 200 ms pause of the Attention
  rules People view). `useInboxContact` reads `getContact` again on each
  Contacts change. A null answer (deleted) or another id (merged into another
  Contact) means the Contact is gone. The page then removes `contact` from the
  address with `replace` and shows the notice "The chosen Contact is no longer
  available. The People filter is cleared." The same path clears an old
  address that names a gone Contact (Back, reload).
- **Attachments.** A record counts when the reader lists a file attachment for
  it. For mail, `sourceAttachments.ts` (`cidImageSql`) keeps out only the
  images that the reader draws in place: an `image/*` part with a Content-ID
  (Outlook: a `file` part), whatever its Content-Disposition or Outlook
  `isInline`. This is the reader's rule (`emailOriginalReads.ts` inline parts,
  `emailImages.ts` `inlineSlot`). Every other part counts, as the reader lists
  it: an inline-disposition PDF, and a part that Gmail sends with its data
  inline. Mail body parts (`body_format`) do not count. The set does not read the HTML body's `cid:`
  references, because a set statement never reads message bodies. iMessage and
  WhatsApp stickers do not count. A Slack tombstone does not count. A file
  whose record the source deleted before Brief held it (the `cancelled` state
  with `SOURCE_DELETED_FILE_CODE`) does not count. A file that Brief has not
  downloaded counts; the filter does not test the disk. Under Attachments, an
  empty list reads "No conversations with attachments for this selection."
  (with People: "…with <name> and attachments…").

## Sidebar filters and counts

One reader read, `inboxFilterCounts()` (`src/db/inbox/inboxFilterCounts.ts`),
returns one row per visible account: `{accountId, source, all, unread,
threadsWithNewReplies, starred, drafts, sent}`. `all` and `unread` come from
`inboxAccountCounts` (the single owner of the unread rule, now also limited to
held records, so a count agrees with its list); `threadsWithNewReplies` from
`countChatThreads` with `unreadReplies`, issued only for Slack, iMessage and
Teams accounts; `starred` counts conversations, `drafts` and `sent` messages. Main's
handler drops any account that is not visible when the reply lands, so a
removing account never counts. The renderer's one store
(`lib/useInboxFilterCounts.ts`; `useInboxFilterCountsOwner` mounted once in
`AppShell`) sums the rows for the choice, for each sidebar filter and for each
source-menu option (`sumInboxCounts`); a pending or failed first read shows no
number, never zero, and a failure keeps the last good rows. It re-reads at once
on a read choice, focus, a star, a Chat favorite, draft, follow or read, and
after 1 s of quiet, capped at 3 s, on source, connector and read-job progress
changes; a Settings Disconnect drops every row and pauses it; it reads no source
summary, so Settings stays free of them.

**Unread drops at once.** A read choice lowers the source-wide Unread count before
the next count read (`inboxFilterCounts.pend`). The Unread list head starts with
the date-scoped total from its list read. With no People or Attachments filter,
it applies the local read adjustment for the current list. A chat Mark read job
counts its target once. The app removes an adjustment when a read reflects the
save or when the save or job fails.

Units: Inbox and Unread show unread qualifying messages; Threads shows threads
with new replies; Starred shows starred conversations; Drafts & Sent shows
drafts. The source menu counts what the open view holds ("in Inbox", "unread",
"with new replies", "starred", "drafts", "sent").

**Unread and Clear filters.** Unread filters the conversation list in place. The toolbar shows its pressed state and the sidebar shows the unread count. Standard keeps its bulk-read action when available. Prioritized shows matching progress. Select the × at the far right of Filters to clear active filters and return focus to the date picker.

## Starred

`listInboxStarred` (`src/db/inbox/inboxStarred.ts`, reader read) lists every held
conversation, in or out of Inbox membership, carrying a star, through the same
conversation identity as All. With `unread: true` (the Unread filter on Starred,
`INBOX_SCHEMA.starredPage`) it lists only the starred conversations with an
unread held message, by `UNREAD_SQL`. This is a conversation-level rule: the
unread message does not need to carry the star or to be an Inbox member.
`starredFilter` adds the condition as one uncorrelated set: the starred
conversations of the account, each tested on its own history index
(`INBOX_HISTORY_INDEX`). The flag is part of the cursor scope, so a cursor of the full
Starred list is refused. The Starred count does not follow the flag. Source stars: Gmail's STARRED label
(`gmail_messages.provider_starred`), Apple Mail's flag, Outlook's flag on a
message in a held folder (`outlook_mail_messages.provider_starred` with
`held=1`; "Flagged in Outlook"), Slack's starred conversation and a WhatsApp
starred message (`whatsapp_starred_messages`, acquired beside records;
docs/sources/whatsapp.md). Brief stars: a chat
conversation's Brief star **is** its Chat favorite (`chat_favorites`
conversation target; starring in Inbox adds it to Chat › Favorites and the
reverse holds); mail has its own table, `inbox_mail_stars`
(`src/db/inbox/inboxMailStars.ts`), keyed by native thread, else by record
(`dec-mail-star-record-key`: Starred also matches record stars against every
record of a group, and unstarring a thread removes both keys). Every grouped row
and reader target carries `stars: StarOrigin[]` (gmail, apple-mail,
outlook-mail, slack, whatsapp, brief) for line 3 and the star control. Unknown
is not "not starred": WhatsApp stars are unknown until the account's first
check acquires them (`whatsapp_starred_state`) and Slack's until its preferences
are acquired; a row then carries no source star and only the list head says
"Stars not yet known for …". A mail account with more than 500 starred threads
falls back to walking the account's index (TODOS.md). Star writes bump migration
067's per-account Inbox revision, so open pages refresh.

`setInboxStar({conversation, starred})` (main, `writeWithoutHolding`) refuses a
removing account and announces `stars` (`onInboxLocalChanged`). It writes in one
transaction (unify-inbox-stars D4; `setConversationStar`,
`src/db/inbox/conversationStar.ts`):

- **Remove star** removes every star of the conversation in Brief: the Brief
  conversation star, each starred Gmail or Outlook message (sent to the
  provider through the exact-message star sync), and an Apple Mail flag, a
  WhatsApp starred message or a Slack starred conversation through a
  Brief-local "not starred" choice. A local choice sends nothing.
- **Star** on a Gmail or Outlook conversation stars its latest held message and
  sends that star to the provider. Other sources write the Brief conversation
  star (for a chat, its Chat favorite).

A Brief-local "not starred" choice (`message_stars` with `starred=0` for Apple
Mail and WhatsApp; `conversation_star_opt_outs`, migration 097, for Slack) stays
until the user stars the conversation or the message again in Brief. A source
refresh does not restore the star. In the renderer
(`components/inbox/InboxStar.tsx`) a conversation has one star control on its
row and one in its reader (S). The control is set when the conversation has a
star of any origin; no read-only mark stands beside it. While a local choice
hides a source star, the tooltip adds the origin ("Star · Still starred in
Slack"). On a row the star and More show only while the row is hovered or
focused, its More menu or sender card is open, or the pointer is coarse; a set
star always shows. A failed save reverts the star and offers Retry; the latest
save wins.

**Exact-message stars** (message-stars; complete-uat-ws03-chat-threads-stars D4–D8) are distinct from these
conversation stars: `message_stars` (migration 083, owner `src/db/stars/messageStars.ts`) holds a Brief star on one
held message, and a group with one has the origin "Starred in Brief". Each Starred row carries
`starredMessageCount` (held messages with a message-level star of any origin) and `notSynced`; line 3 adds "Not
synced" when one of the group's message stars is Not synced. A row with starred messages shows a disclosure, "1
starred message" / "N starred messages" (`components/inbox/InboxStarredMessages.tsx`), that reads
`inboxStarredMessages` only when opened, newest first and at most 50 a page; each message is a button (sender, time,
excerpt) opening the reader at that exact record (`record=` plus `group=`). The empty state ends "Star a conversation
from its row, or a message from its toolbar." The message's own Star (`components/stars/MessageStar.tsx`, first in
every mail and chat message toolbar) reads `messageStarStates` for mounted rows (at most 50 ids a read, coalesced per
frame, read again on `stars` and on a committed source change) and writes `setMessageStar` / `retryMessageStar` in
main. Gmail's star syncs to the message's STARRED label and Outlook's to its flag once the account allows star sync
(`STAR_CAPABILITY`; [Gmail](sources/gmail.md), [Outlook Mail](sources/outlook-mail.md)): Saving…, Synced, or Not
synced with its reason, "Allow star sync in Gmail" or "Allow star sync in Outlook" opening the consent; every other
source is Only in Brief, so nothing is sent to it. A provider's own message star on a source
Brief does not write (Apple Mail's flag, a WhatsApp starred message) sets the message's Star, with the origin as its
status ("Flagged in Apple Mail"); removing it writes a Brief-local "not starred" choice (unify-inbox-stars D2, D6).

## Threads

Threads (`components/inbox/InboxThreadsView.tsx`) is Chat's relevant-discussion
feed (`chatThreads`, `chatThreadExcerpts`, `chatThreadReplies`, unchanged; see
docs/chat.md) under a `ChatScope` mapped from the choice: its Slack, iMessage
and Teams sources and accounts. Email only, a mail source or WhatsApp issues no feed read
and shows a truthful empty state. The list head shows threads with new replies;
cards open once their excerpt loads, and replies are disclosed on open. The
reader opens only thread-feed messages (a root or reply of an eligible
discussion) under `/inbox/threads`; anything else reads as unavailable.
Each card names why it is shown (`ChatThread.reasons`, read for the listed page
only, never by counts), in this order and copy: `Followed in Brief`, `Mentions
you`, `@channel`, `@here`, `@everyone`, `You replied`, `You started this
discussion`. Slack and iMessage cards offer Unfollow, and a Slack discussion's
thread pane offers Follow when Threads does not show it and Unfollow when it
does (`chatDiscussionState`); a commit moves the feed and the Threads count,
and a failure keeps the previous state and offers Retry
(`components/chat/ThreadFollowButton.tsx`).

## Drafts & Sent

`/inbox/drafts` and `/inbox/sent` share one view whose list head carries Drafts
and Sent scope tabs with their counts. `listInboxDrafts` / `listInboxSent`
(`src/db/inbox/inboxOutbox.ts`) merge per-source streams newest first under one
cursor: Drafts holds Brief's local chat drafts (`chat_drafts`), private
Markdown email drafts (`email_compose_drafts`), Gmail `DRAFT`-labelled
messages (`provider_draft`), Apple Mail Drafts-mailbox messages and Outlook
drafts in a held folder. A private draft suppresses an imported twin when
Brief verifies its exact provider binding or import origin in the same
account and generation. Sent holds imported outgoing chat
messages (each adapter's `outgoingWhere`), Gmail `SENT` (`provider_sent`), Apple
Mail Sent-mailbox messages (mailbox roles: docs/sources/apple-mail.md) and
Outlook Sent Items messages (`provider_sent`, held). Rows use `InboxRow` through
`components/inbox/InboxOutboxList.tsx`, led by "To …". The sender card's
header names the account, then the place: "Saved in Brief", "Draft in Gmail" /
"Draft in Apple Mail" / "Draft in Outlook" or "Sent".
A local chat draft opens its editor embedded in the reader pane (save, Discard;
no Send). A private mail draft opens the shared composer at
`/inbox/compose?resume=<logicalId>`; an acquired Gmail, Apple Mail or Outlook
draft opens by its held record after exact provider validation. Choose
**Edit draft** to copy a supported provider draft once. Reopen its **Saved
in Brief** row to continue editing the copy. New emails start blank and save
in Brief. Send immediately verifies the saved revision and keeps the
imported original at the provider. New message opens the shared composer
at `/inbox/compose` for an eligible mail account
([email compose](validation/email-compose.md)). Opening a Drafts or Sent row marks nothing read, and those views
hide the reader's read toggle. Mail outside the import window or in unimported
mailboxes is not shown.

## Mark all read

Unread's list head offers **Mark all read** for the current choice
(`components/inbox/InboxMarkAllRead.tsx`) while its Unread count is above zero.
It is not shown while the People or Attachments filter narrows the list (D9),
because it marks the whole source choice.
`startInboxMarkAllRead({choice})` fixes the record set in main at invocation
(Decision 9): it pages `inboxUnreadSnapshot` through the reader, 500 ids a page,
all under page 1's watermark (the highest `source_records` row, carried in the
cursor), behind the account fence, then hands the ids to the backfill worker's
existing `chat-mark-read` job (`action: 'start-inbox'`), which writes
`record_read_state` in yielding batches with progress and Cancel
(`cancelInboxMarkAllRead`, Inbox jobs only; a Cancel refused because the job is gone,
`inbox-read-job-missing`, ends the control's job and the trigger returns). A paused or
failed job shows how far it got with Retry, a new start. A message arriving after invocation
stays unread. No clock bounds the snapshot, so its pages agree whenever they are read (the chat unread start is
fixed). If the snapshot changes between pages or an account starts
removal, nothing is marked and the start fails with `inbox-changed-retry` ("The
Inbox changed while Mark all read was preparing, so nothing was marked." with
Retry); it is never restarted automatically, because a new watermark would take
later arrivals. Accepted residual: a message that was read at invocation and
turns unread between snapshot pages may be marked read. Each job report is
announced as `inbox-mark-all-read` and moves its accounts' pages; Delete prunes a
removed account from a running job. Only Brief's read state changes. The
control's status lives in the view: leaving Unread loses it while the job runs
on (TODOS.md).

## Reading

Heavy reads run on the readonly ReaderPort (`inboxConversations.ts`,
`inboxEmailThreads.ts`, `inboxChatHistory.ts`, and for the filters `inboxStarred.ts`,
`inboxOutbox.ts`, `inboxFilterCounts.ts`, `inboxViews.ts` and the Unread snapshot);
main's `ipc/content.ts` (grouped pages, view-aware target resolution) and
`ipc/inbox.ts` (Starred, Drafts, Sent, counts, stars, navigation, Mark all read,
through the shared `ipc/accountFence.ts`) validate and fence scope/account/generation
changes before and after awaits. Context details
add a group-checked path without relaxing legacy direct-link membership or file
authorization. Migration 068 only adds account/native-thread/date/record-ID mail
history indexes. Every page/refresh response contains at most 50 groups/messages;
the renderer asks for 25 (`INBOX_PAGE_SIZE`, `src/shared/web/inboxConversations.ts`)
per conversation page and per reader window (speed-inbox-and-unread). All sources
reads its page beside coverage instead of after it (main already hides deleting and
disconnecting accounts); a single source still waits for coverage. Grouped cursors bind scope and committed attention/source/read generations. Page 1
refreshes quietly; later pages show a changed notice and restart coherently on
Refresh or paging. A failed Next retains the current page. Reader selection is
independent of list refresh and retains a just-read target as its navigation pivot.

`useInboxConversationPages` owns grouped pages; `InboxConversationReader` resolves
stable group plus exact `record=` selection and still accepts legacy record links.
`ConversationReaderFrame` and a typed `ConversationReaderPort` share Inbox's exact
toolbar, spacing, histories and detail/media presentation with Ask's thread pane.
Inbox's target wrapper still requires Inbox qualification; Ask independently
authorizes the saved branch's held native target, including non-Inbox messages.
Both wrappers use `heldThreadHistory.ts` for bounded native context. Host-scoped
session keys keep their cached windows separate. Ask automatically marks only
its selected displayed message, retaining Inbox's existing row/conversation rules.
Inbox puts its star in the frame's `actions` slot (Ask's pane has none), and
`closeOnEscape` lets Escape close Inbox's local draft editor, which has its own head.
`InboxChatReader` shows bounded chronological held context, anchors an attention
reply to its exact original/reply and independently discloses native Slack/iMessage
replies. WhatsApp quotes keep native quote navigation. Missing originals and partial
history are explicit. `InboxEmailThreadReader` loads header windows, expands the
selected message and initially collapses every other body, including newer sent or
archived context. Explicit expansion uses the existing detail/media components. An HTML body shows in the original email view (native-email-rendering, [Architecture](ARCHITECTURE.md#original-email-view-native-email-rendering)): each expanded email is an open, which records its last open and downloads its images.
The mail pane shows source/account and pane controls, the subject with exact-message actions, then sender/recipient/date facts. Chat keeps conversation facts without mail addressing. There is no
Previous/Next/Latest target row or header read toggle. U retains the selected
record toggle. **Choosing** a row (click or Enter) marks its target read at once when the target
is unread (`targetUnread` on the row; `useReadState.choose`, `setRecordRead`), and a
mail row whose target is already read changes nothing; an iMessage, WhatsApp or Slack row also
starts the conversation's Mark read job (`markChatConversationRead`, local read
state only, which skips any message whose choice changed after its snapshot; a job
paused by a worker crash is not resumed, so the window ends it like a failed one: choosing the row again
starts a new one). The
chosen row is drawn read from an overlay kept per bucket (Standard or Needs your attention), fenced per choice and retired once a list read carries a new count (a chat
row's holds until its job completes, then follows the same rule); a failed save or
job clears it and shows Retry. An opening without a choice (Back, link,
reload) marks the **qualifying target once displayed**, with no delay, never
surrounding/disclosed/offscreen context. Chat's exact-message Mark unread and Show
more use existing local read actions; chat Reply acts on the reply box (see "Reader
reply box"). Mail exposes exact-message Mark unread beside the selected subject and on other messages' expanded or collapsed headers. In Inbox, Reply, Reply all and Forward follow the selected email body. If the selected Gmail or Apple Mail message has a source link, its heading shows Open in Gmail or Open in Apple Mail.
Management placeholders live inside each mail
message's More menu. Message stars retain their source rules. The selected mail
actions stay visible in the main header. Chat messages start their body directly
below the sender. Direct messages use the same thumbnail inset as other chat messages.
Message actions sit outside the sender-to-body gap. With a fine pointer in a
window wider than 700 px, the action bar floats over the top-right edge of the
hovered message, as in Slack, for incoming and outgoing messages; narrower
windows and coarse pointers keep the inline bar (above an outgoing bubble, below
an incoming body). Outgoing Messages and WhatsApp bubbles keep their timestamp
below. Expanded replies
use the [compact reply layout](DESIGN.md#inbox-reader).

Select an image attachment thumbnail to open the [image preview](designs/reader-media.md#image-previews-in-inbox-and-chat)
inside the reader. **Full screen** hides the controls in that pane. The Inbox list stays available.
Select **Close preview** to return to the same place in the conversation.
Hover or focus reveals the actions without moving the message.
An open menu keeps the bar visible. Compact and coarse-pointer layouts
show the actions directly. Explicit unread fences automatic/retry
races. Context chat media does not automatically request files or grants; the
selected visible message and explicit file controls retain existing authorization.
Explicit email compose is the mail provider-write path (validation/email-compose.md). `useInboxWindow` holds four transient reader
sessions with loaded windows, independent expansion IDs and record/offset anchors;
Each new navigation opening starts at its selected target (see "Clicked-message pin"); Back restores that
opening, revalidates in batches of `INBOX_PAGE_SIZE`, and account removal purges inactive sessions.
Bodies never enter browser storage. Retained data stays readable; cleanup/denied
reads and failed counts/history/read choices remain truthful with Retry. Calendars,
notes, vaults and Drive remain in Content. See
[`docs/designs/inbox-conversations.md`](designs/inbox-conversations.md).

Warm first pages (`lib/warmPages.ts`, `useWarmPages` mounted once in `AppShell`)
keep page 1 of All and Unread for both Standard and Needs your attention in window memory. Each page uses its mode's date range, sort and saved source choice,
so a sidebar click draws at once: `useCursorPages`' `initial` page shows, then the
usual quiet page-1 refresh runs. Nothing is read until the saved choice has
loaded; a new choice drops the previous choice's unheld Inbox pages, discards
their reads in flight (`keepInbox`) and prepares the four replacement pages. Priority edits invalidate the waiting pages. Chat Unread is gone and
no Chat page is warmed; Threads, Starred and Drafts & Sent are not prepared. The
warmer reads about 1 s after launch and again, debounced by 1 s with a 3 s cap
from a burst's first trigger (so an import's continuous change notices cannot
starve it), after source changes, read choices, window focus and the end of a
Disconnect pause; it
skips a key a mounted list holds (that list writes its own page 1 back), and a reply
is kept only if nothing moved since it started. Pages holding an account are dropped
when retention announces its removal (`SourceDataChange.removal`) and when coverage
no longer shows it; an ordinary change notice keeps them until the refill replaces
them (memoize-unchanged-inbox-reads). A Settings Disconnect
(or a retention retry) drops them all and pauses the warmer until it finishes.

Sources shows the scope and the worst status of its enabled accounts. If all checks are healthy, the accessible summary names the oldest check. A warning glyph marks an account that needs attention. The popover lists scopes, provider counts and per-account status. It also holds coverage, Inbox views and Refresh Inbox. Refresh Inbox reloads the list. Open Settings offers source recovery when it applies.

The fidelity record describes the Electron capture and comparison against the approved Subframe frames.

## Compact reader layout

The shared Inbox and live Ask reader uses the selected message for its compact
header. Mail shows source/account, subject, sender, recipient summary and date.
Message details exposes full addresses and the exact date. Other expanded mail
keeps its own envelope. Chat shows its conversation/channel without mail fields.

The shared mail reader shows one selected-message header. Its exact-message actions sit beside the subject. A compact history strip names earlier, later or other held messages. Select Show to access their independent expansion controls. Select Hide to return to the selected body. The selected body and reply draft keep their owners.

Inbox offers Expand reader and Restore split view above 900 CSS pixels. Expansion
hides the mounted list and keeps the same reader, history, media and composers.
The reading column has a 760px maximum. Close or another opening resets width.
A breakpoint change retains the current opening's explicit width choice.
Preserve the visible record and viewport offset through width and tray changes.
Ask retains its current split width and has no Inbox star or expand control.

## Reader reply disclosure

A Slack reply summary opens Thread inside the reader area. One original owns
each discussion. Close or Escape returns to the same Inbox selection, reading
position and trigger. Messages displays its native replies inline, and
WhatsApp shows its same-chat quote inside the message.

Eligible live readers start with a blue reply opener. A restored draft starts
collapsed with Continue reply and does not take focus. Opening and collapse keep
the source composer mounted. They create no draft, save, file request or send.
The tray grows upward to 60% of the reader height, then its editor scrolls.
A source that permits local drafts without sending uses a neutral opener.
Apple Mail currently shows its unavailable reason outside a tray.

Keep pending saves, recipients, attachments, ownership, Undo and unknown outcomes
with their existing source owners. Show current save/send feedback when collapsed.
Keep a blocking error reachable and refuse collapse while it needs the editor.
Explicit message Reply reveals the tray before the existing target/focus actions.
Escape dismisses a nested popup first, then collapses the tray, restores Inbox
split width and finally closes the ordinary reader. Rich editors retain their
own key handling. Collapse returns focus to the opener.

The following source rules also apply inside the disclosed tray.

## Reader reply box

If Brief warns that your changes are unsaved, choose **Keep editing** to stay in the reader. **Leave anyway** continues to the requested destination. A private copy can remain in Brief even when the provider did not confirm the save. See [navigation history](designs/navigation-history.md#leave-a-composer).

The Inbox reader places the mail composer below its selected message. The live Ask reader and Inbox chats use a reply box below the scrolling history (`components/inbox/ReaderReplyBox.tsx`, mail part
`MailReplyBox.tsx`; improve-inbox-reply-composers). It serves every live email
thread and every live Slack, WhatsApp and iMessage conversation. Frozen Ask copies,
unavailable conversations and other sources show no box. Message actions in the
reader reach the box through `readerReplyContext.ts`; outside the reader they keep
their standalone behavior. Rules: [inbox-conversations](../openspec/specs/inbox-conversations/spec.md),
"The conversation reader ends with a reply box".

- **Nothing until the first edit.** An untouched or focused box creates no draft,
  no compose session, no provider draft and no file request. Typing, a paste, an
  attachment or a formatting control starts the draft. A conversation that cannot
  send shows the reason and its Settings step, and its draft still saves locally.
- **Chat.** The box renders the conversation's own composer, so each target keeps
  its chat draft. Slack Reply makes the box a thread reply to the canonical parent
  and opens Thread in Inbox. Back restores the channel. The writer saves the old draft before switching targets. A Slack
  thread-reply target opens the box in that thread. WhatsApp Reply adds the exact
  quote. iMessage keeps Reply in Messages and does not change the box. No chat
  Reply in the reader leaves Inbox.
- **Email.** The box names its target ("Reply to Ana Ruiz · Oct 28") and has a
  Reply, Reply all and Forward chip. The default target is the newest held message
  that is not a draft. The per-message toolbar Reply makes its message the target
  with Reply chosen and focuses the box. Inbox places Reply, Reply all and Forward below the selected message. The X collapses the inline draft. The editor grows to the available reader height and scrolls after it reaches that limit. Standalone mail details keep their own inline composer ([email-compose](../openspec/specs/email-compose/spec.md)).
  The box mounts `MailComposer` with `placement: 'box'`, which waits for the first
  edit before `composeOpen`. Eligible Apple Mail accounts on macOS use the same inline controls. Brief shows the unavailable reason when the account cannot compose.
- **Quoted email content.** New Reply and Reply all drafts replace unsupported quoted elements with visible, editable text placeholders.
  Supported text, formatting and nested quotes remain. The original message stays unchanged.
  Images do not load. Placeholders appear in the reviewed outgoing email as ordinary text.
  If authored markup cannot open in rich mode, the complete draft stays editable in source mode.
  Unsupported authored markup still blocks provider save and Send until corrected.
- **Email recipients.** The box shows To and, when present, Cc before the draft exists. The inline Inbox box shows Subject and puts From with formatting options. It has no summary line. `composeReplyPreview` computes To and Cc
  with the draft's own rule (Reply-To, the sender, the other recipients for Reply
  all, without the account's own addresses). The preview reads local data only. It
  creates no draft, no session and no provider request.
  Forward starts with an empty To. Until the preview answers, To and Cc show a
  loading state, and To, Cc and Subject accept no edits. If the target is a draft,
  the box moves to the next older message. When the box already holds text, the
  refused open moves it with the text. Other refusals show the reason and no
  recipients.
  - To, Cc and Bcc are chips (`compose/RecipientField.tsx`). Enter, comma,
    semicolon, Tab or leaving the field makes a chip. A pasted list makes one chip
    for each entry. An entry that is not an address stays as a marked chip and
    blocks Send.
  - 2 or more typed characters show up to 8 suggestions from local email
    identities only: contact cards and the senders and recipients of held mail
    (`emailRecipientSuggestions`). Suggestions make no network request.
  - The Cc and Bcc links each show their row. The Inbox box shows the subject for each mode. Other reply boxes expose it through Edit subject. Forward always shows it.
  - A recipient change is a first edit. It opens the draft, and the user's To, Cc
    and Bcc win over the computed values.
  - Text still in a recipient field becomes a chip before Send, Close or Escape.
    With a suggestion highlighted, Send takes that suggestion.
  - Rules: [email-compose](../openspec/specs/email-compose/spec.md), "Recipient
    fields edit addresses as chips with suggestions", and
    [inbox-conversations](../openspec/specs/inbox-conversations/spec.md), "The
    email reply box shows and edits its real recipients".
- **Saved reply drafts reopen.** The box reads the thread's active Brief reply
  drafts (`emailThreadReplyDrafts`, no fields or body text) and reopens the newest one,
  also after a restart. A sent or discarded draft does not reopen. A change of
  target or choice keeps each draft with its own target; nothing moves between
  drafts.
- **Persistent box.** The box has no Close. Escape saves the draft and keeps the
  box. Choosing another row saves through the usual leave rules and sends or
  discards nothing.

## Clicked-message pin

A fresh opening keeps its target message in view while bodies, media, files and
neighbour heights load (`lib/useTargetPin.ts`, used by both readers). The pin
stops at the first user input (wheel, touch, pointer press, scroll bar or a
navigation key), at the first edit in the reply box, or 5 seconds after the
opening. It never moves the reading position after it stops. Back keeps the
restored reading position instead. The target row also shows a highlight
(`reader-target--flash`) that fades within 2 seconds, without animation when the
system asks for reduced motion. Rules: [inbox-conversations](../openspec/specs/inbox-conversations/spec.md),
"Opening context anchors an exact qualifying message".

## Composer controls

Every outbound composer (mail, Chat, the reader reply box and the Contact reply
box) uses one control layout from `components/compose/ComposerControls.tsx`:
formatting icons in a row above the field, and action icons (attach, mention,
preview) at the left of the footer before the save status and Send. Formatting,
attach, mention, preview, quote and file controls are icon buttons with names and
tooltips; Save, Discard, Close, Send and recovery choices stay text buttons. Each
source shows only the marks it can send: iMessage and SMS show no formatting row,
and Slack offers no attach. Markers are
ordinary draft text (`src/shared/web/composerMarkers.ts`). The mail toolbar keeps
MDXEditor's controls with bundled icons. The per-source table lives in
[composer-controls](../openspec/specs/composer-controls/spec.md).
