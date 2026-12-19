# Chat and Brief — Option C

Provider Chat reads imported Slack, WhatsApp and iMessage conversations. Brief
is the lower-navigation label for app-wide saved Ask sessions. The retired
precomputed Brief worker, cards, Topics and Groups remain retired.

The shared upper navigation is Priorities, Inbox, People and Content. Brief/Chat
starts 40px below that region; the first Brief date heading follows New brief
with the same 24px margin used above later date headings.
Chat also has 24px between New chat and Unread.
Settings and Debug stay below the one scrolling lower rail. Compact navigation
uses the existing Sheet and focus restoration. Main Search keeps its existing
field, source tabs, dropdown, Search-to-Ask handoff and connected Drive rules.
Chat selection never filters Ask's tool context or the main Search engine.

## References and visual contract

The approved reference is Option C in Brief 3, followed by the polished
full-page mock archive pinned in
`openspec/changes/archive/2026-10-05-add-chat-brief-navigation/references/manifest.json`.
Archive hashes are recorded there, independently of screenshots or example
counts. Production imports only the approved local Slack/Teams logo assets;
no mock script, corpus, search treatment or external asset enters the app.
WhatsApp uses the app's existing clean logo in the approved geometry because
the mock's image contains a watermark (approved asset-only deviation).

All surfaces consume Manuscript color and type roles. The actual Slack channel
mark is grayscale at 50% opacity until hover or keyboard focus. File and reply
controls use Surface (white in light mode, the existing dark Surface token).
Conversation controls retain the mock's speech-region corners; structural
navigation, menus and headings follow the app library. Source selector menus
are 200px wide. MS Teams is an operable source of the selector
(unify-teams-shared-surfaces).

## Launch and sidebar refinement

Brief precedes Chat with a 40px gap above the switch. New brief and the first
saved-history date heading are separated by 24px, matching the spacing above later date groups. A launch opens the page and selects the mode
the previous run last showed (REV-23, complete-uat-ws10-navigation-recovery), or Priorities with Brief on a first launch
or when that page is gone; saved source/account scope loads independently. Explicit Chat/Ask routes win; shared
routes and compact resizing retain the current session's choice, which is saved for the next launch.
The inset All contexts row is non-shrinking with balanced interior padding.
Favorites, Channels and Direct Messages aggregate the selected sources/accounts.
Each recent section independently shows the 15 newest held conversations;
favorites are additional shortcuts and may also appear in recents. Favorites list
every conversation favorite in the selected sources/accounts, whatever its newest
message's age and including one with no imported history (REV-19), plus every
Contact and Search shortcut, alphabetically by label, in cursor pages of at most
50. Show more loads the next page without changing any star; Show less returns to
the first page; a source/account change starts on the first page. No clock
refreshes favorites. The rail has no Manage favorites entry. Individual DMs use a
person icon, group DMs a people icon, public channels a hash and private channels
a lock, including favorite shortcuts. Show all
switches that section to the complete local catalog ordered by displayed name,
with bounded 50-row pages; Show recent restores its cached 15. The session cache
belongs to ChatStateProvider, survives Brief/Chat and compact rail mounts, and
keeps four inactive scopes. Only relevant committed message/catalog/Contact,
local-state and lifecycle changes invalidate it; navigation saves and file
progress do not. Removing accounts are evicted and late replies fenced.
Slack native stars combine with local favorites without copying or changing
provider preferences. Only localId allows Remove local favorite. WhatsApp native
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

The original pinned mocks remain historical references. The revised order,
40px switch gap, matching 24px creation/date gaps, inset context row and recent-DM cap
are user-requested
deviations recorded in `openspec/changes/archive/2026-10-05-refine-left-navigation/acceptance.md`.

## Native read model

`src/shared/web/chat.ts` is the provider contract, distinct from legacy Ask
`ChatView`/`ChatSummary`. Source/account/native conversation identity is exact.
`src/db/chatConversations.ts` reads catalogs and windows on the readonly reader
connection. `chatSlack.ts`, `chatWhatsapp.ts`, `chatImessage.ts` own native
capabilities; `chatMessageDetails.ts` batches Contacts, reactions and file facts
without calling the main one-record inspector per row. IPC is declared in
`shared/web/ipc/contract.ts` and validated by `main/ipc/chat.ts` through the
existing trusted-top-frame registry.

