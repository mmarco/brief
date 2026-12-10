# A Contact's page as one conversation

The six visual references for the Contact, Chat and Inbox timeline states are on the
Contact page canvas.
Capabilities: `contact-conversation`, `contact-ask`, `contact-reply`, and
changes to `paged-lists`, `content-media`, `manuscript-design-system` and
`ask-chats`.

## What the page is

- **Header:** a 48px round avatar and the Display name. Favorite, Edit and
  More sit beside the name. Below them, one meta line lists the known
  relationship, organization and last interaction. For an unnamed Contact, it
  starts with “No name yet” and includes the number of suggestions when known.
  The destination row owns Back. Contact details holds the groups.
- **Source tabs and timeline.** All and one tab per source with eligible
  records appear directly below the header. The timeline has a name for
  accessibility. Its date separators and provenance links identify each source
  conversation and can open the held record there.
- **Chat message actions.** On desktop, actions share the sender line. Messages without a visible heading place actions beside their first content line. Each message keeps its own actions. A pointer click does not keep them visible after the pointer leaves. Keyboard focus on a control and an open menu keep the actions available.
  Desktop controls use 14 px icons in 24 px square buttons. Touch controls retain 44 px targets.
- **Next event:** shows the nearest eligible event from stored Apple Calendar
  and Google Calendar records above Ask. A new visit starts with the event title
  and time. Hover keeps the row at rest. Activate the disclosure to expand the
  details. Brief remembers the choice for the visit. Use Load more upcoming events to open up to 50 events at a time. Each
  event opens in its Content reader. If a refresh fails, the last loaded events
  stay available with Retry.
- **Reply box** (D148), pinned below the conversation: a channel picker and
  the chosen channel's existing composer. A Contact with no channel Brief can
  write to shows no box.
- **Rail.** The timeline and rail take 60% and 40% of the desktop content area
  beside navigation. **Ask about <first name>** (D145–D147)
  by default: the Contact's latest linked saved Ask session and the Ask
  question box. **Contact details** (D149) after Edit, until Done: Profile
  (Name in Brief, Relationship), Groups, Needs your attention, Identities
  (with Person or Service, corrections, Attach identity… and Merge with…) and
  a footer (Delete contact…, or Reset details… and Hide from People). At
  narrow widths the Ask rail follows the conversation and reply box. A Slack
  or email Thread fills the rail on desktop and the content area at narrow widths.

In Identities, Slack handle rows lead with their own supplied
name in Body-line/Ink. The complete stored value follows as "Slack ID" in
Small/Muted, selectable and wrapping within the rail. Without a supplied name,
the ID leads and "Name not supplied" follows; another identity's name is never
borrowed. Duplicate names across workspaces remain separate rows, and each
correction button describes its own name and full ID and targets the original
identity key. Source badges, item counts and merge reasons remain alongside
the identity. Other identity kinds and profile cards keep their presentation.

## Decisions

### D105 — Contact history is a virtualized conversation

The Contact page reads exchanges between the user and the Contact. Mail needs
a held sender and a held To, Cc or Bcc role for the other person. Chat needs
held participation in the exact account and conversation and one of the two
senders. Apply that scope before counts, pagination, specific record reads and
thread history. An unresolved shared identity supplies no evidence for the
exchange.

- **Order.** Oldest at the top, newest at the bottom, grouped by day in the
  Mac's zone (an all-day record by its own date), opened at the newest.
  Undated records sit at the oldest end, so the newest record always stays
  at the bottom of the conversation.
- **Loading.** `listContactInteractions` keeps its newest-first keyset query
  and 50-row pages. `useConversationPages` gathers the pages and renders them
  reversed. "Load older" adds the next page above; nothing loads on scroll.
  One request is in flight, keyed by Contact, filter and decision; a stale
  reply is dropped.
- **This is the one exception to paged-list-views.** Contact history no
  longer shows one capped page with Previous and Next. It follows the
  AGENTS.md convention for lists over 50 items instead: `react-virtuoso`, with
  `firstItemIndex` so a prepend never moves what is on screen. The anchor is
  the oldest record shown, not the first entry, because a day separator can
  stay first when older records of the same day join above it. The index is
  worked out while rendering, never in an effect, so the list never sees the
  longer data with the old index for a frame.
