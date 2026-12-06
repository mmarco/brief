# Brief design pages: capability inventory

The renderer adapts five page presentations from the available Brief design
reference. They use the existing read-only sources, local Search, Contacts and
explicit Ask lifecycle. The grouped Inbox adds bounded read IPC and mail history
indexes, without source writes or automatic model calls. The implementation and measured
checks are tracked in validation evidence.

Current sidebar navigation shows Priorities, Inbox, People and Content above a
Brief/Chat switch, with Settings and Debug below. Brief reopens app-wide saved
Ask sessions; Chat reads imported provider conversations. Ask has no separate
sidebar entry, but its routes and contextual entry points remain active; the
Topics placeholder is hidden. The Brief brand opens Priorities, the home route. Full-page Search
uses the same input font, icon,
placeholder and surface treatment as top-bar Search. In Gmail, Apple Mail,
iMessage, WhatsApp and Slack readers, each receiver role shows a comma-separated list
clamped to two lines, with Show more when needed. The full Content title sticks
directly below top-bar Search; the embedded Inbox/Ask title leads its reader
header above subordinate source facts.

| Presentation and route | Real behavior | Explicitly unavailable in this change |
| --- | --- | --- |
| Inbox (`/inbox`) | Inbox, Unread, Threads, Starred and Drafts & Sent share the remembered source/account choice and native bounded grouping. Functional source/Brief stars remain available on rows and the Inbox reader; S toggles the Brief star. All/Unread totals count messages; page controls count conversations. The reader leads with its subject/channel title and has no Previous/Next/Latest row or header read toggle. Only the selected email body initially expands; other headers have independent disclosure and exact-message unread. Slack/iMessage native replies expand independently; WhatsApp retains quotes. Automatic read applies only to the selected visible qualifying message; U toggles that selected record. Chat Reply prepares its existing local draft. Blue filename buttons delegate existing verified file actions. Retained, partial, denied and pending-deletion states remain truthful. Closing restores the selected group. | Per-message placeholder stars, Apple Mail and Outlook compose and per-message menu management actions are explicitly unavailable placeholders under redesign-source-readers. Gmail Reply, Reply all, Forward, New message and Edit draft write Gmail drafts and send them (add-gmail-compose; docs/sources/gmail.md). No other provider send, archive/flag mutation, automatic summary, relevance sort or scheduling is added. |
| Priorities (`/`, also the catch-all) | The home page (add-inbox-priorities; [Priorities](../priorities.md)). 4 quadrants (Urgent and important, Important and not urgent, Urgent and not important, Neither) in 2 rows of 2, stacked at 900px and under. The user adds, edits and removes free-text priorities (1 to 200 characters, at most 20), drags a line by its handle or moves it with the keyboard to another place or quadrant, with live-region announcements, and sets a Today mark per line. Clear today's focus shows while a mark is set. The new-day band offers Keep and Reset. One status line under the title gives the priority matcher's state, with a link to Settings › Ask where the user repairs it. Opening the page makes no model request and starts no matching run; matching runs in main only with an LLM API key saved in Settings and its switch on. | Tasks, time blocks, capacity estimates, a week view, a calendar grid, separate lists per context and a hand correction of a match. The Today calendar page is removed; calendar events stay in Content, Search, Ask and a Contact's Next event. |
| People List (`/contacts`) | Manuscript list with actual People/Services/All totals, alphabetical pages of at most 50 Contacts with Previous and Next, and list→detail→Back filter/page/focus restoration. Source-card links still open the consolidated Contact. The user's groups (add-contact-management): group scope tabs, By group / A–Z, relationship lines and group pills, a Groups rail, New contact, and links to Groups and priority (`/contacts/groups`) and Identities (`/contacts/identities`). The dek counts people and services. | Dedicated list search, favorites, graph, health, Timeline, Topics, levels ordering Inbox and Search, needs-attention sort, next-interaction and cooling insights. They are absent (polish-manuscript-red-screens): no line, placeholder control, column, rail section or Ask box, and no invented people or counts. |
| People detail (`/contact/:id`) | Header with real consolidated Contact identity; one conversation across every source ([design](contact-conversation.md)): chat order opened at the newest, who sent what, per-kind bubbles, email cards and event strips, truncated text with Show more, local photo thumbnails and media tiles, source chips, Load older and Back to the same record. A meta line under the header names relationship, kind, main identifier, item count and last interaction. The rail shows Ask about the Contact (linked saved Ask sessions, focused on the Contact but reading every source) by default, and Contact details after Edit (Name in Brief, Relationship, Groups, Needs your attention, the identity corrections: split/merge/undo, person/service, Attach and Detach, Reset/Hide/Delete contact). A reply box under the conversation writes through the existing Slack, WhatsApp, Messages and mail composers (add-contact-ask-and-reply, D144–D150). | Slack conversation creation, WhatsApp group creation and mail thread replies from the box. Automatic relationship summary, favorites, search within one Contact, obligations, Topics, inferred role/location, response latency and next-meeting insight (their regions were removed from this page). Missing photo/name uses the existing fallback, not a fabricated attribute. |
| Person + Topic (`/ask`, `/ask/:chatId`) | Ordinary saved Ask messages, tool activity, Stop/regenerate/branch controls and explicit Send using the Settings-selected backend. The thread scrolls above a pinned follow-up box (Enter sends, Shift+Enter new line, Stop while answering) that names the backend and where records go. A chat reached from Search (`?q=`) keeps the Search \| Ask toggle. A scope line names the records read, the backend and the time. Its Sources rail pages actual frozen copies on the displayed chat branch, numbered like the citations, each with a quoted line and where it lived when frozen. | A Topic entity or filter, task rail and answer text synthesized before Send. The title describes a presentation, not a narrower search scope. |
| Person + Files | Not built. The legacy Files view was removed (polish-manuscript-red-screens); an address carrying `view=files` opens the one Ask layout. | Attachment-content extraction/search, ranked file candidates and file version chains. |