Each history response contains at most 50 messages and bounded body/metadata
bytes. Slack orders exact native timestamps; local message sources order time
and stored record ID. Long records offer the existing full-record reader.
Latest history is oldest-first, with manual Load older and react-virtuoso.
This explicitly permits continuous loaded history in addition to the existing
Contact-history exception; Content, Inbox and People remain paged lists.
Surrounding deep-link windows have separate earlier/later cursors. Prepending
preserves the virtual index anchor. A transient three-window cache restores
loaded history and focus on Back; it never uses browser storage and revalidates
held records in batches of at most 50 before displaying restored bodies.
Selected-record responses are reordered by native chronology on refresh; hard
removals clear stale bodies.
New arrivals append only across a contiguous newest boundary, otherwise a
manual Refresh notice is shown. Arrivals never force a scroll to the bottom.

Slack main histories show roots and thread broadcasts; ordinary replies live
in their native discussion. A broadcast has one stored record, shown once per
applicable view. Thread panes use the exact parent timestamp and explain
missing parents/replies. Compact discussion mode unmounts the main reader
and releases its media grants. iMessage resolves stored origin/reply GUID ancestry
within one chat, with a 100-link cycle/depth guard and explicit missing context.
WhatsApp navigates held same-chat quotes and redacts tombstone text/files;
quotes create no subscription or thread fiction. Self, verified Contacts,
service, edit and reaction evidence keep each source's actual semantics.

Message media uses the shipped main-owned grants, ContentMedia, YARL/Plyr and
sandboxed PDF reader. Only displayed/opened messages invoke source media
acquisition; catch-up previews do not mount those hooks. Real source files
reuse download/retry/cancel/reveal and the shared stored-ID resolver. Save a
copy opens a trusted native destination chooser and asynchronously verifies
bytes before publication; it exposes no source or destination path to the
renderer and does not relax PDF window download restrictions.

## Catch-up and local choices

Unread uses the shared UNREAD_SQL/candidate walks, independent of Inbox
membership. Groups show truthful counts and up to three multiline bodies.
Only displayed records auto-mark locally; explicit preview/group and Mark all
controls act through the shared read-state owner. Native read receipts and
provider metadata are never changed.

Mark all and per-conversation marking are named cooperative worker operations.
They materialize invocation IDs, source revision and local-choice revision,
then mutate at most 50 per transaction. Preparing remains visible until the
worker accepts its snapshot, followed by durable job progress. New arrivals and later explicit unread
choices are excluded. Cancel, partial progress, failed/paused recovery and
relaunch use durable job state rather than optimistic success.

Threads shows relevant Slack discussions and locally followed iMessage discussions. Slack mentions in any held reply, actual outgoing replies and the user's own originals someone else answered qualify; a Brief Unfollow hides a discussion even after new relevance, and a Brief Follow shows a held one; subscriptions alone do not. Provider subscription metadata and Inbox membership stay unchanged. Conversation favorites use
source/account identity; Contact favorites resolve actual merge/split redirects.
Contact and existing Search-query favorites remain app-wide when Chat sources
are filtered. Search favorites open the existing query URL without asking a
model. Account-specific archived, refused, retained, import, permission,
reconnect and cleanup notices use existing source/status/Settings owners.

## Local drafts and private files

Migration `062_chat_local_state.sql` adds navigation, favorites, follow
choices, revision-checked drafts/recipients, file jobs, independent cleanup,
read snapshots and indexed history/reply lookups. It activates no account and
rewrites no source or Ask record. Every local read choice increments its
revision; its matching rules remain unchanged.

