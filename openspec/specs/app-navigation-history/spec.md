# app-navigation-history Specification

## Purpose

Give Brief users a predictable way to retrace drill-downs and return forward while preserving the screen and reading context that led to each destination.

## Requirements

### Requirement: Drill-downs form one logical trail
The renderer SHALL maintain one window-local logical trail. Opening a record, person, saved source, citation or contextual conversation/discussion destination SHALL extend that trail, including across route families. Explicit main-section navigation, New conversation, New message and conversation rail shortcuts, and opening full-screen main Search SHALL start a new trail. Opening a saved session from the Brief list SHALL be a drill-down. The navigation intent SHALL be explicit; incidental URL changes SHALL NOT determine it.

#### Scenario: Ask to source to person
- **WHEN** the user opens a citation from an Ask question and then opens Eduardo Milagre from the reader
- **THEN** Back returns to that reader and another Back returns to the Ask question, with Forward available in reverse order

#### Scenario: Search and contextual Chat drill-downs
- **WHEN** the user opens a Search result, an Inbox record or Open record/Reply from a Chat message where that action changes screens
- **THEN** the destination retains the initiating screen as its predecessor

#### Scenario: Sections and rail shortcuts reset
- **WHEN** the user explicitly selects People, Content, Inbox, Today, Settings, Assistant, a message shortcut or full-screen Search
- **THEN** the selected destination is a new trail root with no predecessor, even if its address matches the active visit

#### Scenario: Settings detail stays a drill-down
- **WHEN** the user opens a brand or section detail from within Settings
- **THEN** the detail has a distinct screen identity, Back returns to the prior Settings screen, and Forward reopens the detail

#### Scenario: Unrecognized external navigation
- **WHEN** a deep link, unclassified hash change or unknown native POP entry opens a screen
- **THEN** it starts a fresh trail and cannot reconnect an earlier discarded section trail

### Requirement: Forward branching and incidental updates are predictable
Back and Forward SHALL traverse existing visits without adding entries or replaying actions. A different drill-down after Back SHALL discard the forward branch. Repeated activation of the current screen identity SHALL update or focus that visit. Filters, list paging, scrolling, disclosures, native reader Previous/Next/Latest, Ask branch actions, canonical redirects and route-draft cleanup SHALL update the active visit without adding steps. Screen identities SHALL include the existing source/account/native identifiers needed to distinguish destinations.

#### Scenario: New branch replaces forward destinations
- **WHEN** a user visits A, B and C, goes Back to B, then opens D
- **THEN** the trail is A, B, D and C is no longer available through Forward

#### Scenario: Paging and reader controls stay within a visit
- **WHEN** the user changes filters, loads another page, expands messages and uses a reader's Next control
- **THEN** Back still returns to the screen that opened the visit rather than stepping through those operations

#### Scenario: Canonical Ask address
- **WHEN** an explicit first question changes `/ask` to the new saved chat address
- **THEN** the current visit keeps its identity and restoration state without introducing a duplicate Ask step

### Requirement: Close remains a reader dismissal
Close and Escape SHALL retain the reader's existing dismissal and nested-overlay behavior. Dismissing an Ask reader SHALL show that Ask chat's answer-only workspace by updating the active visit, preserving older and forward visits. Adjacent identical screen identities SHALL be coalesced so dismissal cannot create an Ask-to-identical-Ask loop. At a deep-link root, dismissal SHALL use the reader's normal parent destination without inventing a predecessor.

#### Scenario: Back and Close have different destinations
- **WHEN** the user opens source A and then source B from one Ask chat
- **THEN** Back from B returns to A, while Close/Escape from B dismisses the pane to the answer-only workspace

#### Scenario: Dismissal after Back
- **WHEN** the user goes Back from B to A and dismisses A
- **THEN** the answer-only workspace appears, adjacent duplicate Ask visits are coalesced, and Forward still opens B

### Requirement: Shared app-bar controls name the available screens

