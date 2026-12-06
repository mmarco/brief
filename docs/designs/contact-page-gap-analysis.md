# Contact page: design gap analysis

Status: analysis, 2026-10-24. Not a spec. Input for an `opsx:propose` change; nothing here is approved for
implementation until the owner decisions in §5 are made and the change exists.

Compares the Contact page mockups in the design folder with the page as implemented at `852da322`
(`/contact/:id`, `src/renderer/src/pages/ContactPage.tsx`). It sorts every visible difference into what can be
built now, what needs new data or behaviour, and what conflicts with a recorded product decision.

## 1. References

Primary (the Contact page itself):

| ID | Mockup | URL |
| --- | --- | --- |
| M1 | "Eleanor Vance": light page; left profile column (photo, name, role, company, three actions, Mutual topics, Contact info); right Timeline / Files / Meetings tabs over a vertical timeline | private design reference |
| M2 | "Anna Lindqvist" (right half of the dark-framed image): same layout plus a person-scoped Ask bar, a Contact Synthesis block with citations, tab counts, "Earlier this month" grouping. The left half is a meeting-prep card (M3). The floating "Manuscript" Material/Pace/Ornament panel is design-tool chrome, not product | private design reference |

Secondary (inform details of the page; the screens themselves are out of scope here):

| ID | Mockup | What it informs |
| --- | --- | --- |
| M3 | "1:1 with Anna L." meeting card (left of M2) | "Open between you", "You owe a reply", active topics: obligations |
| M4 | Gmail reader "Re: Q3 pricing — your call" | Sender line "VP Product · To you & Tomás P." on an email item |
| M5 | Outlook chips (Jamie Kelley To/Cc) and message rows with round photos and presence badges | Photos and presence on people |
| M6 | Headshot portraits | Contact photos instead of monograms |
| M7 | Source logos: Gmail, Slack, WhatsApp, Messages, Outlook Mail, Outlook Calendar, Google Calendar, Teams, OneDrive, Notion | Source glyphs in the timeline gutter |
| M8 | Search synthesis "CONTACTS" rail ("Anna Lindqvist — DRIVING Q3 · OWES YOU NOTHING") | Relationship state lines |

The remaining images in the folder (Today, Topic Hub, Executive Timeline, Dossier, Knowledge Base, Inbox, sidebars)
are not Contact page references.

## 2. Rules that outrank the mockups

An implementing agent must apply these before copying anything from M1/M2:

1. **A feature Brief lacks is absent** (`docs/DESIGN.md` "Unbuilt features"; CLAUDE.md conventions). No
   placeholder control, region or "coming soon" line. A gap in §4 group C is not built as a disabled stub.
2. **No automatic summaries, no Topics.** Briefs and Topics are retired (CLAUDE.md rule 4);
   `docs/designs/brief-page-capabilities.md` lists "automatic relationship summary, … obligations, Topics, inferred
   role/location, response latency and next-meeting insight" as removed from this page. Ask runs only on an explicit
   Send.
3. **Type comes only from the six roles** in `styles/tokens.css`. M1/M2 use a condensed display serif and several
   off-scale sizes; map them to Display / Title / Body / Small / Label / Mono. `tests/designTokens.test.ts` fails on
   anything else.
4. **The conversation bubble is a signature, kept on purpose** (`docs/DESIGN.md` "Conversation Bubble (signature)",
   "Deliberate differences" 1) and its order is decided (D105, `docs/designs/contact-conversation.md`: oldest at the
   top, opened at the newest). M1/M2's card timeline with newest first reverses both: see O1.
5. **Behaviour and anything a spec covers needs an OpenSpec change** (`opsx:propose`, then `writing-plans` on
   `tasks.md`). The Contact page is covered by the `contact-conversation`, `contact-management` and
   `manuscript-design-system` specs.