New chat suggests only locally imported identities from one account after
150ms and one committed character, at most 20 results, with single-flight
stale/IME guards. Click or Arrow/Enter adds chips; Escape and Backspace work.
Contacts without a usable native identity are excluded. Suggestions prefer a
stored provider/party name over a bare native identifier. Exact participant sets
match only one actual conversation; ambiguous or new sets stay pending local
UUID drafts. Changing accounts requires explicit recipient replacement.
The explicit Start local draft step resolves the recipient set before opening
the existing or pending local composer. No remote directory lookup or room
creation exists.

Canonical recipient preparation runs on ReaderPort. Main revalidates an exact
profile/catalog/member/record witness and source revision inside the bounded
save transaction, avoiding an account-wide recipient read on the window thread.

Composer saves serialize with revision checks, Saving/Saved/error feedback and
route-change flush using the hash data router. Failed text stays visible for
Retry. Concurrent text requires an explicit saved-versus-current choice.
Local text is limited to 1 MiB and files to 20; these are preparation limits,
not provider delivery claims. Explicit provider Send saves the exact current revision before durable authorization. Messages uses text then separate file parts through pinned imsg public automation, with a canonical live store and reviewed iMessage or SMS/MMS service; uncertainty never retries automatically. Native replies/new groups open Messages and transfer no local draft. Other unsupported source actions remain local preparation. Sent contains verified provider outgoing records; acknowledged attempts awaiting provider data show synchronization pending. Drafts have exact Resume and explicit revision-checked Discard; discarded send origins retain recovery controls. See Slack sending acceptance and Messages sending acceptance.

The native file chooser passes original paths only inside main/worker IPC.
Renderer add/remove/reveal takes opaque stored IDs. The named
`chat-draft-files` worker operation streams 64 KiB chunks, checks source
identity and digest, writes owner-only exclusive temp files and verifies
publication. Private copies live under
`<userData>/chat-draft-files/<account>/<draft UUID>/<safe filename>`: the account
namespace shares existing file-safety and retention ownership. The implementation
operation name is `chat-draft-files` (copy/recover/cleanup/verify/delete-account),
corresponding to the plan's staging operation. Durable reservations survive
case/normalization collisions. Cleanup journals outlive deleted draft/account
rows and unlink only proven owned inodes; foreign replacements remain intact.
Actual SIGKILL tests use owned temp databases at creation/link/commit barriers.
Ready files survive missing originals and restart; unfinished writes cannot
publish after discard or account deletion.

Disconnect Keep retains local work. Delete hides and quiesces the account,
waits for worker copies, removes drafts/files/follows/conversation favorites
and resumes independent byte cleanup after interruption. Saved Ask sessions
and their frozen evidence (D50), other accounts, Contact/Search favorites and
user-exported copies retain their separate lifecycles. Superseded (retain-deleted-source-records, 2026-10-18): Ask evidence is owned by source versions; Keep keeps it, Delete from Brief and account Delete remove it and its citations show Deleted from Brief, while questions and answers stay. See [Ask](../ask.md) and source record lifecycle.

## Ask tool audit and acceptance

MCP surface: unchanged. New local drafts/files/favorites/follows/navigation and
read jobs do not enter source_records, retrieval repositories, MCP schemas or
Ask evidence. The shared unread predicate and tool matching remain unchanged;
choice revisions resolve local worker races only. Review covered tool/argument
descriptions, TOOL_GUIDE, fixed askPrompt rules and `brief-mcp-tools`.

Execution evidence and any open acceptance cases are recorded in
`openspec/changes/archive/2026-10-05-add-chat-brief-navigation/validation.md`. A checked OpenSpec
task means its behavior and specified validation are complete; a skipped real
source/model or missing visual check is not a pass. The normal profile is
never migrated, reset, crash-tested or launched for these checks.


Migration `063_chat_native_preferences.sql` adds nullable WhatsApp mute
state/expiry/acquisition time and Slack authoritative-preference provenance.
`chatLabels.ts` owns lightweight displayed labels; alphabetical snapshots
hydrate at most 50 rows in the readonly reader. `chatCatalogChanges.ts` detects
committed catalog changes independently of message revisions; typed
`onChatCatalogChanged` events coalesce in main. Contact projection reports
publication and clustering changes through the same naming notification owner
as user merge/split. `chatNavigationCache.ts` owns normalized scope/mode pages,
one-flight coalescing, errors/retry, lifecycle fencing and four inactive LRU
scopes. `chatMuteClock.ts` owns finite expiry/resume. See
updated validation for capabilities,
latency, request counts and gate evidence.