The shared app bar SHALL show adjacent Back and Forward chevrons
directly to the left of the search bar on every shared-shell route,
including Search and Ask. Back SHALL precede Forward. At compact widths
the chevrons SHALL follow the compact navigation toggle in the same app
bar. The sidebar header, the collapsed rail and the navigation sheet
SHALL NOT show the chevrons. The chevrons SHALL stay in the same place
when the left navigation is wide, collapsed or in the sheet.
Unavailable controls SHALL stay visible, disabled and muted within the
app bar without a geometry change.

Available accessible names and owned tooltips SHALL read `Back to <destination> (<platform shortcut>)` and `Forward to <destination> (<platform shortcut>)`. Unavailable controls SHALL have accessible names `Back` and `Forward`. Direction words and destination text SHALL NOT appear as visible button text. Labels SHALL use the displayed Contact name, record/saved-source title, canonical conversation label or `Ask: <first question>`, with honest generic fallbacks while unresolved. Raw paths and IDs SHALL NOT appear in destination labels. Late label responses SHALL update only their originating visit.

The shared app bar SHALL retain its 64 CSS pixel height. The controls SHALL use local Material Symbols chevrons in 32 CSS pixel square ghost buttons, with at least 44 CSS pixel square targets for coarse pointers. Existing light/dark tokens, visible focus treatment and reduced-motion preferences SHALL apply. At compact widths, the navigation toggle, both chevrons and the search bar SHALL remain reachable in the app bar without overlap or horizontal overflow. Search SHALL use the top-bar query field. The shared app bar SHALL remain visible on Search with both chevrons and without a duplicate query field.

Activation SHALL use the existing Back/Forward operations and authorization fences. Navigation SHALL preserve its existing trail, restoration, keyboard guards, reader dismissal and action-replay protections. Origin-specific return controls SHALL use the shared controls when a trail predecessor exists. Root fallback and meaningful hierarchy links SHALL remain available.

#### Scenario: Named return and forward

- **WHEN** a user opens a record from Eduardo Milagre and then returns to the Contact
- **THEN** the record's Back chevron names Eduardo Milagre through its tooltip and accessible name
- **AND** the Contact's Forward chevron names that record through its tooltip and accessible name
- **AND** each activation traverses the existing trail once

#### Scenario: Long labels and fresh roots

- **WHEN** the controls render at compact width with long names or without an available predecessor or successor
- **THEN** both chevrons retain their positions without overlap or horizontal overflow
- **AND** available destinations retain their full tooltip and accessible name
- **AND** unavailable controls remain visible, disabled and muted

#### Scenario: Chevrons beside the search bar

- **WHEN** the user opens the Inbox at desktop width with the left navigation wide and then collapsed
- **THEN** Back and Forward show directly to the left of the search bar in both states
- **AND** the sidebar header and the rail show no chevron

#### Scenario: Compact app bar

- **WHEN** the user opens the Inbox at compact width
- **THEN** the app bar shows the navigation toggle, Back, Forward and the search bar in that order
- **AND** the open navigation sheet shows no chevron

#### Scenario: Search retains one query field

- **WHEN** the user opens Search at desktop or compact width
- **THEN** the shared app bar shows both chevrons
- **AND** Search shows exactly one query field in the app bar
- **AND** returning from a Search result restores the existing query, scope, result position and focus

#### Scenario: Ask retains user work

- **WHEN** the user leaves an Ask chat with an unsent draft through a citation and traverses Back and Forward
- **THEN** the shared app bar keeps the same chevron treatment on Ask and its destination
- **AND** existing owners restore the draft and valid reading position without sending, regenerating, stopping or replaying a branch action
- **AND** Close and Escape retain their existing reader-dismissal behavior

#### Scenario: Unavailable record retains navigation

- **WHEN** a previously visited record becomes unavailable or its read fails before the user returns
- **THEN** the page shows its existing unavailable or Retry state
- **AND** the app bar controls retain the existing trail and allow available Back/Forward traversal

