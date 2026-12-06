# Chat Catch Up Specification

## Purpose

Help users catch up across imported conversations using grouped unread messages and real reply discussions, with only local read choices and following changes.

## Requirements

### Requirement: Threads reflects source-supported discussions and local following
Threads SHALL present one aggregated relevant discussion list, opened from Inbox at `/inbox/threads`, for the iMessage and Slack accounts within the current Inbox source choice (inbox-filters), without Followed / All imported tabs.

**Slack membership.** A Slack discussion SHALL be shown according to the first of these that applies:
1. **Explicitly unfollowed in Brief.** It SHALL be hidden, even when it has or later gains automatic relevance, until the user follows it again.
2. **Explicitly followed in Brief.** It SHALL be shown, provided it is a held live discussion (its original or at least one reply is held, live and non-system), even with no automatic relevance.
3. **Automatically relevant.** It SHALL be shown when any of these holds:
   - a held live non-system original or reply directly mentions the exact account's signed-in user;
   - a held message in a public or private channel carries an acquired @channel, @here or @everyone broadcast;
   - the user authored a held live non-system reply;
   - the user authored the held live non-system original and someone else authored at least one held live non-system reply.

What does not qualify:
- An original the user authored with no reply from someone else.
- A subscription, DM membership, channel membership, reaction or a mention of somebody else.

**Follow state.**
- Follow and Unfollow SHALL be Brief-local, SHALL persist across relaunch and SHALL NOT change Slack subscriptions, Slack Inbox membership, Search or the conversation's own history. A followed or unfollowed discussion stays readable in its conversation and in Search.
- Follow SHALL NOT acquire missing history or create a provider discussion.

**Other sources.**
- iMessage SHALL retain explicitly followed discussions using its existing bounded native ancestry and local follow semantics, without invented mention evidence. Unfollow SHALL remove them.
- WhatsApp quotes SHALL remain in conversations with a truthful explanation in WhatsApp-only scope.
- A mail-only scope SHALL explain that mail threads stay together in their Inbox conversation, without reading the feed.

**Cards.**
- Each card SHALL name why it is shown: "Followed in Brief", "Mentions you", "@channel", "@here" or "@everyone", "You replied", or "You started this discussion".
- Eligible counts and cards SHALL preserve native source/account/conversation/parent identity, held reply/unread truth, retained data and missing-parent/partial coverage explanations.
- Records that are deleted at source, deleted from Brief or in an account pending deletion SHALL NOT qualify a discussion, including a followed one.

#### Scenario: Mention in any held part of a discussion
- **WHEN** a live non-system Slack parent or intermediate reply mentions the signed-in user, or contains acquired @channel, @here or @everyone in its channel
- **THEN** the native thread qualifies even when the mention is collapsed, the thread is not subscribed, or its conversation is muted

#### Scenario: Authored original with and without replies
- **WHEN** the user started one Slack discussion that nobody answered and another that a colleague answered without mentioning the user
- **THEN** only the answered discussion is shown, with "You started this discussion", and the unanswered one is not shown

#### Scenario: Responded and unrelated subscribed threads
- **WHEN** the user has an outgoing reply in one thread and subscribes in Slack to another unmentioned thread with no outgoing reply
- **THEN** only the first thread qualifies, and the Slack subscription alone does not admit the second

#### Scenario: Follow an irrelevant discussion
- **WHEN** the user follows a held Slack discussion with no mention, broadcast, reply or authored original
- **THEN** it appears in Threads with "Followed in Brief", survives relaunch, and no Slack subscription changes

#### Scenario: Local unfollow
- **WHEN** the user unfollows a relevant Slack thread in Brief's conversation discussion view or its card
- **THEN** its local choice survives relaunch, the thread leaves Threads, the provider subscription remains unchanged and Inbox membership keeps its existing rules

#### Scenario: Unfollow outranks new relevance
- **WHEN** the user unfollows a relevant Slack discussion and a later check adds a reply mentioning the user
- **THEN** the discussion stays hidden from Threads and the badge, remains readable in its conversation and Search, and appears again only after the user follows it

#### Scenario: Account identity, deleted evidence and duplicates
- **WHEN** two accounts have equal native conversation/thread IDs, a qualifying message is deleted or edited to remove its only mention, or a thread reply is also broadcast into the channel
- **THEN** each account is evaluated against its own signed-in user and its own follow choices, stale/deleted evidence cannot qualify a thread, and the broadcast is counted once under its native thread

