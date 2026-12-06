# Assistant beside Search

## Context

[The reference inventory](references/README.md) maps each screenshot to its live Subframe composition, fixture state and comparison regions. Frames 1 → 2a → 2b show one email across three interactions. Frames 4a → 4b → 5 show the same Slack original in Thread and channel views. The reader and Assistant remain independently usable throughout.

The current Ask page combines session loading, turns, composer, saved sessions and source inspection. The Inbox reader already has separate owners for the native discussion, reply targeting, draft saving and delivery. The implementation changes where those owners render. It must retain their identity when widths, dock mode or the selected host change.

## Goals / Non-Goals

Match all six pinned desktop states, support real keyboard and pointer workflows, and preserve existing saved sessions, drafts, navigation and delivery guarantees. The selected canvas contains no meeting composition. Meeting-aware prompts get functional coverage; only the six exported states get a numerical visual score. Preserve direct Ask routes, Contact Ask, backend configuration, app navigation and native provider capability differences. The floating variant and the reverted fixed-position selected button are excluded.

## Decisions

### Shell owns placement and dock visibility

Place Assistant after Search in `TopBar`. In `AppShell`, reserve a shared grid track for the header and right pane. At the reference viewport the sidebar is 256 CSS px, the list 444, and the top bar 64 high. The closed reader has 740 px. The open dock takes 336 px from the reader, leaving 404. The top bar’s expanded Assistant header uses the same background and left border as the dock. Use local Manuscript tokens, typography, square corners and bundled icons. Inspect the linked Subframe source for finer measurements. The shell grid avoids both overlaying reply controls and shrinking the Inbox list on every open.

Give scrollable children a usable minimum size and separate overflow ownership. At narrower sizes use Brief’s existing compact presentation and focus-return conventions. Preserve the reader anchor when text reflows. Verify dark appearance, rail collapse, compact width and 200% zoom as behavior and accessibility cases.

### One Ask session, two presentation paths

Extract reusable conversation content from `pages/AskPage.tsx` with `useAskSession`, `AskComposer`, `AskTurns`, readiness and source-reading controls. Keep one active stream subscription for a displayed session. The dock is window-scoped and keyed independently of the host pathname. Closing hides it while its active answer and unsent question survive. Its internal History/Back switches presentation. Keep the existing routed workspace for explicit Search-to-Ask, deep links and full source inspection. If both paths identify the same chat, transfer presentation or focus the existing owner. Prevent duplicate subscriptions, replay and parallel interactive composers for that session.

Use a chat ID or unsaved draft slot, branch, mode, question, context IDs and per-mode scroll anchor. Saving a first turn promotes that draft to its durable chat ID. Reopen the most recently active chat in the window; when none is active, resume the most recent available saved chat on ordinary open. A genuine first use and explicit New chat start empty. Preserve pending unsent work under its current session or draft slot when creating another. A saved chat that disappeared produces an available-history or new-chat state. History reuses the saved-session repository, cursor, visibility rules and Contact linkage behind `ChatsColumn`; implement bounded local search across pages if the existing list lacks it. Keep a single row per chat with its title and time. Keep status, delete and errors reachable without adding a heading. The top-bar button, History, Back and X are presentation actions, never implicit Ask requests. Existing explicitly submitting Search shortcuts retain their established behavior.

### Suggestions and record context enter through the Ask draft

Select suggestions locally from the route kind and held selection. Use the two questions in 2a for the fixture. On a meeting use agenda, decision or follow-up suggestions only when the held material supports them. Picking a suggestion prepares editable text. On an unrecognized screen use a general prompt or omit suggestions. Avoid a model round trip to populate the empty state.

Use the owned accessible popover with the composer’s + as its anchor. Keep it out of normal flow, collision-constrained to the viewport, and return focus on dismissal. Search existing local records via the read-only reader catalog; support at least an email, meeting and note as shown in 2b. Debounce and fence stale search results. Add chips by stable stored identity, deduplicate and preserve order. A chip’s X removes only that item. Prompt selection, editing and opening a picker produce no source mutations.