#### Scenario: Keyboard and pointer access

- **WHEN** the user operates the shared shell by keyboard or coarse pointer
- **THEN** enabled chevrons support ordinary button activation and visible keyboard focus
- **AND** coarse-pointer targets measure at least 44 CSS pixels in each dimension
- **AND** the existing platform shortcuts retain their editing and overlay guards

### Requirement: History restores view context through existing owners
Returning through either direction SHALL restore the visit's query, scope, filters, page or loaded conversation window, selected/expanded IDs, reading anchor and focus through the existing list, conversation and reader owners. History SHALL retain lightweight restoration metadata, never a duplicate cache of record bodies, DOM nodes, source bytes or media grants. Existing 25-message Inbox/Chat windows, 50-row response bounds, domain cache bounds and generation invalidation SHALL remain authoritative. Current authorization and source changes SHALL be revalidated before displaying restored records.

#### Scenario: Search result return
- **WHEN** the user opens a result from a filtered Search page and goes Back
- **THEN** the query, scope, originating result position and focus return without sending an Ask question or expanding Search scope

#### Scenario: Continuous Contact or native history
- **WHEN** the user opens a record from a loaded Contact conversation or Chat/Inbox history and returns
- **THEN** the unchanged visit restores its loaded cursors/window, expansion and reading anchor through bounded existing reads

#### Scenario: Domain cache eviction
- **WHEN** a trail visit survives but its ordinary domain cache has been evicted
- **THEN** its metadata drives existing bounded re-reads rather than reviving cached source bodies or reading an unbounded conversation

### Requirement: Ask restoration preserves user work without replay
An Ask history return SHALL preserve the unsent question and semantic answer reading anchor where the current branch still authorizes it. `useAskSession` SHALL remain the single send, stream and branch-action owner. Restoration SHALL NOT send, regenerate, Stop or repeat a branch action. An accepted explicit send acknowledged after departure SHALL clear only its matching inactive draft snapshot without navigating the active screen; a failed send SHALL retain that draft. A running answer SHALL continue under its existing owner, and returning SHALL load its current state. Route-draft consumption SHALL preserve unrelated route and visit state.

#### Scenario: Unsent follow-up survives a full departure
- **WHEN** the user types a follow-up, reads an earlier answer, opens a source and person, then returns to Ask
- **THEN** the follow-up and valid reading anchor return with no Ask action replayed

#### Scenario: Pending acknowledgement after departure
- **WHEN** an explicitly submitted question is accepted after the user leaves Ask
- **THEN** its matching saved draft is cleared, the still-held originating visit adopts the saved chat address, the current destination does not change, and returning opens that chat without offering the already-sent text as an unsent question

#### Scenario: Newer draft or failed send
- **WHEN** an old send acknowledgement arrives after the draft has changed, or the send fails
- **THEN** the newer or unsent draft remains intact and no stale navigation occurs

### Requirement: Keyboard traversal respects editing and overlays
Exactly ⌘← and ⌘→ SHALL invoke the same Back and Forward operations as the row, once per accepted event. Shift, Alt, Control, composing, repeated or already-prevented events SHALL NOT invoke history. Editable inputs, textareas, selects, contenteditable ancestors and textbox roles, and active modal/dialog/sheet/menu/media interactions SHALL retain their key handling. Inner controls SHALL get the event first; ordinary unmodified arrow-key controls and nested Escape SHALL retain their behavior. No global OS shortcut or main-process accelerator SHALL be registered. At a trail boundary no traversal SHALL occur. Restored focus SHALL target the surviving originating control or a stable destination heading/view fallback.

#### Scenario: Typing with macOS shortcuts
- **WHEN** the user presses ⌘← or ⌘→ in a search field, Ask composer or contenteditable control
- **THEN** text editing retains the event and the screen does not change

#### Scenario: Overlay and tab interactions
- **WHEN** a menu, modal or media viewer is active, or an inner control prevents the event
- **THEN** history does not traverse; unmodified arrows still operate owned tabs, and ⌘ arrows outside the excluded interaction invoke history only once