#### Scenario: Followed discussion whose records are gone
- **WHEN** a followed discussion's only held messages are deleted at source or deleted from Brief
- **THEN** it leaves Threads and the badge, and its follow choice is not shown as a fabricated empty card

#### Scenario: iMessage followed discussion
- **WHEN** iMessage history in the source choice has a locally followed native discussion and another unfollowed discussion
- **THEN** only the followed discussion joins the single feed, retaining existing nested, cycle, depth-bound and missing-history follow behavior

#### Scenario: WhatsApp-only scope
- **WHEN** WhatsApp is the Inbox source choice and Threads is open
- **THEN** the page explains that WhatsApp quotes are available in conversations and fabricates no reply-thread list

#### Scenario: Mail-only scope
- **WHEN** Email only is the Inbox source choice and Threads is open
- **THEN** the page explains that mail threads stay together in their Inbox conversation, offers Messaging only, and issues no feed read

### Requirement: Thread cards show the original message and latest responses
Each ready thread card SHALL show its canonical source/account-distinguishable conversation destination, original held message first, and up to two latest held non-system replies below it, in chronological order. It SHALL show actual sender identity, time, normalized multiline body, held edit/reaction evidence, discussion destination links and record access through each message's Show more menu. An abbreviated long body SHALL retain its explicit Open full record affordance. The original message SHALL NOT be replaced by the latest reply. When intermediate held replies exist, a keyboard-operable Show N more replies control SHALL identify their actual hidden held count and expand them between the original and latest responses; Show less SHALL restore the excerpt and stable focus. A missing original SHALL be explicitly unavailable without substituted or fabricated content. Provider reply counts SHALL NOT be presented as the number of held hidden replies. No send composer or provider write SHALL be introduced inside a feed card; Slack/WhatsApp Reply SHALL navigate to the existing discussion/local composer; iMessage SHALL use Reply in Messages under imessage-sending without introducing a feed composer.

#### Scenario: Long thread with collapsed middle
- **WHEN** a thread has an imported original and fourteen live replies
- **THEN** its collapsed card shows the original, Show 12 more replies, and the latest two replies in chronological order, and expansion inserts the intermediate replies without duplicating the original or latest pair

#### Scenario: Short thread and missing original
- **WHEN** a discussion has zero, one or two held replies, or its original lies outside the import window
- **THEN** it has no misleading expansion action, all held replies fit in the excerpt, and a missing original is explained while held replies remain readable

#### Scenario: Preview read and media safety
- **WHEN** a card excerpt is hydrated, displayed, scrolled offscreen or expanded
- **THEN** it does not automatically mark records read or change provider read points, does not acquire hidden/offscreen media, and exposes supported explicit local read and file actions through existing owners

### Requirement: Catch-up messages share an accessible action toolbar
Each held message in Threads, including original/latest/expanded intermediate messages, and each imported chat message in Inbox Sent SHALL offer one top-right toolbar containing icon controls named Star, React (Slack and WhatsApp only, under message-reactions), Reply (Reply in Messages for iMessage), Mark unread and Show more. Star SHALL be the exact-message star under message-stars. The toolbar SHALL use Brief's existing visual roles, including blue Mark unread text/icon colour and distinct message Surface/page treatment. It SHALL replace the repeated inline Open record and read-state action row without removing source metadata, reply counts, body-expansion affordances or supported attachment actions. Show more SHALL open an expanded menu whose first and initially only item is Open record, which opens that message's stored Content record. The same action contract SHALL be used by source conversation/discussion histories and chat-source messages in Contact conversations, with their cross-view requirements completed in the conversation deltas.

A Slack or iMessage thread card SHALL also offer Unfollow. A Slack discussion that is not shown SHALL offer Follow in its conversation's discussion view. Follow and Unfollow SHALL update the card, feed and badge after commit. A failed Follow or Unfollow SHALL keep the previous state and offer Retry.

Controls SHALL become visible on message hover or keyboard focus, remain visible while the menu is open, and be reachable without hover on touch/compact layouts. They SHALL have accessible names and tooltips, visible focus, keyboard-operable menu navigation, Escape dismissal and focus restoration. Toolbar presentation SHALL NOT obscure sender/time, body or media, cause horizontal overflow, or move the reading anchor solely on reveal. Recycled, removed or out-of-scope messages SHALL NOT transfer an open menu or action target to another record. The expanded action menu SHALL remain distinguishable from Show N more replies and long-body expansion.