- **Pinned to the newest.** Rows grow after the first layout (thumbnails,
  Markdown), so while the view is at the bottom it follows each height change
  to stay there. Only the user's own scrolling unpins it, and reaching the
  bottom pins it again. A restored record (Back) opens unpinned.
- **Back.** A position store per history entry keeps how many pages were
  loaded, the filter, the opened record and how far below the top of the
  conversation it sat. Back reads that many pages from the newest, puts the
  record back at that offset and returns focus to it. Focus is re-applied until it holds for a few frames, because
  the list replaces row nodes while the scroll settles. A fresh visit,
  another Contact, a filter change or a Contact decision opens at the newest.
- **Source changes.** The history is re-read from the newest record down to
  the oldest one shown, following each page's fresh cursor: saved cursors are
  never reused, because newer records shift every page boundary and a stale
  cursor would skip the records between. New records join at the bottom
  (with "New messages" when the user has scrolled up), and a record no longer
  stored is marked where it was.
- **What each row carries.** The reader worker adds, per row
  (`src/db/contactConversation.ts`, the one owner of the sender rule):
  - **the sender.** iMessage and WhatsApp use `metadata.direction`, because an
    outgoing imsg row's sender party is unreliable; mail uses its sender party;
    events, notes and cards have none;
  - **party names**, from the Contact association;
  - **an excerpt**, the first 2,000 characters of the retrieval body;
  - **chat facts and event facts**;
  - **the attachment facts** from `sourceAttachments.ts`.

  The excerpt is the link-trimmed retrieval text (`linkTrim.ts`); "Open"
  shows the live record with its real links. "Show more" on a cut-off
  excerpt reads the whole text once (`getContactInteractionText`, a reader
  read that answers only for an eligible record of that Contact's history)
  and shows it in place; only a record no longer there falls back to Open.
- **Source filter.** It is carried in a versioned cursor (`_cursor.ts`,
  scoped to the Contact and its sources); a cursor from another filter is
  refused. `contactSourceCounts` counts per source with the same eligibility
  as the item count.

### D106 — Conversation thumbnails use list-scoped preview leases

The one exception to "lists never authorize media".

- **Grants.** `contactMediaPreviews` leases up to 20 records in view (only
  rows with local images), one thumbnail-purpose grant each, listing at most
  four images.
- **Stills.** The renderer prepares each image as a still, at most 320 px on
  its longest edge, through `MediaPipeline`'s `thumbnail` representation. It
  runs in its own low-priority queue behind any reader selection.
- **Limits.** A thumbnail grant never serves an original, never opens a PDF
  and never acquires, downloads or fetches: on-demand and not-downloaded
  media show a tile that says opening the record fetches it.
- **Release.** Rows that leave the view release their grant and cancel their
  preparation; leaving the page releases everything.

### D107 — The message box is a placeholder (reversed)

**Returned with add-contact-ask-and-reply** as the reply box (D148), which
writes only through the existing composers and writers; the placeholder
behaviour below is history.

**Reversed 2026-10-08 by polish-manuscript-red-screens.** Unbuilt features
are absent (docs/DESIGN.md "Unbuilt features"): the message box, its in-memory
drafts and its only read, `brief:getContactReplyChannels`
(`contactReplyChannels.ts`), were deleted. Sending returns with its own spec
(TODOS.md, "Contact page follow-ons"). The Apple Mail own address below stays:
it is still one of the user's own addresses. What follows is the decision as
it stood.

- **Reply via.** The selector lists iMessage and WhatsApp by phone, Gmail
  and Apple Mail by email (`contactReplyChannels.ts`), for accounts that are
  connected or kept after Disconnect. It opens on the source either person
  used last; for a group member neither wrote to, on the source of the newest
  record with them. Mail adds From (the user's addresses on that source), Cc and
  "Re:" the newest thread's subject.
- **Send and Attach** (Enter too) show "Sending from Brief isn't available
  yet. Your draft is kept." and call nothing.
- **Drafts** live in a renderer module map per Contact, never cross IPC and
  never reach disk; a relaunch clears them.
- **Sending** needs per-channel write paths and is a separate change
  (TODOS.md, "Contact page follow-ons").
- **Apple Mail From.** Apple Mail keys an account by UUID only. Each check
  reads the account's own address from the macOS Accounts database beside the
  Mail store, read-only and limited to the account rows and two properties
  (`IdentityEmailAddress`, `SendingAccountIdentifier`), and keeps it in
  `apple_mail_accounts.own_address` (migration 050). Without one, From shows
  the account label.
- **That address is the user.** It joins the own-address set
  (`ownAddresses.ts`), so it is self in every source and never a Contact, and
  settling the set re-derives the Contacts of records that mention it, with no
  re-import. Unlike a Google address, its domain is not a work domain (an
  iCloud custom domain is personal), so classification takes it as `personal`.

### D144 — The rail choice belongs to the visit

- A fresh visit opens on Ask. Edit opens Contact details. Done returns to the
  preceding pane. A Slack or email action opens Thread for that Contact and
  record. Close or Escape restores the prior pane and returns focus to the
  timeline.
- Ask and Next event stay mounted while Thread is open. They are hidden and
  inert. The Ask stream, unsent question, reading position and event disclosure
  survive a switch. Back and Forward restore the visit's pane and timeline.

### D145 — Ask in the pane is Ask, not a fork

- **One controller.** `useAskSession` takes `{ chatId, slot, contactId,
  onCreated }`. Ask's page passes nothing and behaves as before (its route
  chat, slot `'ask'`). With `onCreated` the hook is embedded: a first send
  sends `contactId`, never renames the visit to `/ask/:chatId` and never
  navigates; it calls `onCreated` only while the same slot and Contact are
  still shown. A slot change starts a new session epoch, so a late send from
  another Contact's pane neither frees nor fails the new one; main still
  holds the link, and the pane picks the chat up on its next read.
- **Shared parts** moved out of `AskPage.tsx` into `components/ask/`:
  `AskComposer` (the form, its caption and key-missing guidance), `AskTurns`
  (the turn loop) and `citationMaps.ts`. `AnswerMessage` adds one read line
  per answer, "Read 4 Gmail messages · 1 Slack message"
  (`lib/askReadSummary.ts`, from the answer's own saved copies; labels are
  `SOURCE_DESCRIPTORS` display names, nouns come from the descriptor), on
  both hosts.
- **The pane** (`components/contact-ask/ContactAskPane.tsx`):
  - its slot is `contact-ask:<the id the visit opened with>`, so a merge
    redirect within the visit keeps the unsent question and the shown chat;
  - it reads `contactAskChats` on open and on chats-changed (background
    lane) and shows the newest linked chat, until New question asks for a
    fresh one; the shown chat is kept in the visit store for Back;
  - Open in Ask links to `/ask/:chatId`; a citation opens `AskThreadPane` in
    place of the turns, and Close restores their scroll and focus;
  - while the Contact's data loads or a decision is pending, Send waits
    with a status line and sends only on a further Enter.
- The heading uses the first word of a known name, else the whole title.

### D146 — Chats link to a Contact through a table that follows redirects

- **Migration 087** adds `chat_contact_links` (`chat_id` cascading from
  `chats`, the raw `contact_id`, `linked_at`) and `contact_reply_channels`
  (D148). It only adds tables; an upgraded profile has no links.
- **Writing.** `askSend` accepts `contactId` only on a new chat (refused
  beside a `chatId`), after the unconfigured-backend refusal and the context
  read. `createChatWithFirstTurn` inserts the link, with the resolved id, in
  its transaction, so a refused or failed send leaves no chat and no link.
- **Following the Contact.** Reads walk `contact_id_redirects` back from the
  current id (`linkedContactHoldersSql`), so a merge or a split needs no
  write. Delete contact removes the links of that Contact and of every id
  redirecting to it, in its own transaction; the chats stay. Reset details
  keeps them. Deleting a chat cascades its link.
- **Reads** (reader worker, `contactReads`): `contactAskChats` returns up to
  20 linked chats, newest activity first. `listChats` adds `contactId` and
  `contactName`, which the Brief rail shows as a muted second line.

### D147 — The Contact focus is resolved at run time, never stored

- For a question without an explicit @Contact, `prepareRun` reads the chat's link (`contactFocusOf`: the resolved
  Contact's display name and its email, phone and handle identities) and
  `contactFocusText` renders one `<contact_focus>` data block: one JSON line,
  identities sorted, `<` escaped like the context snapshot.
- When the current question selects an @Contact, Ask supplies the selected ID and readable name and skips this focus. Otherwise, `buildAskTranscript` puts the focus ahead of every user turn of the chat,
  replays included. It is byte-stable for an unchanged Contact, so the
  prompt cache holds, and a rename reaches later questions only.
- Nothing about the Contact is written to `chat_messages.question` or
  `context_snapshot`. `ASK_TOOL_RULES` says the focus is data, names who the
  question is about and does not limit the tools.
- The read runs on main's thread: one indexed read of one Contact's
  identities. `gstack-shortcut(dec-contact-focus-on-main)` (TODOS.md).

### D148 — The reply box mounts the existing composers

An empty chat composer has a compact frame. Focus inside the reply box expands
the same field and shows the channel's controls. A draft, preview, composition
or pending operation keeps the frame expanded. The channel picker and Send
stay in reach in both states. Mail keeps its explicit start and resume controls.

- **`contactReplyChannels(contactId)`** (`src/db/contacts/contactReplyChannels.ts`,
  a forwarded reader read) lists one entry per `{source, accountId}` for
  connected accounts only (enabled, not being deleted or disconnected; a
  kept account has no session or grant to send with):
  - **Slack:** the held `im` conversation whose `dm_user_id` is one of the
    Contact's Slack handles, else none. The label is `@` and the display
    name, then the real name, a non-canonical handle, the DM's name, the
    user id (the stored handle is the canonical `slack:<team>:<user>`).
  - **WhatsApp and Messages:** the held direct chat whose only member other
    than the user is one of the Contact's addresses, found in one indexed
    statement per account; an address in two such chats gets none. It also
    matches a legacy 8-digit Brazilian form a source still holds
    (`legacyPhoneForms`, `src/shared/node/phone.ts`). Without a chat,
    WhatsApp offers a phone and Messages an approved-recipient address: an
    email is iMessage, a phone takes its newest message's service (SMS or
    RCS read as SMS). An account whose lookup is refused mid-read lists no
    held chat there; the rest of the read stands.
  - **Mail:** one entry per enabled Gmail, Apple Mail or Outlook account
    with an email address. The renderer keeps only accounts in
    `composeAccounts`.
  - **One address per channel:** the saved choice while the Contact still
    holds it, else one with a held conversation, else the most recently used.
    Entries carry `lastUsedAt`, `chosenAt` and `draftRef` and are ordered
    chosen first, then most recently used. The busiest Contact on the real
    profile read in 10 ms cold.