Pass typed record references with the user’s explicit question through the shared IPC contract. Main resolves and rechecks account, generation, held state and evidence lifecycle before building the turn with the existing Ask prompt/evidence owners. Use bounded excerpts, existing provenance/citations and purge handling. Treat record bodies as inert evidence. Scope is additive to Ask, never an account-mode filter, backend selector or grant. Snapshot the selected identities per turn. Preserve older sessions that lack this field and remove inaccessible source material under existing purge rules. Use existing versioned storage where possible. If new persisted state is required, add a forward migration and an upgrade fixture with an old chat.

### Reply layouts use existing writers

| Reader state | Render and preserve |
| --- | --- |
| Email at rest | Render three separate outlined actions in order immediately below the selected message’s sign-off. Keep the row with its message through reflow. Send the exact stored target and selected mode to `MailReplyBox`. The Gmail source action belongs in the header and uses Brief’s existing validated open-in-source path. |
| Short and long email draft | Render the scoped form inline with its To and Subject lines, close X, body, action row, real draft status and Send. Measure available space from the editor’s top to the reader’s bottom, reserving space for envelope and footer. Grow and shrink the editable body on type, paste, undo, window resize and dock toggle. Only after reaching the limit should the body scroll. For a long message, scroll its actions/editor into view while keeping the header reachable. Preserve target-specific drafts, full addressing, staged attachments, failure, Undo and uncertain-send recovery. “Write for me” prepares an editable Ask draft with the selected message as context and leaves the email text intact. |
| Channel | In `InboxChatReader`, render the channel header, held original, clickable reply summary and the existing conversation composer at the reader bottom. Use the light footer treatment for supported actions, a channel-specific accessible name and the source’s actual send readiness. |
| Thread | On summary or Reply, replace the channel’s contents in that reader column with the shared `SlackThreadPane`. Render Back and channel name, parent once, count, replies and the canonical-parent composer. Restore the channel’s position and originating control on Back. Channel and thread drafts have distinct targets. There is no broadcast checkbox or channel flag. |
| Other chat sources | Reuse their own composer controls and supported actions. WhatsApp keeps quotes, iMessage retains its native handoff, and unavailable sources retain explanations and the existing local-draft rules. |

Scope style variants through `InboxConversationReader`, `ReaderReplyBox`, `ReaderReplyTray` and the shared composer presentations. Use `ConversationComposer` and `ChatComposer` for drafting and sends. Avoid mounting a second hidden writer to preserve text. Keep unsupported commands out of menus, including providers’ unavailable attachments, and keep disabled Send tied to actual validation. Use the scoped Inbox icon treatment for chat Send. Do not reproduce a decorative dropdown as an enabled command without a supported action.

### Prove visual agreement separately from interaction correctness

Use [the capture and scoring contract](references/README.md). Generate actual images from the normal Electron entry points with an isolated synthetic profile. Check each reference digest before comparing it. Use fixture content and fonts to fix mismatches at their source. Do not add product seed data or a reference-only rendering path. Also assert pane bounds and containment, header alignment, button order, draft target, height growth, scroll ownership, popup anchoring and keyboard focus. A screenshot cannot prove which recipient receives a reply.

## Risks / Trade-offs

- Different font files, rasterizers or loaded assets can dominate a small control region. Pin the test environment and capture scale before tuning CSS. Compare native-size crops and publish measured exceptions alongside the result.
- A shared reader change can unintentionally alter Contact or archived Ask evidence. Pass an explicit Inbox presentation through existing owners and run their existing tests against both presentations.
- Rapid host changes, Save completion during dismissal and delayed Ask responses can retarget the wrong draft. Keep stable session/draft keys and source/account/generation fences. Exercise delayed results, saved branches and interrupted sends.
- The thread checkbox omission is intentional. The original pixels still count. The mock’s generic icons also yield to real source capabilities. Neither exception waives the per-region threshold.

## Migration Plan

Introduce the shared dock session and scoped Inbox presentations behind the ordinary entry points as one integrated change. Keep existing links and saved work readable from the first launch after upgrade. Reconcile overlapping work in `streamline-left-navigation` and `unify-email-compose` against the integration branch before editing their owners. A UI rollback restores presentation through source control and keeps new persisted fields readable under the project’s version rules. Never down-migrate a profile.

Desktop rail width belongs to the current window session. The People list retains its saved preference. Anchor the separate sender button to the clipped name text inside the row. Preserve the source logo, recipient prefix and count as ordinary row content. Expand the rail explicitly before capturing the approved wide-sidebar reference frames.