6. **Avatars are square monograms in the header** and round inside the conversation (`docs/DESIGN.md` "Avatars and
   Monograms"). Photos change that rule; update DESIGN.md first.

## 3. What is implemented now

- **Header** (`ContactPage.tsx` 524–618, `styles/contact.css`): back link to People, 64px square monogram, Newsreader
  H1, then Review name (Primary, shown whenever the Contact has any email/phone/handle identifier), Favorite, Edit,
  More (Attach identity, Merge with, Reset details / Hide, or Delete). Under them, one meta line: relationship ·
  Person/Service · main identifier · N source items · last <date>; then group pills and the unknown-name notice.
- **"Everything between you"** (`components/contact-conversation/ConversationSection.tsx`, `ConversationRow.tsx`,
  `format.ts`; `lib/useConversationPages.ts`): source chips with counts (All plus each source), a virtualized
  conversation oldest→newest opened at the bottom, day separators ("YESTERDAY · FRI 23 OCT"), bubbles left/right by
  sender, email cards with subject, event strips, thumbnails (D106), Show more, per-message chat actions, Load older.
- **Rail** (`components/contacts/ContactDetails.tsx` plus the corrections section in `ContactPage.tsx` 682–852):
  Relationship, Groups, Needs your attention, Name, then Identities and corrections (person/service toggle, each
  identity with source, item count and reason, split/merge/undo/detach, Attach identity, Reset/Hide/Delete).
- **Data reads**: `getContact`, `getContactComposition` (identities, cards with every card field including
  Organization and Job title, decisions), `listContactInteractions` (50-row keyset pages, optional `sources` filter),
  `getContactSourceCounts`, `contactMediaPreviews`.

## 4. Gaps

Groups: **A** presentation only, existing data, buildable in this change; **B** needs new data or behaviour, buildable
with a spec delta; **C** conflicts with a recorded decision and needs the owner (§5) before anything is built.

### Layout and header

| # | Mockup (ref) | Now | Group | Implementation notes |
| --- | --- | --- | --- | --- |
| G1 | Two columns: a left profile column (identity, actions, contact info), timeline on the right (M1, M2) | Header spans the primary column; the right rail is management (Relationship, Groups, attention, Name, corrections) | A (spec delta) | Move identity, the contact-info block (G6) and Relationship/Groups summaries into a left column of fixed width (M1 ≈ 300px); the conversation takes the remaining width. Identities and corrections must stay reachable: put them in a collapsible section at the bottom of the left column or behind "Identities and corrections…" opening the existing panel. Below the compact breakpoint stack profile above timeline (same as now). Keep `brief-pane-layout` and its scroll ownership; the conversation keeps its own virtualized scroller. |
| G2 | Large display name, then role and company lines (M1 "VP of Product / Acme Corp", M2 "Director of Product / Acme · Berlin") | One-line H1 and a combined meta line | A for layout, B for role/company | Name: Display role (40px), allowed to wrap. Role and company come only from card fields: `composition.cards[].details` already carries Organization and Job title (`src/db/contacts/contactCardFields.ts`); Slack profiles carry a job title too. Rule: the newest Apple/Google card that has the field, else the Slack profile; show nothing otherwise. This is a stored fact, not the "inferred role" the capability inventory forbids; say so in the spec. City/"Berlin" has no stored source: omit it. |
| G3 | Photo portrait (M1, M6) | Monogram (`Avatar`, `uri` always null in practice) | B | `contacts.avatar_uri` exists but nothing writes it. The Apple Contacts binding already reads `imageData` (`src/connectors/apple-contacts/native/index.ts`) and drops it. Needs: store the card photo as a local file owned like other source files, a main-owned grant and protocol to display it (follow `reader-media.md`, no `file://`), Google Contacts photo (an extra network fetch; ask before adding), DESIGN.md avatar rule change, and Disconnect/Delete removing the files. Separate change; not a prerequisite for the rest. |
| G4 | "Review name" absent; quiet secondary actions (M1, M2) | Review name is the region's Primary button on every Contact with an identifier | A | Show Review name only when the Contact has something to review (`nameSuggestions` non-empty, or `recognition` says the name is unapproved); otherwise move it into More. Keeps "one Primary button per region" honest. Favorite, Edit, More stay. |
| G5 | Back link "Back to briefing" (M1) | Destination row "Back to People" | none | Already covered by navigation history; no change. |

### Actions

| # | Mockup | Now | Group | Implementation notes |
| --- | --- | --- | --- | --- |
| G6a | "Send Email" (M1, M2) | None (D107 reversed) | B | Shared email compose exists (Gmail, Apple Mail, Outlook; `src/main/emailCompose*`, renderer `components/compose/`, `/inbox/compose`) but takes no recipient. Add a `to=` (identity, not free text) parameter to New message, validated in main against the Contact's held email identities, and show "Send email" only when the Contact has an email identity and at least one account can compose. Closes TODOS "Contact page follow-ons — P2" for mail. |
| G6b | "Message on Slack" (M1, M2) | Reply exists per held chat message only | B | Show one "Message on <source>" per existing held direct conversation with this Contact (Slack DM, WhatsApp direct chat, iMessage chat), navigating to `/chat/conversation/:accountId/:nativeId`, whose composer keeps its own send rules. Never create a conversation (Slack forbids it; CLAUDE.md "Slack"). Needs a reader read: the Contact's direct conversations by identity. |
| G6c | "Schedule Meeting" (M1, M2) | None | C | No calendar write path exists. Absent unless a calendar-write change is approved. |
| G6d | Person-scoped Ask bar "In: Anna L. · Ask about Anna…" (M2) | None on this page | B | Allowed form: an "Ask about <name>" control that opens Ask with a prepared draft through `components/ask/AskDraftComposer.tsx` (fills, never sends). A real person scope chip that restricts Ask's tools is a different capability (Search applies no structured person filter); keep the chip out unless that is specified too. |

### Profile column content

| # | Mockup | Now | Group | Implementation notes |
| --- | --- | --- | --- | --- |
| G7 | "Contact info": Email, Phone, Timezone (M1, M2) | Main identifier in the meta line; every identity only under Identities and corrections, in correction form | A (email/phone), C (timezone) | Add a compact Contact info section: the main email and main phone (and Slack handle name) from `composition.identities`, Body value with Label caption, selectable, "+N more" opening the identities section. Timezone has no stored source (inferring it from event zones is the forbidden "inferred location"): absent. |
| G8 | "Mutual topics" chips (M1, M2) | Group pills in the header | C | Topics are retired. Do not build. If the owner wants chips here, use the Contact's Groups (`GroupPills`), which exist. |

### Timeline

| # | Mockup | Now | Group | Implementation notes |
| --- | --- | --- | --- | --- |
| G9 | Tabs Timeline · Files · Meetings · Topics, with counts (M1, M2) | Source chips All / Gmail / Slack … with counts | A for Meetings, B for Files, C for Topics | **Meetings** = the existing `sources` filter limited to `google-calendar` + `apple-calendar`, counts from `getContactSourceCounts`; no new read. **Files** = the deferred "Person + Files" presentation: needs a read of attachments across the Contact's records (`AttachmentFacts` exists per row, no list read) and its own spec. **Topics**: absent. Keep the source chips as the filter inside Timeline (they carry information the tabs do not) unless the owner drops them. |
| G10 | Vertical rail with a square source glyph per item in a left gutter; items are cards headed "Source · time" (M1, M2, M7) | Chat bubbles, left/right by sender, source in the line under the bubble | C (see O1) | If approved: a gutter column with the source logo from `SOURCE_DESCRIPTORS` (Brief already ships them), a 1px Outline rail, cards on Surface with Outline border, square corners. Teams, OneDrive, Notion and Granola in M2/M7 are not Brief sources: never draw them. |
| G11 | Newest first: "Today", then "Yesterday, Oct 23", then "Earlier this month" (M1, M2) | Oldest first, opened at the newest (D105) | C (see O1) | Reversing order changes D105: Load older becomes Load more at the bottom, pinning to the newest changes, Back restoration and the "New messages" marker move. Do not change without the decision. |
| G12 | Day headers as Title-size serif with coarse buckets ("Earlier this month") | Small caps label with a rule, one per day | A | Title role for the header, sentence case. Keep one header per day for the last 7 days; coarser buckets ("Earlier this month", "September") are a presentation of the same rows. `format.ts` owns the labels; dates still come from `lib/listDate.ts`. |
| G13 | Rich items: shared document with filename chip and Preview; video call with attendee avatars and "4 attendees"; email with sender role and "To you & Tomás P." and a faded excerpt (M1, M2, M4) | Email cards with subject and excerpt; event strips; media tiles; Show more | A mostly | Event: show attendee count and up to three attendee avatars from `ConversationEvent.others` and the parties. Email: add the recipients line from `ContactInteraction.parties` ("To you & Tomás P.", the same two-name rule as Inbox readers). File: a filename chip from `attachments` with the existing thumbnail lease; "Preview" opens the record (Open record), never a new grant from the list (D106). The faded excerpt replaces nothing: Show more stays. |
| G14 | Relative time "12 days ago · 8:14" (M2) | Clock time | A (DESIGN.md first) | `lib/listDate.ts` is the one date form. Add relative age only if DESIGN.md adopts it everywhere. Note M2 renders "AM" wrapping under the source label (red-circled "Slack") and over the text: a mockup defect, do not reproduce. |
| G15 | "Transcript" item (M2, annotated "what") | No transcript source | none | Brief has no meeting-transcript source; the annotation questions it. Ignore. |

### Not on this page

| # | Mockup | Group | Note |
| --- | --- | --- | --- |
| G16 | Contact Synthesis with citations and "Show more insights" (M2) | C | Automatic summary; forbidden by rule 2. The allowed path is G6d (explicit Ask). |
| G17 | "Open between you", "You owe a reply" (M3), "OWES YOU NOTHING" (M8) | C | Obligations are listed as unavailable. |
| G18 | Presence badges (M5) | C | No source provides presence. |

## 5. Owner decisions needed before building

1. **O1, timeline form.** Keep the bubble conversation (D105, DESIGN.md signature), or adopt M1/M2's card timeline,
   newest first, with a source gutter (G10, G11). The second reverses a recorded decision and rewrites
   `ConversationRow`/`ConversationSection` and `useConversationPages` ordering.
2. **O2, tabs.** Timeline + Meetings now, Files later with its own spec, Topics never (G9)? Keep source chips inside
   Timeline?
3. **O3, actions.** Approve "Send email" with a recipient (G6a) and "Message on <source>" for existing conversations
   (G6b)? Both are behaviour; Schedule Meeting stays absent.
4. **O4, photos.** Start the card-photo change (G3) now or later? It touches acquisition, storage, media grants and
   Disconnect.
5. **O5, management placement.** Where Identities and corrections live in the two-column layout (G1).

## 6. Suggested order

1. **Change A (presentation, one spec delta to `contact-conversation` and `manuscript-design-system`)**: G1, G2 name
   and role/company, G4, G7 email/phone, G12, G13, and Meetings from G9. No new IPC: role/company come from the
   existing composition read.
2. **Change B (actions)**: G6a, G6b, G6d. New request for G6b; compose parameter for G6a.
3. **Change C (photos)**: G3.
4. **Only after O1**: G10, G11.

## 7. How to verify

- Use the browser preview (`src/renderer/preview/README.md`): `http://localhost:5173/preview.html#/contact/preview-contact-maya`.
  Extend its data with what the change reads: card Organization/Job title in `data/details.ts` `composition()`
  (`cards` is empty today), `attention` on `PEOPLE` in `data/cast.ts` (the rail shows "Attention preference
  unavailable" without it), calendar and file interactions in `data/threads.ts`. Add new routes to `routes.ts` so
  `preview.test.ts` covers them.
- Compare against M1/M2 at 1440×900 and at the compact breakpoint; the conversation must stay virtualized and Back must
  restore filter, loaded pages and focus (existing `ContactPage` tests).
- Gates: `npm run check`, `npm test`, `npm run test:e2e`. Changes A and B alter no Ask tool or reader that MCP uses
  unless G6b's read is exposed; record `MCP surface: no change (UI-only)` or what changed.
