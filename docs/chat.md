# Provider Chat and Brief navigation — detail AGENTS.md points to

See also: [Option C design](designs/chat-option-c.md).

## Timeline and Thread

Slack uses a flat transcript with a 36 px rounded-square avatar, sender and
time on one line, and reactions below the message. The reply summary opens
one Thread pane and shows the held reply count. Contact, Chat and Inbox use
the same source row and Thread frame. Close returns focus to the timeline.
WhatsApp uses paired bubbles and its removable reply quote. Messages uses
paired bubbles, Tapbacks and inline native replies.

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
Messages and WhatsApp unread counts follow each account's fixed unread start
(docs/inbox.md "Unread state"): a message stays unread until it is read, and an
account Delete keeps the start, so a reconnect never reseeds. Chat's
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
(docs/inbox.md); imported outgoing chat messages are its Sent. A draft opens in
`LocalDraftEditor` (`pages/chat/ChatComposePage.tsx`), standalone at
`/chat/draft/:draftId` or embedded in Inbox's reader pane (`?draft=`), which
saves (Cmd/Ctrl-Enter when embedded), offers an explicit Discard confirmed
through the owned alert dialog (`ui/dialog`; focus starts on Keep draft) and
has no Send. A conversation's Mark read job (`markChatConversationRead`,
started by choosing its Inbox row) has no resume: the worker's `resume`
action and the window's resume/cancel request are gone, so a job paused by a
worker crash stays paused, and choosing the row again starts a new job. The
window treats paused as an end like failed (the row's overlay clears with
Retry, and its pending Unread change is taken back), and the worker's boot
sweep deletes paused and failed jobs after 7 days, as it does finished ones.
Inbox's Mark all read runs on the same job (`action: 'start-inbox'`).

Messages conversation composers pass their already-held canonical label as
renderer-only metadata bound to source, account and native conversation.
`chatDestinationLabel` uses that label in To and the local preview only for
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
filters. Slack supports explicit text Send in existing DMs, group DMs, public/private channels and canonical threads, using its current session/helper. Formatting, selected local person mentions, preview and durable delivery recovery share the existing draft owner. WhatsApp supports explicit text, verified quotes/mentions and staged file Send to existing chats or an approved new number, plus approved group creation, through its owned linked device. Messages supports text/files in existing direct/group conversations and approved direct phone/email targets through pinned imsg public automation. The preview shows the exact iMessage or SMS/MMS service and text-then-file parts. Each part has durable accepted, observed or uncertain status, never a recipient-delivery claim; explicit actions are required to continue or repeat. Legacy reply drafts require explicit conversion before ordinary sending. New Messages groups open Messages. New Slack conversations, Slack attachments and other sources retain local-only preparation. Reply and navigation never send. See Slack sending acceptance, WhatsApp sending acceptance and Messages sending acceptance.
See `docs/designs/chat-option-c.md` and its acceptance record.
