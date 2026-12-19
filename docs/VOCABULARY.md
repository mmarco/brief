# VOCABULARY

> Read this before writing any code that touches data. The nouns below have
> specific meanings; don't rename them or invent synonyms in code.

Brief's product vocabulary has **four nouns**: Content, Contacts, Topics and
Groups. **Content**, **Contacts** and **Groups** exist in code. **Topics** are
product vocabulary with no implementation: their tables, pages, IPC and search
leg were removed (refactor-reliability-foundation, migration 035). Groups came
back with their own spec (add-contact-management, migration 066), see below. **Brief**, the AI summary card the product was named after, is
retired. **Chat** now labels imported provider conversations; **Brief** in
lower navigation labels app-wide saved Ask sessions (Option C). Neither
introduces generated Brief cards or new Topic/Group entities. Shared TypeScript
shapes live in [`src/shared/web/types.ts`](../src/shared/web/types.ts) (split by domain under `types/`). How the pieces
are built is in [`ARCHITECTURE.md`](ARCHITECTURE.md); the text this document
replaced is kept in
`history/architecture-2026-09.md` (appendix).

The Manuscript navigation labels **People** for consolidated Contacts and
**Brief** for saved Ask history, whose reader retains its Person + Topic
presentation. They do
not create new Contact or Topic data types. **Inbox** groups qualifying held
mail and chat messages by native conversation within each account, across all
sources or one selected source/account. Rows sort and preview by the latest
held message, while selecting one opens its exact qualifying Inbox target.
It includes Gmail `INBOX` mail, Apple Mail's exact Inbox folder,
incoming chats, and Slack's DMs, group DMs, starred conversations, direct
mentions, VIPs and followed threads (D118). Sent, drafted and automatically filed mail remain in
Content; outgoing chats do too, but held sent or filed messages can appear as
surrounding conversation context. Its read state belongs to Brief. Standard keeps
that membership; Prioritized applies local attention rules to held candidates
and can include already-imported Slack messages that an Always rule promotes.
The All and Unread list heads and the sidebar's Inbox/Unread counts count messages; Inbox pages and Prioritized
buckets count conversations, with separate qualifying-message totals.
**Priorities** is the home page: the user's own priorities in 4 quadrants, each with
an optional Today mark (see [Priorities](priorities.md)). A priority is **active** when
it is in Urgent and important, in Important and not urgent, or has a Today mark.
**Priority matching** is the background job that selects up to 80 eligible incoming messages for active priorities,
then classifies them in two waves. On OpenRouter, a **Shortlist model** ranks them first; every vendor's **Matching
model** classifies them. A stored answer of 0.5 or more is a **match**. The
Today calendar page is removed; calendar events stay in Content, Search and Ask.
**Files** remains a separate, deferred visual
presentation; saved Ask sources are the exact evidence a tool sent (owned by the record's source version), not
extracted files.

## Content

Anything the user has produced, received or took part in, across their tools:
emails, messages, calendar occurrences, notes, contact cards. The unifying
product word.

**Content is a read shape, not a storage table.** Each of the twelve sources
keeps its authoritative records in its own typed SQLite tables (`gmail_*`,
`apple_mail_*`, `imessage_*`, `apple_notes_*`, `apple_calendar_*`,
`google_calendar_*`, `apple_contacts_*`, `google_contacts_*`, `google_drive_*`,
`whatsapp_*`, `obsidian_*`, `slack_*`). An Obsidian vault's tables also hold what is not a
record: the
vault binding (`obsidian_vaults`), its access and last walk
(`obsidian_account_state`) and the file list of every non-hidden file
(`obsidian_files`); only notes (`.md` files) are records. Every record
also has one row in the shared registry `source_records` (account, native key,
revision, `live`/`deleted`), which is how Search, Ask, Contacts and Inbox refer
to it. The legacy universal `content` table was dropped by migration 035.

A source record carries, in its source's own shape:

- **its source and account**: the channel it came from (`gmail`, `imessage`, …;
  `SOURCE_KINDS` in [`src/source/kinds.ts`](../src/source/kinds.ts))
  and the account that imported it. A source is a property, not an entity.
- **a context**, `personal | work | ambiguous` (`ContentContext`,
  [`src/shared/web/context.ts`](../src/shared/web/context.ts)). Stored with every
  record and reported to the model with every tool result. Nothing routes on
  it: Ask sends every context to the backend the user chose.
- **participants** with the roles their source gives them (`sender`, `to`,
  `cc`, `bcc`, `organizer`, `attendee`, …), the user's own party flagged as
  self. Every **Google account** Brief holds (a verified Google address with
  its own sign-in, owning that account's Gmail, Google Calendar, Google
  Contacts and Google Drive source accounts) is the user too, in every source.
  Contacts are derived from these (below); the link from a party to its Contact
  is read through the party's identity when it is read
  (`src/db/contacts/contactRelations.ts`), never stored and never a field of the record.
- **a body in three forms**: the raw `body` with its `body_format`
  (`html | text`, and `markdown` for an Obsidian note), exactly as the source gave it and never rendered or
  searched; the `normalized_body` (and title and preview) derived through the
  one converter, [`src/shared/node/markdown.ts`](../src/shared/node/markdown.ts), which is
  what Content shows after the reader converts it in its source's dialect
  ([`src/shared/web/sourceBody/`](../src/shared/web/sourceBody/), `bodyDialect`); and, on the way out to Search and Ask only, the sanitized
  text of [`readRetrievalSource`](../src/db/source/sourceRetrieval.ts), with tracking
  links trimmed by [`src/shared/node/linkTrim.ts`](../src/shared/node/linkTrim.ts).
- **a `body_status`**: why the body is empty when it is, one of `ok`,
  `source-empty`, `not-downloaded`, `partial`, `encrypted`, `failed`
  (`ContentBodyStatus`). Do not add a seventh state without updating every
  `Record<ContentBodyStatus, …>` that renders one.
- source-specific fields (a calendar occurrence's time zone and attendees, a
  mail message's headers and attachments), shown by that source's own detail
  view. Never pad a shared shape with another source's empty fields.

## Contacts

**Known / Unknown** describes whether a qualifying contact/profile card or a
durable user creation, name or approval establishes a Contact. It is independent
of Person/Service and of **nameKnown**, which says a usable official name exists.
A **name suggestion** is held source text awaiting approval, with source/account/
record/date provenance; it is never a verified alias. Unknown defaults Never;
becoming Known releases that default without writing a choice, so the Contact
follows its Known inheritance.
An **imported Contact Group** has source-owned membership and a qualified scope;
a channel or conversation is a separate attention target, never a Contact Group.

**A Contact is a person, not a card.** One Contact is one human (or one
service), however many addresses, numbers, handles and cards refer to them.
Design: canonical-contact-dedup.

- **The unit is an identity**: a normalized email address, an E.164 phone
  number ([`src/shared/node/phone.ts`](../src/shared/node/phone.ts), the one phone
  formatter), a source handle, or a card (`('card', <record id>)`, so a card
  with no address still has one). Identities live in `contact_identities`;
  which Contacts hold each one is `contact_identity_holders`.
- **A shared identity** is an address, number or handle several Contacts hold
  (a household landline, an office address): a phone on two cards whose first names
  differ and that nothing else joins, or one the user shared. Its records belong to every holder, it
  never merges them, and it may carry a **label** the user gave ("Parents'
  home"). The user can also **attach** an identity to one Contact; both are
  stored in `contact_shares` ([`src/db/contacts/contactShares.ts`](../src/db/contacts/contactShares.ts)).
- **A Brief-local identity** (`('local', <uuid>)`) is Brief's own identity for
  a Contact the user created or gave a detail to. No source carries it; it
  anchors the user's details through merges, splits and rebuilds and is never
  shown as an identity ([`src/db/contacts/contactProfiles.ts`](../src/db/contacts/contactProfiles.ts)).
- **Every eligible party is a Contact.** Each non-self, non-resource
  participant of an eligible record belongs to one, card-backed or not. Self
  and resource parties stay readable on the record and never become a person.
  A sender with no qualifying card or user approval is an Unknown Contact,
  titled by their address or handle; source-observed names remain suggestions.
- **What joins identities**, strongest first: the user's merge or attach,
  identities on one card, the same normalized value (except a shared identity:
  a phone on two cards merges them only when their first names agree, user
  decision 2026-10-07), and historical name links saved at upgrade.
  New name matches need user confirmation in People.
  Nothing else: no fuzzy, nickname, domain or semantic match.
  [`src/db/contacts/contactClustering.ts`](../src/db/contacts/contactClustering.ts) recomputes
  the whole graph.
- **The user outranks the rules.** A split or a merge is stored in
  `contact_decisions` and survives a rebuild, a reimport and a deleting
  Disconnect; so does a person/service kind the user set
  (`contact_identity_kinds`).
- **Identity is stable.** When Contacts merge, the oldest id survives and the
  others redirect to it (`contact_id_redirects`).
- **A record reaches a Contact through its parties' identities**, card or not,
  read at the moment it is read: Contact history, `list_records`, calendar
  attendees, `find_people` and Search all use this one rule
  ([`src/db/contacts/contactRelations.ts`](../src/db/contacts/contactRelations.ts)). There is no
  stored record-to-Contact link.
- **Search shows each matched Contact once**, whether the user typed part of
  a name, an address or a number; a card is never a separate result
  ([`src/db/contacts/personResolution.ts`](../src/db/contacts/personResolution.ts)).
- **Person or service** (`ContactKind`), strongest evidence first: the user's
  choice, a card (a person), a machine-sender address pattern or a one-way
  bulk sender (a service), else a person
  ([`src/db/contacts/contactEntityKind.ts`](../src/db/contacts/contactEntityKind.ts)). A service
  is never merged in by name. `/contacts` shows people by default.
- **Names:** the name the user gave beats a current qualifying card's name,
  which beats the fallback title (the address, formatted phone or handle).
  Names seen only in messages, emails or invitations remain suggestions until
  approved. First naming or approving an Unknown Contact makes it Known and
  writes no attention choice: it keeps an existing explicit choice, or else
  follows its Known inheritance, as naming an already-Known Contact does.
- **A relationship** is who a Contact is to the user, always "to you"
  (partner, mother, manager, or the user's own word). It is the user's, stored
  on the Contact's profile, never written to a card or a source.
- **The user's details** (a name, a relationship, groups, hidden from People)
  and Contacts the user **created** are the user's rows, like decisions: they
  survive rebuilds, reimports and Disconnect, and only the user removes them.
  **Reset details** takes them back from a Contact Brief built from records,
  which stays, built by the rules (a hidden one stays hidden); **Delete**
  removes a Contact the user created and gives back what it held. **Hide from
  People** only takes a Contact out of the People list.

**Cards are source records, not Contacts.** An Apple Contacts or Google
Contacts card keeps its exact native identity and labeled fields in its
source's tables (`/apple-contacts`, `/google-contacts`). A card contributes
identities and a name to the Contact that holds it (`contact_source_cards`);
several cards can belong to one Contact. A **Slack profile** is a card too,
but by record, not by kind: the `slack` source holds both messages and
profile cards, told apart by native key (`message:…`, `profile:…`;
`src/db/cardRecords.ts`). An Apple or Google card's name outranks a Slack
card's.

## Topics (not implemented)

**There is no Topics code.** The `topics` and `content_topics` tables, the
Topic pages and the search leg were removed; migration 035 dropped the tables,
and nothing extracts or stores Topics.

As product vocabulary: a Topic is an idea, project or thread of discussion
that connects Content and Contacts, derived by Brief from Content rather than
created by the user as a tag. Users would merge or rename a wrong Topic, never
create one from scratch. Any future implementation needs its own spec.

**Obsidian tags are not Topics.** A note's `#tags` (from its `tags` property
and inline, `obsidian_note_tags`) are source fields the user wrote, stored and
shown with the note like a Gmail label; nothing derives Topics from them.

## Groups

A **Group** is a user-named, flat set of Contacts ("Close family", "Work
VIPs"), many-to-many: a Contact may be in several, a group holds any number.
Groups organize what Brief brings forward and what Ask can scope to, never
workflow. The user manages Brief-created Group membership; imported Apple and
Google Contact Groups follow acquired source membership and are read-only in Brief
(add-contact-management; [`src/db/contacts/contactGroups.ts`](../src/db/contacts/contactGroups.ts),
tables `contact_groups` and `contact_group_members`; the old `groups` and
`group_contacts` tables of migration 035 are gone for good).

- **Review** is the People tab that queues decisions about who a sender is. **The board** is People › Attention
  rules: one column for each level, and the one place in People that changes a level.
- Groups are **ranked** for display. Their **Needs your attention** setting is
  *Always*, *By priority* or *Never* (legacy forward/usual/quiet).
  Editable defaults also exist for Favorites, Services and Everyone else.
- A Contact's effective setting is explicit Contact → Unknown Never → Contact Favorites →
  strongest Group → Services/Everyone else. Shared identities use the strongest
  holder and shared provenance. Never on a resolved sender, conversation or matching
  message type is a veto: the Prioritized candidate stays readable in **Muted by rule**.
- **Standard Inbox** keeps its existing membership. **Prioritized Inbox** uses
  Standard plus qualifying already-imported Slack sender/type Always candidates
  and incoming conversation Always or exact-star candidates from Gmail, Apple Mail,
  Slack, WhatsApp and iMessage. A featured candidate waits in **Needs your
  attention** by an Always setting with no later reply, or by a match with an
  active priority, which a reply does not end; a **Done** mark hides a message
  that would wait from every section. By priority adds no wait of its own.
  Every other featured candidate is in **For your information** (the bucket id
  stays `caught-up`). While matching is on and a priority is active, Needs your
  attention is grouped by priority. Preferences are not evidence of urgency. Search and Ask records remain readable;
  MCP inbox/unread still read Standard and cannot verify the Prioritized bucket.
- Code names them `ContactGroup`, `contact_groups`: never `Team`, and never a
  group chat.

A WhatsApp or iMessage group is a **group chat**: a chat kind stored on the
source (`whatsapp_chats.kind='group'`, `imessage_chats.is_group`), never a
Group. Don't name code or UI after `Group` for it. A Slack **group DM** (Slack's
`mpim`) is the same kind of thing.

Slack's own nouns (add-slack-source):

- A **workspace** is one Slack team the user signs in to. One workspace and
  the user signed in to it is one source account (`slack:<team>:<user>`), never
  a Group or an organization entity.
- A **Slack conversation** is anything Slack keeps messages in: a
  **channel** (public or private; `kind` `channel` or `private`), a **DM**
  (`im`) or a **group DM** (`mpim`). The workspace's conversations, imported or
  not, form its **catalog** (`slack_conversations`); the ones the user chose to
  import are its **selection**. A conversation is a thread for Ask (below).
- A **Slack thread** (replies under one message) stays inside its
  conversation: a reply names its parent, and the conversation, not the reply
  thread, is Ask's thread. Ask can still scope to one reply chain by its
  `replyThreadId` (an opaque `rt:` key, `replyThreadOf` in `src/db/threads.ts`),
  which is never a `threadId`.
- A **VIP** is a Slack user the user marked as VIP in Slack; VIPs decide Inbox
  membership (D118), never a Contact's kind.

A **thread** is where records belong together at their source: a Gmail or
Apple Mail thread (the provider's thread key), an iMessage or WhatsApp
chat, direct or group, or a Slack conversation, within one account (broaden-ask-tools,
`src/db/threads.ts`). Ask lists threads (`list_threads`) and scopes and counts
by them (`threadId`). A thread is a source fact, never a Topic or a Group, and
Ask's own saved Chat is not a thread.

## Projects (v2, deferred)

A user-named bag of Topics, the stable anchor when Topic extraction renames
things. Never built; depends on Topics.

## Brief (retired)

The **Brief** was an AI-generated summary card (Meeting, Contact, Topic and
Group Briefs) pre-computed by a background worker, with citation chips. It is
**retired**: the worker, the `briefs` and `brief_jobs` tables (dropped by
migration 035), the Brief card and its IPC are gone. The product keeps the
name. The old definition is in
`history/architecture-2026-09.md`. Don't
reuse "Brief" for a new noun without a spec. The explicit
`add-chat-brief-navigation` change permits the Brief navigation label for
existing saved Ask sessions, with no new generated-summary storage.

## Provider Chat and Brief-labelled saved Ask

Provider **Chat** is a source/account/native conversation from Slack,
WhatsApp or iMessage (`shared/web/chat.ts`). Slack and iMessage discussions
use native reply evidence; WhatsApp quotes remain quotes. Local preparation
drafts, file copies, favorites and follows live outside Content and Ask.
Microsoft Teams is also a chat source of the shared Chat and Inbox owners (unify-teams-shared-surfaces). Slack text Send is explicit and revision-bound in existing conversations/threads. WhatsApp Send is also explicit and revision-bound, bound to one linked account and helper-store epoch; a selected quote, mention, new number or group membership is revalidated at dispatch. A **send attempt** is private durable local work; **Sent** requires exact provider confirmation and **Delivery uncertain** requires checking or an explicit duplicate-risk repeat. Attempts are never Content or Ask evidence. Other sources remain local-only.

The **Brief** rail reopens one saved Ask session across the app. Legacy
internal **Chat** names continue to mean one saved Ask conversation: the questions, the answers, the tool
calls the model made, and the exact evidence of every record a tool sent it (owned by that record's
source version, not by the chat).
Storage is [`src/db/ask/chats.ts`](../src/db/ask/chats.ts): `chats`, `chat_messages`,
`chat_tool_calls`, `chat_context_items`; the shapes are `ChatSummary`,
`ChatMessage`, `ChatToolCall`, `ContextItem` and `ChatView` in
[`src/shared/web/types/chats.ts`](../src/shared/web/types/chats.ts).

**A saved Ask session is not a new knowledge noun.** It holds no new knowledge about people or subjects:
it records the user asking over Content that already exists. Nothing derives
Contacts from a Chat, and saved copies never enter Search or the tools.
A saved Ask session asked from a Contact's page is **linked** to that Contact
(`chat_contact_links`, add-contact-ask-and-reply): the link only says which
Contact's page lists it and whom later questions focus on. It is still not a
knowledge noun, and it adds nothing to the Contact.

The words that go with it are not interchangeable:

- **Tool call** — one call the model made to Brief's read-only MCP server
  ([`src/mcp/server.ts`](../src/mcp/server.ts): `brief_context`, `search`,
  `get_record`, `list_records`, `list_threads`, `count_records`,
  `find_people`, `get_contact`, `calendar_range`). Each is stored with its
  exact result text, which later turns replay.
- **Source** (a saved copy) — one record whose text a tool call sent to the
  model, frozen on the ANSWER that made the call. `sent_as` says how much:
  `snippet` (a search excerpt) or `whole` (the record's full text); a snippet
  is upgraded in place when a later call on the same answer sends the whole
  record. Opened at `/ask/:chatId/sources/:itemId`.
- **Answer** — one assistant message, streamed and saved by main, with its
  model, route label and any notice (`tool-limit`). Its `{{cite:…}}`
  placeholders are split by the one module
  [`src/shared/web/citations.ts`](../src/shared/web/citations.ts), and a citation is
  kept only for a record the model received on the head branch; an invented
  one renders as plain text and the answer says citations were removed.
- **Branch** — every message has a `parent_id`. Editing a question or
  regenerating an answer adds a sibling and moves the chat's head; the old
  branch is kept, only unreachable.

**A chat's evidence belongs to the source record** (retain-deleted-source-records,
replacing D50's independent copies). Saved evidence survives a Keep Disconnect,
a source's own deletion (labelled **Deleted at source**) and a search-index
rebuild. **Delete from Brief** on the record, or a deleting Disconnect, removes
it: the citation keeps its number and shows **Deleted from Brief**, while the
questions and answers, quotations included, stay. Deleting a chat removes only
its links to that evidence. See [Ask](ask.md).

Don't introduce synonyms: no `Conversation` (a message thread is a thread, not
a chat), no `Session`, no `Message` for an Answer, no `Document` or `Context`
for a Source.

## Discipline

1. **Read-only acquisition.** Brief organizes what it shows; acquisition never
   writes. The scoped write exceptions, each only on the user's action through
   its composer: Slack text composition (durable user-authorized attempts),
   WhatsApp sending, and Gmail compose, which creates, saves, deletes and sends
   the Gmail drafts the user writes (add-gmail-compose). No model tools, task
   assignment or status-tracking writes are added.
2. **Flat membership** for any future aggregate (Groups, Projects): many-to-many
   is fine, trees are not.
3. **Auto-suggest only at high confidence**, and the user's decision always
   wins (as Contact splits and merges already do).

## Naming rules (in code)

- Use the product nouns as type names: `Content…` for the read shape and its
  rules (`ContentContext`, `ContentBodyStatus`), `Contact` for people and the
  existing `ContactGroup` for user-owned Groups. Don't add `Topic` or generated
  `Brief` types without a spec that implements them.
- Tables are plural and scoped: `contacts`, `contact_identities`,
  `chat_messages`; a source's tables carry its prefix (`gmail_messages`,
  `imessage_messages`).
- Don't introduce synonyms. No `Item` (use `Content`), no `Person` or `User`
  (use `Contact`), no `Tag` (use `Topic`), no `Team` (use `Group`), no
  `Summary` for a Brief.
- Source-specific shapes carry the source or connector prefix
  (`GmailDetail`, `SourceEnvelope`).