`/search` and the top-bar dropdown also show online Google Drive matches as
Content rows when a Drive account is connected (search-ask-together, D111).
After a 300 ms pause, the query goes to Google, which may match text inside
files without sending Brief an excerpt; such a row says "Matched inside the
file · no preview", and one line says Drive matches come from Google. Local
Search and Ask index only Drive file metadata; no file is downloaded. An
online-only match is resolved to a Content metadata record before opening it.
Content requests a short-lived first slide, first tab or thumbnail only when
the user opens a file detail, and offers Open in Google Drive for the full file.

Slack's initial source release (add-slack-source) added no separate conversation
presentation. Its messages appear in Inbox (DMs, group DMs, starred
conversations, direct mentions, and VIPs and followed
threads outside muted conversations; D118), in Content with their own reader
(`SlackDetailView`: the conversation, the sender, the Markdown body, the
edited mark, reactions, files with their actions, thread context, and Open in
Slack through the external-link rule), under Search's Messages tab with places
such as "Slack › #design", and in a Contact's conversation. Unavailable: sending,
reacting or marking read in Slack, and Huddles, Canvases, Lists and Workflows. Option C adds a
read-only Slack conversation browser and Chat navigation; Direct Messages
shows the 15 newest held direct/group conversations across selected sources
and accounts, while Channels pages separately. The Settings brand page adds
the sign-in dialog, the channel picker and Free up space
([design](slack-source-storage.md)).

Every Content row is two lines: the title (a message's sender, or You) and an
excerpt, then source › where the record lives (DM, group, mailbox, calendar,
folder, vault or Drive location) · people · date (D110). The top-bar Search
control stays local text search: Enter opens `/search` and never asks (D108).
Search submits an Ask question only when the user chooses Ask on the Search
page's Search | Ask toggle or presses ⌘↵ in the dropdown (D109); the chat
keeps the toggle and its follow-up box. The Search page has source tabs (All,
Mail, Messages, Calendar, Notes, Drive) for the sources Brief holds: a tab
searches again limited to its sources, keeps itself in the address and shows
its keyword-match count (D112, D113). Matched People are cards on the page and
chips in the dropdown (D114). Search applies no structured person, Topic, file
or context filter. The AppShell sidebar has one People entry for consolidated Contacts;
Apple and Google cards are Content tabs. It also retains Settings, Debug and
saved Ask sessions under Brief.

## Data and interaction boundaries

- Content uses `useInspectedList` for its source pages; Inbox uses it for
  source/account summaries and coverage. `useInboxConversationPages` owns
  grouped pages and `InboxConversationReader` owns the exact target and bounded
  email/chat history. Full-page Content retains `useInspectedContent` and
  `InspectedContentReader`; expanded Inbox mail uses that detail reader only
  for the selected header. Inbox's guarded legacy read links a moved or sent
  item to its Content detail. Opening a row never changes a provider's read,
  archive or flag state; Brief marks only a displayed qualifying target in its
  own read state (`record_read_state`).
- All Markdown body readers share the React Markdown + GFM viewer: live
  Content and embedded Inbox, frozen saved-source pages and Ask as accumulated
  text arrives or replays. Titles, metadata, tool JSON and typed questions keep
  their existing presentation. The source rail extracts readable previews from
  the same grammar before shortening. Code, tables and disabled task lists are
  supported; HTML/images never mount and links require explicit HTTPS activation
  through existing IPC. Validated citations keep their separate saved-copy
  routes. Formatting does not fetch sources, alter saved bytes or send a question.
  See Markdown acceptance.
- Ask drafts from Inbox and Contacts only fill a composer. Explicit Send enters
  the existing saved-chat lifecycle; Stop, regeneration, branches, stream/tool
  state and errors belong to that same session. Switching topic/files views
  changes the presentation only. The Sources rail pages five actual frozen
  copies at a time on the displayed chat branch; it never fetches live records
  to populate the rail. A saved source page shows the frozen copy the model
  saw on that branch. Live attachment
  metadata and actions belong to the current Content reader, never to that
  frozen copy.
- An unavailable section explains the missing capability and has no domain
  command. Source-specific coverage is not flattened into a false global
  status. The design context control does not filter: personal, work and
  ambiguous records remain visible and follow the existing Ask backend rule.
- Automatic Briefs and the old Topic/Group domain were retired. The design
  labels are frontend presentation language only. Their backend prerequisites
  are listed in TODOS.

## Reference and validation limit

The later complete archive was pinned by hash and contains all five in-scope
root pages and their assets; Person + Files remains deferred. P0 captured the
reference at 1440×900. P3 compared Inbox with live Chrome navigation and an
owned real-data app copy; P4 did the same for Today and captured a populated
historical replay of two actual imported calendar events. P5 compared People
List and Details with Chrome navigation and a disposable copy of the owned
snapshot. P6 completed Topic presentation and P7 compared all five pages in
one real-data traversal; intentional capability and data differences are
recorded rather than filled with prototype samples. See
`p0-evidence.md`
`p3-evidence.md`
`p4-evidence.md`
`p5-evidence.md`,
`p6-evidence.md`
and `p7-evidence.md`.