### Requirement: Unavailable destinations and late work remain truthful
Returning SHALL use existing record, account, branch and permission fences. Deleted or inaccessible destinations SHALL show their ordinary unavailable state while retaining usable navigation; read failures SHALL retain the trail and ordinary Retry. Changed generations SHALL use existing reset/changed-source behavior instead of mixing stale and current rows. Missing or invalid reading anchors SHALL fall back to a surviving row or stable view target without replaying a branch change. Late reads, labels, scroll and focus work from another visit SHALL NOT alter the active visit. Restoration SHALL NOT undo read/unread choices, favorites, Contact edits or local draft-file actions, nor authorize new provider acquisition, attachment requests or permission prompts. Existing ordinary reader/Drive on-demand behavior remains governed by its current contract; frozen Ask evidence SHALL remain separate from live readers.

#### Scenario: Record disappears while away
- **WHEN** the destination's record/account is removed or access is lost before returning
- **THEN** the destination reports its current unavailable state and Back/Forward remain usable

#### Scenario: Changed branch or source generation
- **WHEN** a saved anchor's branch is no longer current or its cursor generation is invalid
- **THEN** the current authorized branch or domain reset is shown, with stable fallback focus and no stale rows or branch mutation

#### Scenario: Indexing or disconnected acquisition
- **WHEN** indexing is running or acquisition is disconnected while accessible committed local records remain
- **THEN** returning uses those existing local readers without blocking on indexing or starting acquisition

#### Scenario: Late effects and committed read choices
- **WHEN** a delayed read/label/scroll completes after navigation, or the user explicitly marked a message unread
- **THEN** delayed work cannot change the newer screen and restoration preserves the existing explicit-unread protection

### Requirement: History is bounded and ephemeral
The trail SHALL contain at most 50 visits including the current visit. Oldest-visit eviction, forward-branch pruning and root reset SHALL dispose associated restoration metadata. Reload, renderer restart and window close SHALL clear history; it SHALL NOT persist to disk or synchronize across windows. Only the single launch location (below) persists; it is never a trail, and opening it creates a trail root with Back disabled. The trail controller SHALL introduce no new IPC, database schema, dependency, acquisition, network or MCP surface.

#### Scenario: Bound and cleanup
- **WHEN** a 51st distinct visit is appended
- **THEN** the oldest visit and its metadata are discarded, the remaining 50 are traversable, and Back is disabled at the new oldest visit

#### Scenario: Separate lifecycle
- **WHEN** the app reloads or another window opens
- **THEN** that renderer starts at its launch destination or the route it reloads with a fresh trail and cannot traverse the previous renderer's visits

### Requirement: A launch opens the last saved location
Brief SHALL save the main window's current location (its route and query) in the profile whenever the window shows a new location, and SHALL restore People on All contacts when Review or Attention rules was saved. Otherwise Brief SHALL use the last saved location as the launch destination when it opens the main window: at an ordinary app launch and when macOS reopens a closed window in the same run. The updating window, PDF windows, sign-in windows and the address-only Debug page SHALL NOT be saved. Before the window loads, Brief SHALL confirm that every object the location names still exists and is not being deleted: a saved Ask chat or saved source, a Contact (following its redirect when merged), a Content record that Content detail can still show (including one retained Deleted at source or marked Access lost), a source account, a Chat conversation, a Chat or email draft, and an Inbox conversation, record or account choice. A location whose objects exist SHALL open as a new trail root with Back disabled. Brief SHALL open Today instead when there is no saved location (first launch, or the first launch after the upgrade that adds it), when a named object is gone, when the route is not one Brief has, or when the saved location cannot be read within 1.5 seconds; a late answer SHALL NOT move the window afterwards. A destination that is explicit SHALL win over the saved location: the route a crash reload keeps, the Settings page the Full Disk Access banner opens, and any navigation the user makes. Restoring SHALL reuse the destination page's ordinary reads, including Search's local results and, where REV-16 applies (Drive connected, All or Drive tab), its ordinary automatic online Drive match.

