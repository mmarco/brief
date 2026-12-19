# Drill-down navigation

The shared app bar shows compact Back and Forward chevrons directly to the left of the search bar on every shell route, including Search and Ask (add-collapsible-left-navigation). Accessible names and tooltips identify each available
destination. At a root both controls remain in place and disabled. The separate
Destination row is absent. Page content scrolls independently of the app bar.

## Contact entry from a conversation

Keep the source and account ID on the Contact navigation entry. Use the hint only to select an eligible direct reply destination. Preserve the existing Back target and the draft for each destination.

## Leave a composer

Before a new destination replaces the current visit, Brief checks the mounted editors. A pending check owns the first destination. Another click cannot reuse that decision. Keep the original visit and its Forward branch until the approved route opens. A cancelled move keeps the current editor in place.

The window uses one router blocker for direct links. The navigation controller asks the same guard before a section change, drill-down or traversal. A matching visit ID and address prevent a second prompt. Routine updates within the current screen keep the visit.

## Intent and journeys

| Action | Intent | Example |
| --- | --- | --- |
| Main section, mode or rail shortcut | Root | People → Chat starts a new trail |
| Contextual destination | Drill-down | Ask → source A → source B → Eduardo Milagre |
| Filter, page, canonical URL or native window | Update | Search query, Load older, Previous/Next/Latest |
| Reader Close/Escape | Update | Dismiss the Ask reader and show its answer |
| Shared Back/Forward | Traverse | Return through source B, source A and the question |

Search results can lead to a record and its person, then return to the same
query/source tab. A Contact can lead to a record, preserving its loaded conversation.
Inbox and Chat Open record/Reply links retain the originating older window.
Saved copies participate as destinations while retaining their frozen evidence
contract. A section switch always resets the trail, including a same-URL rail
selection. Opening a new drill-down after Back prunes its obsolete Forward branch.
Settings' sidebar entry is a root; its internal section/detail links are
drill-downs with distinct identities. Filter changes stay within their visit.

Close differs from Back: it dismisses the reader rather than revisiting an earlier
source. Adjacent duplicates coalesce while unrelated Forward visits survive. For
`Ask → A → B → Back → Close`, Ask becomes current and B remains available Forward.

Opening or closing the Assistant dock preserves the current visit. History, Back and New chat inside the dock preserve the host selection. In the routed Ask workspace, opening a saved conversation is a drill-down.
Closing it returns to the preceding Assistant list when one exists. The
messaging sidebar remains available on each of these pages.

Open Content from **Settings** → **Sources**. This is a drill-down. Back
returns to the Settings visit that opened it.

## Owners and lifecycle

The pure `navigationHistory` reducer owns at most 50 visits. The single
`NavigationHistoryProvider` bridges explicit navigation intent to React Router.
Traversal replaces the URL; unrecognized browser POP navigation starts a new root.
Links retain ordinary modified-click, target and download behavior. Relative
destinations follow the installed router's route/path resolution semantics.

`navigationVisitState` stores typed, lightweight metadata per held visit. It
retains only visits in the reducer and rejects late writes to discarded visits.
Nothing is persisted across renderer reload. No new IPC, database, worker or
provider operation is needed. Labels come from already displayed titles/names or
the first Ask question, with honest generic fallbacks while unresolved.

Existing list and reader owners remain responsible for authorized reads, bounded
pages, cache limits and data-generation fences. Visit metadata records cursors,
selected IDs, expanded IDs and semantic reading anchors, never source bodies,
DOM nodes, worker responses or media grants. Native windows remain 25 messages;
other list responses remain bounded at 50. Domain invalidation and unavailable
records outrank restoration. Navigation never reverses committed read or favorite
choices, and inactive views release media through the existing owner.

Inbox keeps its adjacent list tied to its held origin while separate reader
visits own their native windows and pixel positions. Lightweight origin IDs and
scope markers preserve the list through successive record selections; eviction
invalidates those aliases. Close dismisses the current reader while retaining
the list page, and Back retraces prior record selections.

Ask keeps its sole session/action controller. Its visit adapter retains unsent
draft revisions and an answer/block anchor with viewport offset. Returning never
sends, regenerates, stops or replays branch mutations. A delayed first-send
acknowledgement canonicalizes only its still-held originating visit and clears
only the matching draft revision, without moving the current screen. Newer drafts
and discarded origins are protected.

## App-bar controls and keyboard

The TopBar keeps Back and Forward in 32px square Ghost buttons with 4px of space between them, before the search bar. Coarse pointers get targets of at least 44px square. The sidebar header, the collapsed rail and the compact navigation sheet show no chevrons. The chevrons stay in the same place when the left navigation is wide, collapsed or in the sheet.

The TopBar remains 64px high. Its compact navigation toggle comes before Back and Forward. The top bar keeps its query field on Search. Accessible names and tooltips identify available destinations and shortcuts.

⌘← and ⌘→ invoke the same traversal as the controls. The listener respects
editable fields/ancestors, composition, repeat, prevented events, other modifiers
and active menus, dialogs, sheets or image viewers even if focus sits elsewhere.
Tab controls continue to use ordinary arrows without consuming modified arrows.

Evidence and validation status live in the validation record.

## Launch location (complete-uat-ws10-navigation-recovery)

When a window reopens People from Review or Attention rules, it starts on All contacts.
An explicit **Review matches** action still opens the selected Contact's group. Back and Forward keep their tab.

The trail is still window memory, but REV-23 adds one persisted value: the main window's last location and the mode the
run showed. Main records the route as the window navigates and loads it at the next window opening once the reader
confirms it is still available, else the home route, Priorities; the restored page is a fresh trail root. The document's first visit is
read-neutral (`lib/launchEntry.ts`): its first opening marks nothing on display until the user acts, and the entry ends
when the trail leaves that visit or another opening is made. See the change's design (D1–D7) for ownership and the
crash and deletion rules.