#### Scenario: One toolbar on every catch-up message
- **WHEN** the user reads a thread's original, latest replies or expanded intermediate replies, or an imported chat message opened from Inbox Sent
- **THEN** that individual message offers Star, React when its source is Slack or WhatsApp, Reply, Mark unread and Show more at its top-right, and Open record appears as the first and only expanded-menu action rather than a repeated inline control

#### Scenario: Keyboard and touch access
- **WHEN** a message is reached by keyboard or displayed in a compact/coarse-pointer layout without hover
- **THEN** its controls remain discoverable and operable, the menu can be navigated and dismissed by keyboard, and dismissal returns focus to its trigger while that message remains mounted

#### Scenario: Theme, long text and menu lifetime
- **WHEN** a long message is shown in light/dark themes, the menu approaches the window edge, or the row is replaced while its menu is open
- **THEN** controls and menu stay within the usable window without covering message content, theme/focus contrast stays consistent with Brief, and the old menu cannot act on the replacement record

The compact source-specific transcript/bubble treatment SHALL be reused inside catch-up cards while retaining original/latest/hidden-middle order, counts, read/media neutrality and the existing discussion destination. Grouping SHALL not cross cards or collapsed intermediate gaps.

#### Scenario: Star and separated excerpt
- **WHEN** a thread card shows an original and latest replies separated by hidden intermediate responses and the user stars the latest reply
- **THEN** only that reply is starred, sender grouping does not bridge the hidden gap, and no read, favorite or follow state changes

#### Scenario: Unfollow from a card
- **WHEN** the user chooses Unfollow on a relevant Slack thread card
- **THEN** the card leaves the feed, the badge drops if it had unread replies, and the discussion offers Follow in its conversation

### Requirement: Message actions preserve native reply and explicit unread intent

Slack Reply SHALL open the selected message's actual source/account/conversation and existing local composer, retaining its canonical native discussion parent, including activation from a reply already inside that discussion. iMessage SHALL use Reply in Messages under imessage-sending, resolving the stored target without creating a Brief reply draft or claiming exact native message selection. WhatsApp SHALL open its actual conversation at the selected live held message and its existing ordinary composer, preparing a removable quote bound to the exact account/chat/message/sender under whatsapp-sending, without inventing a native thread or subscription. Existing local draft text and history/Back positions SHALL be preserved. Reply SHALL NOT send or mutate a source.

Mark unread SHALL set only the selected live held record locally unread, including outgoing messages, and SHALL remain idempotent when already unread; it SHALL NOT toggle to read. Existing visibility-based local read behaviour SHALL NOT immediately undo this explicit choice while the current message is displayed. Committed choices SHALL update existing unread consumers through their current local-state rules, without provider read points/receipts, relevance or subscription changes. Pending and failed actions SHALL be truthful, message-scoped and retryable; action activation SHALL NOT accidentally activate the surrounding preview/open handler.

Opening or hovering the toolbar/menu SHALL NOT start provider acquisition, target/history/detail fan-out, automatic read mutations or media grants. Explicit actions SHALL work from legitimately retained records independently of Search indexing and acquisition permission, subject to existing local authorization. Removed/deleting/unresolvable records SHALL not navigate or mutate a guessed target, and unavailable actions SHALL expose a truthful reason without claiming success.

#### Scenario: Reply from original or intermediate response

- **WHEN** Reply is activated on a Slack original or reply in a feed card or preview
- **THEN** the existing actual discussion/local composer opens with the same canonical parent and account, no nested or cross-account discussion is invented, and no message is sent

#### Scenario: WhatsApp Reply

- **WHEN** Reply is activated on a held WhatsApp message
- **THEN** its actual conversation and existing ordinary composer open with the exact removable quoted-reply target, without creating a Slack-style thread or performing a provider write

#### Scenario: Explicit unread choice survives visibility marking

- **WHEN** Mark unread is activated on a read message, including a displayed outgoing message, or repeated on an already unread message
- **THEN** only that record is locally unread, no read toggle/provider command occurs, and the current visibility effect does not immediately mark it read again

#### Scenario: Preview safety and unavailable target

- **WHEN** the toolbar is merely revealed/menu opened, or an explicit action resolves after the account/record has been removed
- **THEN** reveal/menu opening causes no read/file/media/provider work, and the removed target reports unavailable rather than reopening another account or claiming a successful mutation

#### Scenario: Retained, permission-denied and failed local mutation

