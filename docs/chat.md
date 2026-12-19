# Provider Chat and Brief navigation — detail AGENTS.md points to

See also: [Option C design](designs/chat-option-c.md).

## Leave a chat draft

Brief checks the latest local save before navigation. If the save fails, keep the chat open and correct the draft. For a message that has no saved draft yet, choose **Keep editing** to retain the recipients and text. Navigation never sends the message.

## Conversation layout and editing

Use the available width of the reader for the history and the composer. Keep the Inbox list in split view. Expand the reader to use the remaining workspace. Keep individual bubbles bounded. Use the same surface as the rest of Brief. Use equal icon sizes within each toolbar and the blue action color for reaction borders.

Show all formats that the destination supports before focus. Select a format before typing or select text to format it. Use Ctrl+B or Ctrl+I for bold or italic (Command on macOS). A WhatsApp text reply stays in place during autosave. Attaching files shows their send order. Slack and WhatsApp use the same draft text and mention metadata as before. In Slack and formatted mail, select text and choose **Link**. Use the same steps for replies in Inbox and contact details. Enter an HTTP or HTTPS address and select **Save**. To change the address, place the cursor inside the linked text and choose **Link** again. In Slack, use **Edit source** to inspect the punctuation. For WhatsApp, Teams, Messages and SMS, paste the full URL.

