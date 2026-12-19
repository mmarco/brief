# Chat Navigation Specification

## Purpose

Give Brief one shared navigation shell for imported conversations and app-wide Ask sessions, following the approved Option C composition.

## Requirements

### Requirement: Source and account selection only scope Chat
The existing Manage sources control SHALL align with Favorites and open the existing Show sources menu. It SHALL keep its overlapping marks for the selected sources and its disclosure chevron. When no source is selected, the chevron SHALL remain operable. Slack, MS Teams, WhatsApp and iMessage SHALL be operable. MS Teams SHALL be selected, hidden and saved by the same rules as each other source, and SHALL have no separate visibility setting. Accounts SHALL be identified distinctly, including multiple Slack workspaces or multiple signed-in users in one workspace. Source and account selections SHALL scope the Chat rail's Favorites and Recent lists and recipient selection only, never global Search, Ask, shared destinations or Inbox and its filters, which follow the separate Inbox source choice (inbox-filters). A disconnected source SHALL remain selectable when retained records exist; a never-connected source SHALL show its actual connection entry point rather than fictitious rows.

The saved account selection SHALL record only the accounts the user hid. Every other account of a selected source SHALL show, including an account connected after the selection was saved. Connecting an account SHALL NOT hide it and SHALL NOT need a new selection. A hidden account SHALL stay hidden across launches until the user shows it again. The hidden choice of an account whose data is deleted SHALL be discarded.

The source selector and the account choices SHALL always agree. A source that has accounts SHALL NOT be shown as selected while all of its accounts are hidden. Clearing the last shown account of a source SHALL deselect that source. Selecting a source in the selector SHALL show all of its accounts. Show all SHALL select every source and show every account. Each account choice SHALL display its current shown or hidden state.

An upgrade from a profile that saved a list of shown accounts SHALL discard that list one time. After the upgrade every selected source SHALL show all of its accounts, and the selected sources SHALL be unchanged. A failed save of a selection SHALL keep the previous selection and show the existing preference error.

#### Scenario: Two Slack accounts
- **WHEN** two Slack accounts contain a channel with the same native ID or name
- **THEN** navigation preserves separate account destinations and never merges their records

#### Scenario: Teams and global scope
- **WHEN** the user clears MS Teams in the selector, then opens Inbox or types in main Search
- **THEN** the Chat rail lists no Teams conversation, and Inbox and Search keep their own scope and still include Teams

#### Scenario: Teams is one of the listed sources
- **WHEN** MS Teams and Slack are selected and both hold conversations
- **THEN** Favorites, Recent and Show all each list both sources in one order with one set of page controls

#### Scenario: Upgrade with the earlier Teams visibility setting
- **WHEN** a profile saved MS Teams as visible with the earlier separate setting and is opened by a version with this change
- **THEN** MS Teams is selected in the selector and the other selected sources are unchanged

#### Scenario: Chat scope and Inbox scope are independent
- **WHEN** the Chat selector holds only WhatsApp and the Inbox source choice is Email only
- **THEN** the Chat rail lists only WhatsApp conversations while Inbox and its sidebar counts cover only Gmail and Apple Mail

#### Scenario: Account connected after an account choice
- **WHEN** the user changes an account choice while WhatsApp and iMessage are connected, and later connects a Slack workspace with starred conversations and selects Slack
- **THEN** Favorites and Recent include eligible conversations from that workspace without a further account choice

#### Scenario: One of two accounts hidden
- **WHEN** two Slack workspaces are connected and the user hides one
- **THEN** the Chat rail lists only the other workspace's Slack conversations, Slack stays selected, and the hidden workspace stays hidden after a relaunch

#### Scenario: Third account joins a partly hidden source
- **WHEN** one of two Slack workspaces is hidden and the user connects a third workspace
- **THEN** the third workspace shows in the Chat rail and the hidden workspace stays hidden

#### Scenario: Last shown account of a source is cleared
- **WHEN** the user clears the only shown account of WhatsApp
- **THEN** the selector shows WhatsApp as not selected and the Chat rail lists no WhatsApp conversation

#### Scenario: Source selected again in the selector
- **WHEN** WhatsApp is not selected because its accounts were cleared and the user selects WhatsApp in the selector
- **THEN** every WhatsApp account shows and its account choices display as shown

#### Scenario: Show all
- **WHEN** some accounts are hidden and the user chooses Show all
- **THEN** every source is selected and every account shows