#### Scenario: Relaunch from a Chat conversation
- **WHEN** the user quits normally while a held iMessage conversation is open and then launches Brief
- **THEN** the same account's conversation opens at its newest messages with Back disabled

#### Scenario: Relaunch from a saved Ask chat
- **WHEN** the user quits on a saved Ask chat and launches Brief
- **THEN** that chat opens with its displayed branch, the Assistant destination is active, and no question is sent

#### Scenario: The saved target was removed
- **WHEN** the saved location names a Contact, Ask chat, Content record, draft or account that was deleted before the launch
- **THEN** Brief opens Today, the log says the saved location was unavailable without naming it, and nothing else changes

#### Scenario: First launch and upgrade
- **WHEN** a new profile, or a profile upgraded from a build without a saved location, launches
- **THEN** Brief opens Today with the message conversation rail available

#### Scenario: The saved location cannot be read
- **WHEN** reading or checking the saved location fails or takes longer than 1.5 seconds
- **THEN** Brief opens Today and does not move to the saved location when a late answer arrives

#### Scenario: Full Disk Access banner
- **WHEN** the launch has a Full Disk Access banner to show and a saved Inbox location
- **THEN** Settings opens with the banner, as today

#### Scenario: Restored Search
- **WHEN** Brief relaunches at a Search address with a query on the All tab and Google Drive connected
- **THEN** the query, tab and local results return, and the online Drive match starts after its ordinary 300 ms pause, labelled as Google Drive results

#### Scenario: Restored composer
- **WHEN** Brief relaunches at a Gmail Edit draft page or a Chat draft page
- **THEN** the composer reopens with its private preparation, makes no provider save until the user edits, and sends nothing

#### Scenario: macOS reopens the window
- **WHEN** the user closes the main window on macOS after opening People and then clicks the Dock icon
- **THEN** the new window opens People with a fresh trail


#### Scenario: Reopen People
- **WHEN** a window opens from a saved Review or Attention rules tab
- **THEN** People SHALL open All contacts without restoring a pending review

### Requirement: Opening the launch destination replays no action
Opening the launch destination SHALL NOT send, resend, resume an interrupted send, generate, regenerate, Stop, retry a model request, switch or create a branch, repeat a Contact decision or Undo, change a read or unread choice, star, favorite, follow or draft file, or start provider acquisition, an attachment request or a permission prompt beyond the destination page's ordinary reads. An answer interrupted by the quit SHALL show its stored state. A send the quit finished or left uncertain SHALL show its recorded outcome with its existing recovery actions only. Opening an Inbox conversation or an Ask thread pane as a launch destination SHALL be read-neutral (inbox-conversations, ask-chats).

#### Scenario: Answer interrupted by the quit
- **WHEN** the user quit while an Ask answer was streaming and Brief relaunches at that chat
- **THEN** the chat shows the answer's stored state with its ordinary actions and no new model request

#### Scenario: Mail send finished by the quit
- **WHEN** a Gmail Send was in progress at quit, the quit sequence sent it, and Brief relaunches at its compose page
- **THEN** the composer shows the recorded outcome and no second dispatch occurs

#### Scenario: Uncertain chat send
- **WHEN** Brief relaunches at a Slack, WhatsApp or Messages conversation whose last send is Delivery uncertain
- **THEN** the uncertain status and its separate duplicate-risk action are shown and nothing is dispatched

#### Scenario: Explicit unread
- **WHEN** the user marked a message unread, quit, and Brief relaunches at its conversation
- **THEN** the message is still unread

### Requirement: A failing destination cannot trap launches
When the main window's renderer is gone, or the error page's Reload opens Today, Brief SHALL replace the saved location with Today. The location a crash reload reopens SHALL NOT be saved again until the user navigates, so a page that crashes or fails to render on every visit opens at most once per launch, and the next launch opens Today.