- **The box** (`components/contact-reply/ContactReplyBox.tsx`, with
  `ReplyChannelPicker.tsx`) opens on the first entry and mounts only the
  chosen channel's composer, so the router consults that composer's
  leave-page guard. A switch first saves the composer's pending text
  (`flushRef`); a failed save keeps the channel and says why.
  - A held chat mounts `ConversationComposer` (moved to `components/chat/`),
    keyed on conversation and parent, so the box and Chat edit one draft.
    Slack offers no Attach files.
  - A WhatsApp phone or Messages address with no chat shows "Write to <first
    name>…"; the click calls `whatsappStartDraft` or `imessageStartDraft`
    once and keeps the draft id as `draft_ref`. Viewing the page starts no
    draft and runs no recipient check.
  - Mail mounts `MailComposer` inline. The click opens a new message with
    `to` (`ComposeTarget` `new`; main's `composeOpen` takes each entry only
    as exactly one address, else `compose-invalid-recipient`), and the
    compose id becomes `draft_ref`. A kept mail draft waits behind
    "Continue your draft to <first name>…" and resumes only on that click:
    a page view opens no compose session, so it never leases the D10 Gmail
    read hold. A gone, sent or discarded draft drops it.
  - Steps come with each channel (`ContactReplyChannel.step`, read from the
    account's own row: Slack's `session_lost_at`, the WhatsApp store's
    `link_state`), not from the coverage summaries, which cost 300–480 ms
    on a real profile. A lost Slack session shows Reconnect in Settings,
    an unlinked WhatsApp Link in Settings, and Messages asks for
    Automation on the first Send. A connector status change re-reads the
    channels in the background and takes only their steps.