#### Scenario: Upgrade with a saved list of shown accounts
- **WHEN** a profile saved WhatsApp and iMessage as its shown accounts, has Slack, WhatsApp and iMessage selected, holds a Slack workspace connected later, and is opened by a version with this change
- **THEN** the same three sources are selected and the Chat rail lists the Slack workspace's conversations

#### Scenario: Selection cannot be saved
- **WHEN** the save of an account choice fails
- **THEN** the selector and account choices return to the previous selection and the existing preference error is shown

### Requirement: Existing Brief Search is the only record search
Chat SHALL use the app's existing main Search input, dropdown, full-screen Search page, shortcuts and result destinations. There SHALL be no mock Search engine, conversation-search input, import-search input, prototype filters or automatic coupling of the typed Search query to the import picker. Existing Search source tabs, indexing/unavailable statuses, Drive query timing and disclosure, explicit Search-to-Ask submission and deep links SHALL retain their current behavior. The New chat To control SHALL suggest recipients only and SHALL NOT search message content.

#### Scenario: Search from a conversation
- **WHEN** the user presses Cmd+K while reading a conversation, types a query and opens a result
- **THEN** the existing Brief Search handles the query and opens its existing destination without a second search field or Chat-derived filter

#### Scenario: Source import selection
- **WHEN** the user opens the existing Slack import picker while main Search has text
- **THEN** the picker's source choices remain independent of that query and no new import-search treatment is introduced

### Requirement: Slack direct conversation labels use available counterpart names
Slack DM labels SHALL show the other participant's available name instead of a Slack user or conversation ID. Labels SHALL prefer a verified consolidated Contact name under the existing naming rules, then the counterpart's locally stored Slack display name, real name, handle or recorded participant name, and finally the native identifier when no name is supplied. Slack group DMs SHALL retain meaningful custom group names or use locally known member names when their stored label consists of native IDs or a generated `mpdm-…` / reported `mdmm-…` slug. Generated slugs SHALL NOT be presented as human group names or parsed to infer identity. Explicit locally acquired catalog counterpart/member identities SHALL support naming independently of imported messages, including catalog-only and starred conversations. If catalog membership is unknown, legitimate held message membership SHALL remain usable; if no trustworthy membership evidence exists, the native conversation identifier SHALL be the fallback. Partial name coverage SHALL preserve available names with truthful identifier fallbacks for unnamed members. Verified current Contact names for these exact identities SHALL remain usable before any message projection exists. The counterpart and member evidence SHALL belong to the exact source account and conversation, with the signed-in user excluded from counterpart naming. The same canonical provider Chat label SHALL be used in sidebar rows, favorites, catch-up views and conversation headers. Name resolution SHALL operate offline without a remote profile or directory request, and SHALL NOT alter native identity, source payloads, Contact consolidation or frozen Ask evidence.

#### Scenario: Catalog holds a user ID but profile has a name
- **WHEN** a Slack DM's catalog label is a user ID and its counterpart has a stored display or real name
- **THEN** the sidebar and other provider Chat views show the available name while all navigation still targets the original account and native conversation

#### Scenario: Verified Contact and outgoing messages
- **WHEN** the latest Slack DM message is outgoing and the counterpart has a verified consolidated Contact name
- **THEN** the DM uses that counterpart's verified name rather than Me, the sender or an unverified observed Contact name

#### Scenario: Equal IDs in different workspaces
- **WHEN** two selected Slack accounts contain the same native user ID with different stored names
- **THEN** each DM uses only its own account's counterpart evidence and retains a distinct destination

#### Scenario: Missing names or delayed projection
- **WHEN** the Contact projection has not reached a message, or no counterpart name is supplied
- **THEN** available stored Slack profile/participant names are still shown, and otherwise the actual identifier is shown without an invented name or remote lookup

#### Scenario: Group DM with identifier label
- **WHEN** a group DM's catalog label contains only member IDs and local member names are available
- **THEN** its provider Chat label uses those names, excluding the signed-in user, without merging it with another group or claiming a new provider group name

#### Scenario: Generated multi-user DM label
- **WHEN** a Slack group DM has a generated `mpdm-…` or reported `mdmm-…` label and held native members have local names
- **THEN** sidebar, favorites, catch-up and history headers use the available member-name summary, excluding the signed-in user, and preserve the original destination