#### Scenario: A page crashes the renderer every time
- **WHEN** a restored page crashes the renderer, the reload crashes it again within a minute, and the user quits and relaunches
- **THEN** the relaunch opens Today

#### Scenario: Error page Reload
- **WHEN** a page fails to render and the user chooses Reload on the error page, then quits and relaunches
- **THEN** both the reload and the relaunch open Today

#### Scenario: Navigation after a crash reload
- **WHEN** the window was reloaded after a crash and the user then opens Content
- **THEN** Content becomes the saved location

### Requirement: The saved location is private local state
The saved location SHALL be one profile-local value: never sent off the device, synchronised across windows or written to logs with its route, query or identifiers. A location longer than 2,048 characters SHALL NOT be saved; the previous one is replaced with Today. An account Delete SHALL replace a saved location that names that account or its conversations with Today, and so SHALL a Delete from Brief of the record, or the deletion of the Ask chat, that it names. An account Keep SHALL leave it unchanged, and the launch check above decides availability.

#### Scenario: Account Delete
- **WHEN** the saved location is a WhatsApp conversation and the user disconnects that account with Delete
- **THEN** the saved location becomes Today immediately, and no identifier from that account remains in it

#### Scenario: Very long query
- **WHEN** the user searches with a query that makes the location longer than 2,048 characters and quits
- **THEN** the next launch opens Today

### Requirement: The home destination is the Priorities page
The destination that other requirements of this capability name Today SHALL be the Priorities page (`inbox-priorities`) at the same home route: as the navigation entry the user selects, as the launch destination when no saved location can be used, as the destination that replaces an unusable saved location, and as the page that Reload opens after a renderer failure. Messages that name this destination SHALL say Priorities. A location that a profile saved before this change SHALL open the same route as before. Opening the Priorities page as a launch destination SHALL make no model request and SHALL start no matching run that would not start without it.

#### Scenario: Launch with no saved location
- **WHEN** Brief opens the main window and the saved location is unavailable
- **THEN** Brief opens the Priorities page

#### Scenario: A location saved before this change
- **WHEN** a profile whose saved location is the home route opens after this change
- **THEN** the Priorities page opens, with no error and no log line that names the route

#### Scenario: Reload after a failure
- **WHEN** the user selects Reload on the error page
- **THEN** Brief opens the Priorities page, and the error page's text names Priorities

#### Scenario: History label
- **WHEN** the user goes Back to the home route
- **THEN** the trail names that visit Priorities

### Requirement: Navigation waits for the active editors

Brief SHALL check all affected editors before a user action leaves their current visit. This applies to section changes, drill-downs, direct links, Back and Forward. Until approval, Brief SHALL preserve the address, active visit, view state, saved launch location and available history. A cancelled move SHALL keep the editors usable. An approved move SHALL apply the original navigation intent once.

#### Scenario: Cancel a new branch

- **WHEN** the user goes Back, opens another destination and chooses Keep editing
- **THEN** the current editor retains its work and focus, and Forward still leads to the original destination

#### Scenario: Multiple editors and a settings check

- **WHEN** a settings check or one affected editor refuses to leave
- **THEN** Brief stays on the original screen and keeps all editors usable, including any editor whose save succeeded

#### Scenario: Competing requests

- **WHEN** the user requests a second destination during a pending leave check
- **THEN** only the first request can proceed, with one decision and at most one history change

#### Scenario: A stale answer arrives

- **WHEN** the account or source visit changes before approval
- **THEN** the old approval cannot open a destination or overwrite the new state

#### Scenario: Updates within the visit

- **WHEN** Brief updates a label, canonical address or filter without leaving the editor
- **THEN** Brief keeps the visit and introduces no leave prompt or history step

#### Scenario: Root reset at the same address

- **WHEN** a section shortcut would replace the current visit at the same address
- **THEN** Brief checks affected editors before it resets the trail