- **Writes.** Choosing a channel, or a new `draft_ref`, is main's
  `setContactReplyChannel` through `writeWithoutHolding`; a dropped one is
  `clearContactReplyDraft`, which leaves `chosen_at` (the channel order)
  alone. Neither announces a Contacts change. Delete contact removes the Contact's rows. Account Delete
  removes the account's rows in `finishSourceAccountDeletion`
  (`src/db/source/sourceRetention.ts`), in the boot-retried transaction with
  the account's other rows.
- Each send keeps its source's own draft, revision, grant, permission,
  attempt, Undo and recovery rules; nothing new crosses into the backfill
  worker.

### D149 — Contact details are one pane of live fields

- `components/contacts/ContactDetailsPane.tsx` replaces `ContactDetails.tsx`
  in the order Profile, Groups, Needs your attention, Identities, footer.
- Name in Brief and Relationship are always-visible fields that save on
  Enter or blur through `updateContactProfile`; an unchanged value saves
  nothing and Escape restores the saved one. Each field re-syncs only from
  its own saved value, so saving one never clears what is typed in the other.
- Done blurs the field, waits for its save and returns to Ask only when it
  succeeds. While a decision is pending nothing writes; Done with unsaved
  text stays open and says why.
- Groups, `AttentionSetting` and `ContactIdentities` are reused; Person or
  Service is a `ui/segmented.tsx` control. A staged form with one Save was
  rejected: it would change every section's save, failure and hold rules.