#### Scenario: Generated group label without held members
- **WHEN** a group DM has a generated label but no held member evidence
- **THEN** its provider Chat label falls back to the native conversation identifier without a remote lookup or inferred membership from the slug

#### Scenario: Stored names change
- **WHEN** local Slack profile evidence or a verified Contact name changes
- **THEN** the next provider Chat read refreshes the label without reimporting history, reindexing Search or changing saved Ask copies

#### Scenario: Group catalog has members but no imported messages
- **WHEN** a generated-label group has acquired catalog member identities and available local names but no imported messages
- **THEN** Show all, Favorites and every other Chat destination use the canonical member-name summary, excluding self, without importing history or making a provider request

#### Scenario: Native-store profile not yet imported
- **WHEN** an eligible catalog-only DM has an explicit counterpart and that person's named profile exists in the pinned local Slack store but not yet in Brief
- **THEN** bounded existing acquisition imports the available profile and updates the canonical Chat label without requiring a message or a provider directory lookup

#### Scenario: Verified Contact before message projection
- **WHEN** a catalog-only direct or group counterpart has a current verified Contact identity and available name
- **THEN** canonical naming prefers that verified name without waiting for a message projection and never resolves a counterpart from another account

#### Scenario: Partial names and genuinely missing profiles
- **WHEN** catalog members are known but only some have available local names, or neither Brief nor the native store holds a usable counterpart name
- **THEN** available names remain visible with truthful native-identifier fallbacks, no names are inferred from a generated slug and missing evidence does not trigger a remote lookup

#### Scenario: Full catalog expected-name acceptance
- **WHEN** all eligible Slack catalog destinations are audited, including public/private channels, catalog-only DMs and starred groups
- **THEN** any identity with available matching local naming evidence resolves to that evidence, and remaining identifier labels are attributable to genuinely missing or unusable evidence rather than message-history dependence

### Requirement: iMessage conversation labels use current verified Contact names
iMessage direct Chat labels SHALL prefer the counterpart's current verified consolidated Contact name, using the existing normalization and Contact naming rules. Counterpart identity SHALL come from the exact local account/conversation participants or held message parties, including outgoing-only evidence and email-addressed conversations; the signed-in user SHALL NOT become the counterpart. Without a verified name the actual local address/identifier SHALL remain visible. Group chats SHALL preserve meaningful native names and otherwise use locally verified member-name summaries with truthful address fallbacks. One canonical Chat label SHALL be shared by sidebar rows, alphabetical ordering, favorites, catch-up views and history headers, independent of the loaded history window. Resolution SHALL operate offline and SHALL NOT alter native identifiers, source payloads, Contact consolidation, Search or frozen Ask evidence.

#### Scenario: Number belongs to a verified Contact
- **WHEN** an iMessage direct conversation is cataloged under a phone number held by a verified Contact
- **THEN** every provider Chat view displays that Contact's current name while retaining the original source/account/native destination

#### Scenario: Outgoing-only and email counterpart
- **WHEN** a conversation has only held outgoing messages or the counterpart uses an email address
- **THEN** verified counterpart naming still resolves from that conversation's local evidence and never labels it Me

#### Scenario: Unverified or pending projection
- **WHEN** no verified Contact name exists or projection has not yet supplied one
- **THEN** the actual address remains visible and no remote lookup or invented name hides it

#### Scenario: Group name and history windows
- **WHEN** a named group is opened at different history windows or an unnamed group has locally known members
- **THEN** its meaningful name remains intact or its canonical member summary stays consistent across views and windows

#### Scenario: Contact rename or consolidation
- **WHEN** Contact projection completes with changed names or the user merges or splits Contacts
- **THEN** visible cached Chat labels and alphabetical ordering update without a Chat toggle, history reimport or change to saved Ask copies

### Requirement: Chat navigation retains cached reads and updates affected data
Successful Chat navigation reads SHALL be cached for the renderer session by normalized selected scope, section and list mode. Returning through Brief, other shared routes or compact navigation SHALL render retained rows and SHALL NOT reread a valid list solely because the rail remounted or the user navigated to a different route. Relevant committed message, catalog, Contact, favorite, follow, read, draft and lifecycle changes SHALL update affected rows or counts; unrelated navigation or file-job progress SHALL NOT reload Recent membership. Changes received while the compact sidebar is closed SHALL be reflected when it opens. Revalidation SHALL preserve successful rows, coalesce bursts and avoid overlapping copies of the same read. Scope changes and removal/deletion SHALL fence late replies and evict affected cached destinations. A failed refresh SHALL preserve permissible stale data with visible unavailable/retry status; it SHALL NOT manufacture an empty success or restore hidden accounts.