Slack catalog naming follow-up adds `064_slack_catalog_members.sql` without
editing migration 063. Metadata and already-local profile acquisition run in the
existing source driver, under its account/epoch/abort and stream budget fences.
Membership participates in the catalog signature and alphabetical fingerprint;
profile revisions and verified Contact changes retain their existing event
owners. Zero-message destinations therefore use the same canonical label in
all catalog pages, Favorites, catch-up and history. No local evidence means an
honest ID fallback, including partial groups. Ask guidance explicitly separates
profile cards from message history. See full-catalog follow-up evidence;
the original navigation validation remains a separate record.


## Relevant Threads feed

Each discussion groups its original, replies and footer inside one outlined
Surface: white on light Paper, raised charcoal on dark Paper. The destination
and source sit above it. Sender names and timestamps share a wrapping baseline,
with round speaker avatars and a 68ch body measure. Mark unread uses
PressBlue in the shared icon toolbar; Open record lives in its Show more menu.
Only the original/latest boundary, reply disclosure and footer use separators;
individual message bodies do not inherit the record reader's top rule.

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
no longer invalidate relevance. Main fences account generations, and the rail
retains its scoped session count cache and retry behavior. No Inbox, Search,
source payload/direct-mention, MCP or frozen Ask semantics change. See
feed acceptance evidence.

## Shared per-message actions

All held chat messages use `ChatMessageActions`, including channel/DM histories,
native thread panes, each original/latest/expanded feed message, Unread and
imported Sent previews, and individual Slack/iMessage/WhatsApp Contact rows.
The top-right Surface/Outline toolbar holds the exact-message Star (message-stars), React (Slack and WhatsApp only,
add-emoji-reactions-and-picker), Reply, PressBlue Mark unread and Show more. The owned Icon, tooltip and Radix dropdown supply names, focus and
keyboard behavior. Open record is initially the only menu action. Reserved
metadata space prevents overlap, and absolute positioning keeps hover from
moving rows. Compact or coarse-pointer layouts show the controls directly.
An open menu keeps its toolbar visible; Escape restores focus to the trigger,
or the surviving view when virtualization removes that message.

Reply is an explicit local navigation/preparation action. Existing target and
one-record reads validate source/account, live membership and canonical parent
before navigating to Slack's existing discussion/composer. iMessage validates
the live held record then opens Messages with app-level instructions; native
exact-message selection is not claimed. WhatsApp
opens its existing ordinary composer at the message, without a quoted-reply
payload. A one-use focus request preserves saved text and Back focus. No sending
or provider mutation is added. Open record uses the existing Content route and
history position callbacks. Long-body and reply-count disclosures stay separate.

Slack uses compact sender runs; iMessage and WhatsApp use bounded incoming/outgoing
bubbles. Adjacent runs require the same stable sender, account, conversation,
native parent, direction and local day within five minutes. Unknown identities,
system/deleted messages, selected markers and unloaded gaps break runs; record
keys, timestamps, reactions and action targets remain independent. Ordinary
Slack/iMessage reply counts expand a bounded native discussion inline. These
context windows suppress automatic read choices and media/file acquisition;
manual loading and the full-discussion link remain. WhatsApp quotes and the
Threads feed's separate excerpt/middle owner keep their native semantics.

Mark unread always sets only the chosen record locally unread. Pending and
retryable failure feedback belong to that message. History remembers explicit
choices separately from automatic visible-read bookkeeping, including a queued
or failed read request, so a refresh/retry cannot immediately undo the choice.
Existing main/reader lifecycle checks continue to guard mutations and target
reads. Merely revealing actions or opening a menu resolves no targets and starts
no read/file/media/provider work. Local drafts, Ask exchanges and non-chat
Contact rows do not receive the toolbar.