### D150 — The header and bubbles change only in styling

- The header has an 88px desktop minimum and grows when the name or actions
  wrap. Edit has `aria-pressed` and names the review mark for an unnamed Contact.
- More opens the existing Attach and Merge controls and the existing Reset,
  Delete and Hide flows. Contact details also offers these actions. Open the
  menu to see which actions are available for the Contact.
- One Primary per region: Send in the reply box, the Ask button in the pane.
  The channel picker is secondary.

## Kept as they were

- WhatsApp tombstones stay out of Contact history (D89); the canvas's
  "Message deleted" bubble is not shown.
- The conversation itself (D105) and its thumbnails (D106) are unchanged by
  add-contact-ask-and-reply. What can leave the device changes only through
  Ask (the question, its records and the Contact focus, to the backend the
  user chose) and an explicit Send through an existing writer. No MCP tool
  changes (`listContactInteractions` is not a tool).

## Per-message chat actions

Each Slack/iMessage/WhatsApp record owns the shared Reply, blue Mark unread and
Show more toolbar, even within a shared-avatar/footer run. The menu initially
contains Open record. Its action slot stays above the bubble, visible on hover,
keyboard focus, open menu and compact/coarse-pointer layouts. Existing source
footers, grouping, body expansion and verified thumbnail grants remain intact.
Mail, calendar, note and profile-card rows keep their existing record links.

Reply and Open record remember the exact record through the existing Contact
position callback, so Back restores the source filter, loaded history, anchor
and focus. Reply validates the live source/account target only on activation;
Slack/iMessage retain their canonical discussion parent and WhatsApp opens its
ordinary composer without inventing a quote; Reply itself never sends. The
page's reply box (D148) shares the chat's one draft with that composer. Mark unread changes only that held record locally through the
existing Chat mutation owner; it changes no Contact association or projection.