Check progress and confirmation beside Send. When you start the next draft, its save status replaces the confirmation. After a chat part leaves Brief, its delivery state shows under the sent message in the conversation, not in the composer (see [Delivery state in the conversation](#delivery-state-in-the-conversation)).

In a direct message or group DM, hover over a linked name in the header to see the profile. You can also focus the name with Tab. Select it or press Enter to open the Contact. In a direct conversation, a name that no Contact holds shows the card for its recorded identity.

WhatsApp photos and files appear without an empty-message notice. Select an image thumbnail in Chat or Inbox to fit the whole photo in the reader. The conversation list stays available.

Select **Full screen** to hide the controls within that pane. Move the pointer over the photo or use the keyboard to show the controls. Press Escape to close an open menu, then to exit Full screen. Select **Close preview** to return directly to the conversation. The draft and reading position stay in place.

### WhatsApp albums

A WhatsApp album shows as 1 grid in a Chat conversation and in the Inbox reader (messaging-polish D3). Brief groups only by WhatsApp's own stored album link, from 1 sender in 1 conversation. Brief never infers an album from time, sender or media type. See [WhatsApp › Albums](sources/whatsapp.md#albums).

- **Grid.** Up to 4 tiles, 2 in each row. With 3 tiles, the first tile fills the first row. The sender line and the time show once for the album.
- **+N.** When more album members are loaded, the fourth tile shows "+N". N counts only the loaded members: WhatsApp gives no member count, and Brief does not load more history to complete an album. A member outside the loaded window joins the grid when **Load older** or **Load later** loads it. 1 loaded member shows as an ordinary message.
- **Caption.** The caption shows once, under the grid. WhatsApp keeps it on 1 member, usually the first. A member without a caption shows no empty-message notice.
- **Actions.** Each member is still its own record. Its tile carries its own star, reactions, reply and file actions, shown on hover or focus of that tile. The album row has no toolbar of its own.
- **Viewer.** Select a tile to open that member's file in the shared media viewer. **Previous item** and **Next item** move through the members loaded when you opened the album. Reopen it to include later arrivals. A video opens paused. **Close preview** closes the viewer. The viewer also shows the actions and file actions of the open member, so members after the fourth have them too.
- **HD copies.** WhatsApp can send an HD copy of a photo or video as a separate message. The HD copy of an album member draws no row of its own. The member's tile and the viewer use the HD copy when it has a thumbnail grant, else the first copy. The star and the other actions stay on the member. The HD copy of a photo outside an album shows as its own message, as before.
- **Thumbnails.** Tiles use the existing thumbnail grants, at 1 per record. Nothing in the grid starts a download.
- **Older albums.** Messages that Brief imported before migration 132 have no album link. The first import after the upgrade reads the history of each chat with a photo or video in the window again, 1 time (see [WhatsApp › Albums](sources/whatsapp.md#albums)).
- **Not grouped yet.** Chat feed cards, the Contact conversation and Ask cited threads show each member as its own message (TODOS.md).

Select an HTTP link in a message or Ask answer to review the original address. Choose **Open HTTPS version** to request the secure address in the browser. Some sites do not support HTTPS.

## Timeline and Thread

Slack uses a flat transcript with a 36 px rounded-square avatar, sender and
time on one line, and reactions below the message. The reply summary opens
one Thread pane and shows the held reply count. Contact, Chat and Inbox use
the same source row and Thread frame. Close returns focus to the timeline.
WhatsApp uses paired bubbles and its removable reply quote. Messages uses
paired bubbles, Tapbacks and inline native replies.

With navigation collapsed, open **People** to access **Manage sources**. Switching account modes keeps the current navigation width.

Microsoft Teams is a chat source of the shared Chat owners (unify-teams-shared-surfaces). In People, select **Manage sources → MS Teams** to include Teams in the selected sources. Teams conversations then show in Favorites, Recent and Show all with the conversations of the other selected sources, in one order and with one pager. Teams has no separate visibility setting and no separate panel. This choice does not start an import. The conversation page, the thread pane and the composer frame are the same as for Slack. Reactions stay on the Teams message toolbar. The Teams composer is still its own component inside the shared composer frame. Open a channel and select the reply count to read its thread. On a narrow window the thread replaces the channel. Close the thread to return to the post. **Refresh** reads saved history. Select the star in the header to add a local Favorite. Select a message star to save that message in Starred. Open **Conversation details** to see observed participants or set a local attention rule. Reset removes the rule for this conversation only. In Microsoft settings, select a history window and saved conversations for the work account. These selections do not start an import. See [Teams](sources/teams.md) for connection limits and the checks that control each message action.

Write a draft in a saved chat or channel. Select **Draft a reply** on a post without replies, or open its existing thread. Wait for **Saved in Brief**. The channel post and each thread have separate drafts. Open **Inbox → Drafts** and select a draft to return to its destination. **Discard draft** clears only that draft. Use **Follow thread** or **Unfollow thread** to change the local Inbox list. Threads open beside the conversation in People and inside the reader in Inbox. The message controls require a main process grant for the destination and revision. Live import and sending remain unavailable.

Acquired Slack stars/mutes and WhatsApp mutes also supply conversation-scoped
inheritance in Attention rules. A local attention override stays separate from
Chat favorites and provider preferences; Reset restores acquired inheritance.
Exact WhatsApp message stars remain message-scoped. Contact Groups imported from
Apple/Google are separate person membership, and channels/group chats never
become those Groups. Native WhatsApp Favorites and iMessage preferences remain
deferred. Capability evidence.

## Messaging sidebar

The sidebar shows Priorities, Inbox, Knowledge and People. Assistant beside Search opens a right pane. Inbox Slack threads replace the channel history with the original and its replies. Back returns to the channel. The channel and each thread keep separate drafts. A thread send goes only to the canonical parent. New message opens the shared compose panel. Use Send via
to choose an eligible email or chat account. The selected account supplies its
recipient rules and available send actions.

Choose **Send** on **New message** to send an eligible chat message. Email
starts sending immediately. Check the recipients and files before you select
**Send**. For email, Brief opens the sent thread after it imports the Sent
record. For chat, see
[New message](#new-message) and
[Delivery state in the conversation](#delivery-state-in-the-conversation).

## New message

New message has one clean chat composer for WhatsApp, Messages, Slack and
Teams (messaging-polish D8, composer-controls). The composer shows only these
items:

- **Send via** and **To**.
- The message.
- One chip for each attachment, with the file name, a short size such as
  "1.2 MB" and **Remove**. If WhatsApp sends a file as a document and not as
  native media, its chip says **Sends as document** before Send.
- The composer actions and the save state, for example **Saved locally**.
- **Discard** and **Send**.

The composer shows no "Local draft" heading, no coverage or import notice, no
send preview, no send-status panel and no byte counts. The conversation and
Settings keep the coverage notice. For Messages, the service in use (iMessage
or SMS) shows beside Send. If Send is blocked, one line beside Send gives the
reason, for example "Refresh this conversation before sending". Conversation
composers for these sources also show no send preview, no send-status panel
and no byte counts. For WhatsApp files, the renderer still runs the main
preview action when the attachments change, so main keeps its `previewId`
binding. The result shows only as the chip text.

**Drafts** opens the list of local chat drafts beside the composer (D7,
chat-local-drafts). The button shows the count, for example **Drafts · 3**,
and shows no count when there are no drafts. The list puts the newest draft
first. Each row shows the source, the destination name, the time and the
start of the text. The draft that is open in the composer is marked. Choose a
row to resume that draft:

- A New message draft opens in the same composer at `/chat/draft/:draftId`
  with its account, destination, text and attachments. The navigation
  replaces the history entry, so Back still returns to the view before New
  message.
- A reply draft opens in its own conversation composer, with its quote. A
  reply draft belongs to an existing conversation or quotes a message.

Brief saves the open draft before it loads the chosen draft. Opening a draft
does not send, change or reorder it. Inbox › Drafts & Sent lists the same
drafts. When there are no drafts, the list says "No drafts".

After Send, New message opens the conversation as soon as one part of the
send has left Brief and Brief knows the native conversation identity (D5,
chat-navigation). It does not wait for the import of the sent message. The
identity comes from the WhatsApp batch target, the Messages draft's existing
conversation or the Slack receipt. Teams keeps its own handoff. For a new
Messages recipient, Brief does not know the identity until Messages shows the
chat. Until then, New message shows **Sending…** and the state of each part,
with its recovery actions. If every part fails before it leaves Brief, the
draft stays in New message with the failure and **Retry**, and no
conversation opens. If the user leaves New message first, Brief records the
outcome and keeps the user's current location. Back from the conversation
returns to the view before New message.

When a part leaves Brief, main asks for an import of that one conversation at
the highest priority (D6, source-sync). WhatsApp and Slack read only the
recent messages of that conversation. Messages, Teams and mail run their
ordinary incremental check. The import shares the account's run ownership,
so it waits for a running import or the running import covers it. Brief
does not import a conversation that the account's import selection excludes.
Many quick sends to one conversation make one pending import.

## Delivery state in the conversation

The conversation shows each send from Brief at its place in the history until
the imported message replaces it (D4, chat-conversations). A conversation
with no imported messages yet takes its title from the send's destination
label. Under each part, one line shows its state:

- **Sending…**
- **Sent**
- **Not sent**, with **Retry**
- **Not confirmed by WhatsApp**, **Not confirmed by Messages** or **Not
  confirmed by Slack**, with **Check** and **Send again…**

A Slack part that waits for the workspace shows **Not sent yet** with
**Cancel before send**. An acknowledged Slack post that is not in the imported
history yet shows **Sync sent message**. A Messages part that macOS refused to
automate shows **Open System Settings** and no **Retry**. A Slack thread
reply shows its state under the reply in the thread pane, read by the thread's
parent id.

The line names the service when the source has more than one, for example
iMessage or SMS. **Send again…** always asks the user to accept the duplicate
risk before it sends. Under the last shown part of an interrupted multipart
send, **Send remaining** and **Cancel remaining** show. When the imported
message arrives, the state clears, except for a part that failed or is not
confirmed. Brief never claims that the recipient received or read a message.

A **Not sent** or **Not confirmed** part also offers **Dismiss**, except while
its batch still has work that did not leave Brief. Dismiss hides the part on
every later visit. It does not delete the send record, send, cancel or change
a part, or release a draft. Main stores each dismissal in
`chat_send_dismissals` (migration 131, D9).

A part that blocks its live draft never hides and offers no **Dismiss**
(final review I1). `useConversationSends` reads the draft of each Not sent
or Not confirmed part. The part blocks the draft when the draft exists and
the part is on the current draft revision, or when the part is an uncertain
Slack attempt: main refuses every new send from that draft with
`slack-send-unresolved`. Such a part ignores its `user` and `upgrade` rows.
When the draft is gone or unblocked, hiding applies again.

Only sends made after this update show. At upgrade, migration 131 hides each
part of a settled WhatsApp batch, Messages batch or Slack attempt. A batch
that still has unsent work stays visible with **Send remaining** and **Cancel
remaining**, so its draft stays in reach. Teams keeps its own pending-send
view and needs no dismissal rows. See [migrations](migrations.md).

## Messaging rail and conversation lists

The messaging rail shows Favorites and Recent in the People list, which the
expander on the People row shows and hides (add-collapsible-left-navigation).
In the collapsed rail the same rail opens from the People icon as a menu, under
All people. The rail is unmounted while the list is closed; Chat state stays in
`ChatStateProvider`. Manage sources sits beside
Favorites, including when the list is empty. Old Chat views redirect to the
corresponding Inbox views and keep their query parameters.

A launch opens the page the previous run last showed (REV-23,
complete-uat-ws10-navigation-recovery), or Priorities on a first launch or when
that page is gone. Saved source and account scope loads independently.

The Chat selector scopes the rail and recipient choice. Inbox and its counts
use the separate Inbox source choice. Unread messages outside Inbox membership (for
example an ordinary Slack channel) are listed by no Unread view: they keep their
unread counts on their conversation in the rail and are read there. The rail's
read status covers the last 30 local dates. Your choice in Brief takes priority. Only Messages can use
the account's original unread start. A WhatsApp count alone cannot add a badge. See [Inbox](inbox.md#unread-state). Chat's
catch-up pages (`ChatUnreadPage`, `ChatThreadsPage`, Drafts & Sent) and their
reads (`listChatUnread`, `listChatSent`) are deleted, not gated.
Favorites and Recent aggregate the selected sources and accounts.
The saved scope is the selected sources plus the accounts the user hid on the Chat
sources page (`chat_navigation_state.hidden_accounts_json`, fix-chat-hidden-accounts);
every other account of a selected source shows, so an account connected later needs
no new choice. `chatLocalState.ts` owns the rule: a hidden id stays only for a
selected source, and a source whose accounts are all hidden is deselected, so the
source selector and the account checkboxes always agree. `getChatNavigation` answers
the read scope too: `accountIds` is derived, empty while nothing is hidden.
Recent shows the 15 newest held channels, direct messages and group messages.
Open a conversation from Recent to see its latest sent and received messages
together. Use **Load older** to read earlier imported messages.
Favorites can also appear in Recent. Favorites list
every conversation favorite in the selected sources/accounts, whatever its newest
message's age and including one with no imported history (REV-19), plus every
Contact and Search shortcut, alphabetically by label, in cursor pages of at most
50. Show more loads the next page without changing any star; Show less returns to
the first page; a source/account change starts on the first page. No clock
refreshes favorites. The rail has no Manage favorites entry. Individual DMs use a
person icon, group DMs a people icon, public channels a hash and private channels
a lock, including favorite shortcuts. Show all
opens the complete local catalog ordered by displayed name,
with bounded 50-row pages; Show recent restores its cached 15. The session cache
belongs to ChatStateProvider, survives route changes and compact rail mounts, and
keeps four inactive scopes. Only relevant committed message/catalog/Contact,
local-state and lifecycle changes invalidate it; navigation saves and file
progress do not. Removing accounts are evicted and late replies fenced.
Slack native stars combine with local favorites without copying or changing
provider preferences. Conversation and Search shortcuts need a local favorite to offer its removal.
Contact shortcuts follow the same favorite state as the Contact page and People. An imported Google Contacts star adds
the shortcut by default. Use the Contact's **Remove favorite** action to remove it in Brief while keeping the source star.
WhatsApp native
Favorites and iMessage favorites/mute remain deferred. Acquired Slack and
WhatsApp mutes show a crossed bell and preserve actual unread counts; finite
mute expiry and app resume use a local clock. Metadata is acquired by existing
backfill checks beside records, never in source payloads or by Chat toggles.
All Chat views share canonical labels: iMessage phone/email counterparts use
current verified Contacts, including outgoing-only evidence; meaningful group
names survive. Alphabetical cursors bind scope/kinds/order and the canonical
catalog fingerprint, and changed generations replace loaded pages coherently.
Recency uses either message direction and exact Slack subsecond order, excludes
Slack system events and removing accounts, and includes retained accounts.
Slack Chat labels use acquired account-owned catalog counterparts/members even
without messages, then legitimate message membership when catalog facts are
unknown. The existing Contact identity owner verifies current card names before
exact-account local profiles (including their held title/handle) and recorded
parties. Generated mpdm-/mdmm- group names exclude self; meaningful custom names
stay intact, and missing evidence retains honest IDs. Migration 064 stores
nullable member identities/provenance beside messages. Existing acquisition
imports matching already-local profiles through bounded, resumable passes even
without new messages, and publishes targeted catalog/profile/name changes.
Label reads never fetch a provider directory or revise message/Search/MCP/frozen
Ask evidence; additionally acquired profile cards follow the existing Contacts
and Ask card contract and do not establish message history.

Provider conversations use `src/shared/web/chat.ts`, noun-scoped `src/db/chat*.ts`
read/local-state modules, which dispatch per-source facts through
`src/db/chat/adapters/` (`CHAT_ADAPTERS`, one `ChatSourceAdapter` per chat
source; refactoring-roadmap-2026-10 S4 12.2), and the validated
`main/ipc/chat.ts` boundary.
`chat_navigation_state`, drafts/recipients/private file jobs and independent
cleanup, favorites, follow overrides and read snapshots are local preparation
state, never Content, Search, MCP results or Ask evidence. Main owns chooser
authorization and bounded mutations; readonly ReaderPort owns heavy reads
and canonical draft-recipient preparation, with native witness/revision
revalidation in the final main transaction;
`chatDraftFileWorker` and `chatReadWorker` run named operations in the existing
backfill process. Private draft files use account/draft ownership beneath
userData; renderer file operations carry IDs only. Keep/Delete includes this
account-local work. App-wide favorites keep their own lifecycle; Ask source
evidence follows its source records (Keep keeps it, Delete removes it and
citations show Deleted from Brief; this replaces D50).

Local chat drafts are listed in Inbox › Drafts & Sent beside held mail drafts
(docs/inbox.md); imported outgoing chat messages are its Sent. New message
lists the same drafts in its Drafts panel (see [New message](#new-message)).
A draft opens in `LocalDraftEditor` (`pages/chat/ChatComposePage.tsx`). At
`/chat/draft/:draftId` it opens inside the New message frame. In Inbox's
reader pane (`?draft=`) it opens embedded. The editor saves (Cmd/Ctrl-Enter
when embedded) and offers an explicit Discard confirmed through the owned
alert dialog (`ui/dialog`; focus starts on Keep draft). The embedded editor
offers Send for WhatsApp and Messages drafts, and for Slack drafts with a
known conversation. A conversation's Mark read job (`markChatConversationRead`,
started by choosing its Inbox row) has no resume: the worker's `resume`
action and the window's resume/cancel request are gone, so a job paused by a
worker crash stays paused, and choosing the row again starts a new job. The
window treats paused as an end like failed (the row's overlay clears with
Retry, and its pending Unread change is taken back), and the worker's boot
sweep deletes paused and failed jobs after 7 days, as it does finished ones.
Inbox's Mark all read runs on the same job (`action: 'start-inbox'`).

Messages conversation composers pass their already-held canonical label as
renderer-only metadata bound to source, account and native conversation.
`chatDestinationLabel` uses that label in To only for
the active target; a reviewed new-direct address remains exact. Neither the
label nor its refresh changes saved routing, service or recipients.

`ChatHistoryList` retains same-owner committed Messages reply counts while
replacement metadata is pending or fails, keeping expanded context mounted
through local read choices. Current authoritative zero/deletion still wins;
existing owner/version fences reject late counts and late failures. Context
remains read-neutral except for an explicit action on the exact record.

Mark unread progress and success use an accessible live announcement outside
normal message layout, so feedback cannot displace a narrow reply's body.
Action errors, Retry and native Reply instructions remain visible.

Every held chat message in conversation/thread histories, the Threads feed (Inbox › Threads),
Unread/imported Sent previews and Contact chat rows shares the top-right
Star, React (Slack and WhatsApp only), Reply, blue Mark unread and Show more
toolbar. Hover/focus reveals it; an open
menu keeps it visible and compact/coarse-pointer views expose it directly.
React opens the emoji picker; the reaction rules are in DESIGN.md ("Reactions
from Brief") and the add-emoji-reactions-and-picker
design, D6.
Star is the exact-message star (message-stars,
`components/stars/MessageStar.tsx`): Only in Brief for Slack, iMessage and
WhatsApp, it changes no favorite, read state, draft or reading anchor, and a
starred message keeps its star in sight off hover. The owned dropdown contains Open record and, for a message with held text, Copy message (the text as Brief holds it). A Slack reply in a Thread that shows its own reply field has no Reply, because that field already replies in the thread; a reply in an expanded discussion or in the Threads feed keeps Reply. Disclosure and file
controls remain separate. Reply resolves the exact live stored target only on
activation, preserves Slack canonical parents and existing local
text, and focuses the composer once; iMessage uses **Reply in Messages** with
app-level instructions and transfers no draft text/files. WhatsApp prepares an exact held-message
quote in its ordinary composer for fresh validation at explicit Send. Reply
itself never sends. Explicit unread sets only that record locally
unread, including outgoing/already-unread messages, and survives the current
history's automatic visibility marking and retries. No provider send/read
point or Ask evidence is introduced by the message toolbar. Recycled/removed rows
close menus and fence pending actions; keyboard dismissal restores trigger or
surviving view focus. Local draft cards, Ask exchanges and non-chat Contact
records retain their existing controls.

Threads lives in Inbox (`/inbox/threads`, `components/inbox/InboxThreadsView.tsx`)
under a `ChatScope` mapped from the Inbox source choice (its Slack and iMessage
sources and accounts; any other choice shows an empty state without a read).
Its sidebar count is `countChatThreads` with `unreadReplies`: threads with new
replies, meaning threads the feed shows as unread (a thread whose root is unread
counts too, agreeing with the feed's unread truth), computed inside `inboxFilterCounts` for Slack and iMessage
accounts only. Thread cards keep Chat's look in Inbox (`.chat-thread-card`).
Threads uses one relevant feed, one membership expression (`slackRelevantRoots`,
complete-uat-ws03-chat-threads-stars D3) shared by the feed, its counts, excerpt
eligibility and Inbox's Threads view. A Slack discussion is shown by the first of:
an explicit Brief Unfollow (`chat_follow_overrides.followed=0`) hides it, even
after new relevance; an explicit Brief Follow (`followed=1`) shows it while its
parent or a reply is held, live and non-system; otherwise automatic relevance:
a live non-system original or reply directly mentioning the user, a current
acquired @channel/@here/@everyone fact in a channel, the user's own reply, or
the user's own original with someone else's held live non-system reply (the
authored arm, over `slack_chat_outgoing_roots`, migration 082). An original
nobody else answered, subscriptions, DM or channel membership and reactions do
not qualify, and deleted records never qualify a discussion, followed or not.
Follow and Unfollow are Brief-local (`setChatFollow`, announced as `follow`):
Slack subscriptions are never written. iMessage retains local Followed native
discussions; WhatsApp quotes remain in conversation history.
Strict `chatThreadCount({scope})` and `chatThreads({scope,cursor?,limit?})` share
eligibility on the readonly ReaderPort. Counts contain no details or coverage;
iMessage counts saved targets without ancestry traversal. Threads returns at
most 20 newest roots per replacement page, with exact totals and scoped native
identity ties. Other Chat lists and message requests keep their 50-row bound.
`chatThreadExcerpts({scope,discussions})` reads at most 16 visible targets and
48 messages: the original and latest two live replies, with a held middle count.
`chatThreadReplies` binds scope/discussion and a revision/membership generation,
excludes the original/tail, and returns at most 50 chronological intermediate
messages. Expanded long middles use react-virtuoso with prepend anchors; live
refresh restores a still-held reading anchor through bounded requests. Feed
message presentation makes no automatic read choice, provider file request or
media grant; explicit existing actions and record/discussion links remain.
Migration 065 stores revision/input-bound broadcast masks and account keyset
progress in `slack_chat_mentions` / `slack_chat_mention_progress`, owned by
`slackChatMentions.ts`. The connector decodes native tokens before display-text
conversion. Acknowledged acquisition pages publish matching facts; existing
checks reconcile at most 50 held messages per transaction from the local helper
store, with epoch/generation fences. Known zero differs from unknown; terminal
unmatched legacy evidence stays visibly incomplete, including empty feeds.
Retained matching facts survive store removal; deletion cascades account work.
Tracked source runs publish committed fact sequences, including equal-total
membership changes and commits before failure. Slack subscription-only changes
no longer invalidate relevance. Main fences account generations. No Inbox membership, Search,
source payload/direct-mention, MCP or frozen Ask semantics change. See
`docs/validation/chat-thread-feed.md`.

Source conversation history explicitly joins Contact history as the continuous
loaded, react-virtuoso exception to 50-row page replacement. Each response and
refresh batch remains at most 50 on the server; the renderer opens a conversation
and loads each older window 25 at a time (`CHAT_WINDOW_SIZE`, beside
`CHAT_PAGE_SIZE` in `src/shared/web/chat.ts`, speed-inbox-and-unread). No Chat
page is kept warm any more (Inbox's warm pages: docs/inbox.md). Manual older/later windows preserve anchors
and Back, and stale/deleting records cannot reappear. Slack native threads,
iMessage bounded native GUID ancestry and WhatsApp same-chat quotes retain
separate semantics. Main Search and app-wide Ask stay unchanged by Chat
filters. Slack supports explicit text Send in existing DMs, group DMs, public/private channels and canonical threads, using its current session/helper. Formatting, selected local person mentions, preview and durable delivery recovery share the existing draft owner. WhatsApp supports explicit text, verified quotes/mentions and staged file Send to existing chats or an approved new number, plus approved group creation, through its owned linked device. Messages supports text/files in existing direct/group conversations and approved direct phone/email targets through pinned imsg public automation. The composer shows the iMessage or SMS service beside Send, and Brief sends the text before the files. Each part has durable accepted, observed or uncertain status, never a recipient-delivery claim. The state and the explicit actions that continue or repeat a send show under the sent message in the conversation (see [Delivery state in the conversation](#delivery-state-in-the-conversation)). Legacy reply drafts require explicit conversion before ordinary sending. New Messages groups open Messages. New Slack conversations, Slack attachments and other sources retain local-only preparation. Reply and navigation never send. See Slack sending acceptance, WhatsApp sending acceptance and Messages sending acceptance.
See `docs/designs/chat-option-c.md` and its acceptance record.