- **WHEN** a live record is retained while acquisition permission is denied or Search is indexing, or its explicit local unread mutation fails
- **THEN** legitimate local actions remain independent of acquisition/indexing, the failed mutation offers message-scoped recovery, and provider state and other messages remain unchanged

#### Scenario: iMessage Reply opens Messages without sending

- **WHEN** Reply in Messages is activated on a held live iMessage record in this view
- **THEN** the stored account/record authorizes the native handoff, unsupported exact chat selection is explained, saved work and reading position remain intact, and no message is sent

### Requirement: Relevant thread preparation and expansion remain bounded
The feed SHALL return at most 20 thread destinations per cursor page with the exact relevant total; Next SHALL replace the current page and First SHALL return to the head. Threads SHALL retain newest held message time descending and deterministic full native identity ties. Counts SHALL NOT prepare message bodies, previews, unread/reply summaries, conversation labels or coverage. Expensive summaries and excerpt reads SHALL be limited to returned/visible thread destinations, never all candidates. Excerpt batches SHALL contain at most 50 message records and SHALL NOT include intermediate reply bodies. Expanding a card SHALL read at most 50 intermediate message records per request with native cursor pagination, keeping its original/latest excerpt visible and the reading anchor stable. Long expanded history SHALL use the existing bounded continuous-history behavior. Source/account, page, lifecycle and generation changes SHALL reject abandoned replies and discard incompatible expansion state.

#### Scenario: Large collection
- **WHEN** more than 100 relevant threads exist across selected accounts, beyond the first conversation catalog page
- **THEN** the feed returns at most 20 thread destinations, count work contains no details, excerpt requests are bounded, and unchanged-corpus pagination reaches every qualifying thread exactly once

#### Scenario: More than fifty hidden responses
- **WHEN** Show N more replies is activated in a thread with more than fifty intermediate held responses
- **THEN** the first expansion loads at most fifty, further bounded actions reach every intermediate response once, the original remains first and latest responses remain last

#### Scenario: Arrival or scope change during expansion
- **WHEN** new replies commit during an expansion or the user changes sources, page or account while a request is pending
- **THEN** compatible held updates refresh coherently with stable anchors, incompatible responses cannot enter another card/page, and removed or deleted records cannot reappear

#### Scenario: Permission, indexing and local read failure
- **WHEN** acquisition is permission-denied, paused, refused or disconnected with retained data, Search is indexing, or a local excerpt/expansion read fails
- **THEN** held eligible discussions remain independent of indexing, coverage stays truthful, and per-card retryable failure preserves permissible content without claiming complete coverage or successful emptiness

### Requirement: Broadcast relevance uses acquired native evidence
Brief SHALL distinguish acquired @channel, @here and @everyone evidence from direct mentions and from unknown older message evidence. Broadcast relevance SHALL come from the existing account-owned local Slack store's native mention facts/text semantics during source acquisition, including bounded resumable reconciliation of already-held messages; opening Chat or Threads, counting and expanding SHALL NOT trigger provider acquisition. Converted display text, plain-text spellings, escaped/code/link-label text and user-group mentions SHALL NOT establish broadcast eligibility. Facts SHALL be bound to the matching live message revision and source account; no-op, rollback, cancellation, unavailable stores or stale generations SHALL NOT publish false current evidence. Changes SHALL refresh affected feed/badge state even when their total is unchanged. Retained known facts SHALL remain usable offline; unavailable/unknown legacy facts SHALL remain visibly incomplete without a false negative completeness claim. Global direct-mention, Inbox, Search and Ask rules SHALL retain their existing meanings.

#### Scenario: Legacy held message with no new history
- **WHEN** an upgraded connected account already holds an older thread whose helper-store message contains a verified broadcast, with no new source messages
- **THEN** bounded reconciliation can qualify it without reopening Threads, rewriting message text or issuing a new provider request, and progress resumes safely after interruption

#### Scenario: Text resembles a mention
- **WHEN** displayed text says @channel, a link label or code example resembles a broadcast, a user group is mentioned, or the native evidence has not been acquired
- **THEN** no unsupported broadcast qualification is inferred and unknown evidence is distinguished from a verified absence

#### Scenario: Committed eligibility changes with equal totals
- **WHEN** acquisition removes one qualifying broadcast and adds another while the number of relevant threads stays the same
- **THEN** the actual eligible cards and cached badge are revalidated from committed evidence without retaining the old membership