#### Scenario: Toggle with unchanged data
- **WHEN** the user navigates repeatedly between Brief and other shared destinations or resizes through compact navigation after lists have loaded
- **THEN** the same lists, alphabetical pages and section modes appear immediately without new list reads caused solely by these transitions

#### Scenario: Changes while hidden
- **WHEN** a selected conversation receives a message or its stored star/mute/name changes while the compact sidebar is closed
- **THEN** opening the sidebar reflects the committed change with only the relevant reads refreshed and no provider request caused by opening it

#### Scenario: Unrelated progress and local changes
- **WHEN** a file job progresses, navigation is saved, a draft changes or a local favorite is removed
- **THEN** only relevant progress/count/favorite state refreshes and Recent keeps its membership

#### Scenario: Burst, failure and retry
- **WHEN** relevant changes arrive in a burst during a read and the follow-up read fails
- **THEN** requests are coalesced without overlapping duplicate reads, permissible successful rows remain with a retryable error, and the next successful refresh reflects all committed changes

#### Scenario: Account disappears during loading
- **WHEN** a selected account enters disconnection or deletion pending during a cached or paged read
- **THEN** its rows are removed immediately and late replies cannot restore them in any cached scope or list mode

### Requirement: Threads badge counts the single relevant discussion feed
The sidebar's Inbox Threads filter count SHALL show the exact number of distinct eligible source/account/conversation/parent destinations in the single Threads feed, for the Inbox source choice, that hold at least one unread held reply by the shared unread rule. Counted destinations are Slack discussions shown under chat-catch-up's membership order (explicit Unfollow hides, explicit Follow shows, otherwise automatic relevance including authored originals with another person's reply) and locally followed iMessage discussions. It SHALL use a count-only read sharing feed eligibility, so the count and the feed always agree. Slack subscriptions alone SHALL NOT enlarge it. WhatsApp and mail SHALL contribute zero, and no thread count query SHALL be issued for mail or WhatsApp accounts. Opening Inbox SHALL NOT read thread cards, original messages, reply histories, conversation labels or coverage solely for this count. Successful counts SHALL retain session caching, normalized scope reuse, burst coalescing and account generation/removal fences across navigation and compact remounts. Pending initial counts SHALL NOT assert zero. Failures SHALL retain permissible cached values with accessible retry; removing accounts SHALL be immediately evicted and late responses SHALL NOT restore them. The visible destination SHALL remain independent of count success.

#### Scenario: Count agrees with the new feed
- **WHEN** accounts in the source choice contain directly mentioned, broadcast-mentioned, responded and authored-and-answered Slack discussions, a followed irrelevant discussion, an unfollowed mentioned discussion, unrelated subscribed discussions, followed iMessage discussions and WhatsApp quotes, and three shown discussions have unread replies
- **THEN** the count is three, excludes the unfollowed discussion, unrelated subscriptions and quotes, and agrees with the feed's discussions with unread replies for the same committed state

#### Scenario: Cached transitions and relevant updates
- **WHEN** the user returns through navigation or compact remounts with unchanged data and later qualifying evidence, a reply's read state, or a Slack or iMessage follow choice changes
- **THEN** unchanged transitions issue no extra count read, while relevant committed changes coalesce revalidation without a count-only thread list or message read

#### Scenario: Native subscriptions alone change
- **WHEN** only acquired Slack subscription flags change and no relevance evidence or Brief follow choice changes
- **THEN** feed membership and the count stay the same

#### Scenario: Unavailable count and removal
- **WHEN** an initial count is pending, a refresh fails or an account in the source choice starts removal during its read
- **THEN** pending and retryable unavailable states remain truthful, permissible prior counts are preserved or evicted appropriately, and no fabricated zero or removed account membership appears

### Requirement: Slack catalog naming evidence updates independently of messages
Eligible Slack catalog conversations SHALL acquire explicit counterpart/member identities and matching named profiles already available in the pinned local helper store during existing bounded source acquisition, including passes with no new imported messages. It SHALL run when the naming evidence can have changed: when the catalog is read again, when a conversation's membership changes, or when the helper store's profiles change. It SHALL NOT re-deliver unchanged profiles on every check. This SHALL repair previously held catalogs as well as new acquisitions. It SHALL NOT require importing unrelated workspace users, widening message history, calling a provider directory, adding a helper command or upgrading the helper. Unknown, missing, malformed, failed or stale acquisition SHALL preserve prior valid catalog evidence; only validated explicit replacement SHALL revise it under account generation, store ownership and lifecycle fences. Retained disconnected accounts SHALL keep their acquired naming evidence with truthful coverage; removing/deleting accounts SHALL remain hidden. Committed membership/profile/Contact-name changes SHALL update affected cached labels, favorite labels and alphabetical ordering coherently without a Chat toggle. Naming acquisition SHALL preserve existing source-message payloads, recent ordering and frozen Ask evidence; source-profile acquisition SHALL use the existing profile contract.

#### Scenario: Repair an existing zero-message catalog
- **WHEN** existing acquisition sees catalog member identities and named profiles already present locally for a conversation with no imported messages
- **THEN** Brief acquires the available naming evidence in bounded work and refreshes eligible catalog and favorite labels without importing conversation history

#### Scenario: Partial acquisition and account replacement
- **WHEN** a member/profile read is malformed, fails, omits evidence or completes after the account generation or store ownership changes
- **THEN** prior valid evidence is preserved, no cross-account or stale identity is attached, and a removing/deleting account cannot reappear

#### Scenario: Names change while Chat is hidden
- **WHEN** acquired catalog membership or a matching local profile/verified Contact name changes while Brief is visible
- **THEN** the next visible Chat state uses the committed canonical names with coherent alphabetical pages, no mixed-generation rows and no provider request caused by switching modes

#### Scenario: Checks with unchanged naming evidence
- **WHEN** scheduled checks run while the catalog is fresh, no membership changes and no local profile changes
- **THEN** no profile is re-delivered and no conversation's due state is rewritten

### Requirement: Assistant and messaging are simultaneously reachable

Priorities, Inbox, Assistant and People SHALL appear in that order at desktop and compact widths, in the wide navigation and in the collapsed rail. Assistant SHALL open Ask. The messaging rail SHALL show Favorites and Recent in the People list of the wide navigation and in the People menu of the collapsed rail, as left-navigation-layout specifies. Manage sources SHALL stay beside Favorites when it has no entries. The Settings footer SHALL remain reachable. The sidebar SHALL omit the mode switch and saved Ask rows.

#### Scenario: Navigate during an answer
- **WHEN** the user opens a message conversation while Ask is answering
- **THEN** the answer continues and no additional question is submitted

#### Scenario: Retired Chat address
- **WHEN** the user opens a retired Chat view address
- **THEN** the corresponding Inbox view opens with its existing scope

#### Scenario: Conversation while People is closed
- **WHEN** the user closes the People list while a message conversation from Recent is open
- **THEN** the conversation stays open and its reads continue
- **AND** opening the People list again shows Favorites and Recent without a second New message or Manage sources control

### Requirement: New message uses the selected account's compose rules

New message SHALL open one panel with Send via, To, a message body and the applicable send actions. Send via SHALL show eligible mail and chat accounts. Email SHALL show Subject, Cc, Bcc and eligible attachments. The panel SHALL use the selected account's recipient, draft and send owners. Repeated activation SHALL focus the active composer.

#### Scenario: New email
- **WHEN** the user chooses a mail account
- **THEN** the panel shows the email fields for that account
- **AND** opening the panel and changing the account send nothing

#### Scenario: Email unavailable
- **WHEN** the user has eligible chat accounts and no eligible mail account
- **THEN** Send via offers the eligible chat accounts and their preparation controls

### Requirement: Recent combines channels and direct messages

Recent SHALL rank up to 15 eligible channel, direct and group conversations by local activity across the selected Chat scope. Each entry SHALL use its established glyph and destination. Favorites SHALL keep their rules and remain eligible for Recent.

#### Scenario: Mixed recent activity
- **WHEN** a direct message has newer activity than a channel in the same scope
- **THEN** the direct message appears first and each row shows its kind icon

#### Scenario: Activity beyond the first catalog page
- **WHEN** the selected accounts have more than 15 eligible conversations and a new message arrives in a conversation outside the current 15
- **THEN** the next refresh ranks that conversation by the committed message and removes the oldest row if necessary
- **AND** the open conversation stays open

### Requirement: Recent ranks committed message activity

Recent SHALL use the latest locally held live message in either direction. It SHALL preserve exact Slack subsecond order and use source, account and native conversation identity to break ties. It SHALL exclude Slack system events, conversations without live messages and accounts pending disconnection or deletion. Provider catalog activity, drafts, file changes, read choices, visits and favorites SHALL NOT determine recency.

#### Scenario: Exact activity order
- **WHEN** messages in separate accounts share a timestamp or Slack messages occur within the same second
- **THEN** the list uses exact message order and resolves equal timestamps by source, account and native conversation identity

#### Scenario: Retained data and unavailable reads
- **WHEN** a source is disconnected with retained data, an import is partial or a local page read fails
- **THEN** eligible held conversations remain available independently of Search indexing
- **AND** a failed read shows the available rows and a retry state

### Requirement: Show all opens the combined catalog

Show all SHALL open the combined alphabetical catalog with up to 50 rows per cursor page. It SHALL include eligible catalog-only conversations and their current import or refusal state. Equal displayed names SHALL use source, account and native identity to break ties. The toggle SHALL retain keyboard focus, and Show recent SHALL restore activity order. An empty source selection SHALL show no conversation rows or Show all action.

#### Scenario: Browse the full catalog
- **WHEN** the user chooses Show all, then Show recent
- **THEN** both views include eligible conversation kinds and Show recent restores activity order
- **AND** both use the existing Chat cache and scope rules

#### Scenario: Browse beyond fifty
- **WHEN** the catalog contains more than 50 conversations, including equal names and a channel with no imported messages
- **THEN** Show all reaches each eligible conversation once in displayed-name order
- **AND** a committed name change refreshes the ordering without mixing old and new pages

#### Scenario: Later catalog page fails
- **WHEN** a later page read fails
- **THEN** loaded rows remain visible with a retry action

### Requirement: New message uses one Send action
The New message composer SHALL start an eligible chat send when the user activates Send. It SHALL keep the selected account, verified target, and applicable service and file details visible in the composer. It SHALL use the existing checks and saved revision. Email SHALL start verification immediately without an Undo Send window.

#### Scenario: Direct Send for an eligible chat
- **WHEN** the user activates Send for an eligible chat in New message
- **THEN** Brief saves and validates the revision and starts one send from that action
- **AND** the composer does not open a separate preview or require a second Send

#### Scenario: Draft is not eligible
- **WHEN** the destination is unsupported or a recipient, service or file check fails
- **THEN** the composer shows the reason and retains the draft for correction

### Requirement: New message opens the sent conversation
After Send from New message, Brief SHALL open the normal conversation detail for the exact account and conversation as soon as one part of the send has left Brief and Brief knows that conversation's native identity. It SHALL NOT wait for the sent message to be imported. The conversation SHALL show the sent message at once: the imported message when it exists, otherwise the send itself with its delivery state (see chat-conversations "Sent messages show their delivery state"). The imported message SHALL replace the send in place when it arrives. Later responses SHALL appear through the ordinary conversation reader. Mail sends SHALL keep opening the sent thread once its Sent record is imported.

#### Scenario: Existing or new destination receives a message
- **WHEN** the user sends a WhatsApp message to an existing chat from New message and WhatsApp acknowledges it
- **THEN** Brief replaces New message with that conversation detail, the sent message is last in its history, and it shows Sent
- **AND** Back returns to the view before New message

#### Scenario: Provider accepts before history is available
- **WHEN** Messages accepts an iMessage send and the message is not yet in Brief's history
- **THEN** Brief opens the conversation at once and shows the send with its state under it
- **AND** the imported message replaces the send when it arrives

#### Scenario: New destination with an unknown conversation identity
- **WHEN** a send to a new recipient is dispatched and Brief does not yet know the native conversation identity
- **THEN** New message shows the send's state and opens the conversation as soon as the identity is known

#### Scenario: Send fails or remains uncertain
- **WHEN** every part of a send fails before dispatch
- **THEN** Brief keeps the draft in New message with the failure and Retry, and opens no conversation
- **AND WHEN** a dispatched part becomes uncertain instead
- **THEN** Brief opens the conversation and shows the uncertain state with Check and Send again under the sent message

#### Scenario: User leaves before confirmation
- **WHEN** the user leaves the New message visit before Brief can open the conversation
- **THEN** Brief records the outcome and preserves the user's current location
