# Contacts — detail AGENTS.md points to

See also: [Contact management](designs/contact-management.md).

## Open a profile from a conversation

Hover over a resolved name or move focus to it. Choose **View profile**. A shared identity has one link per available Contact. Every person name in a conversation opens this card: senders, recipients, quoted senders and the title of a direct conversation. A name that no Contact holds opens the no-Contact card. The card shows the recorded identifier, the source's suggested name as "~ name", the source, the group or channel name in a group or channel, and **Find in People**. A Teams party has no no-Contact card, because Teams records a member ID and not an identity that a person can read. A Slack party shows its profile name as the identifier, because its recorded identity `slack:<team>:<user>` is an internal ID. People search matches that stored identity through its handle words, so **Find in People** searches it. A Slack app or bot, or a Slack party with no profile name, has no no-Contact card. **Find in People** opens a People search for the identifier, or for the stored identity when the card shows a name (`/contacts?query=<value>&status=all`). It does not create or change a Contact. Message prose and group or channel titles do not open a card.

The navigation entry carries the source and account. Select the only eligible direct destination for that Contact on that account. If there is no unique match, use the saved choice or the most recent eligible channel. Only a manual switch changes the saved choice.

## Teams participants

Conversation details lists the people observed in saved messages and member information. This list can be incomplete. A name alone cannot link a person to a Contact. A verified email must belong to the observed participant in the same account and conversation. Brief links the address to a single visible Contact and excludes shared or ambiguous addresses. The live reader has not established this evidence.

A Teams sender resolves to a Contact through the shared Contact projection, as a Slack sender does (unify-teams-shared-surfaces, design decision 10). `contactProjection.ts` has no Teams branch. The retrieval read of a Teams message gives its parties (`teamsMessageParties`, `src/db/teams/teamsRepository.ts`):

- The sender of a received message is the verified email of that member in that conversation. The sender of your own message is the work address of the account, marked `self`.
- A message in a direct, group or meeting chat also has the other verified members as `to` parties. A received chat message also has you as a `self` recipient. A channel message has only the sender.
- A member without a verified email is no party. A display name or a native Teams ID never becomes an identity.

A verified address that no identity holds becomes an identity and a Contact, as a Slack handle does. When the verified email of a member changes, `TeamsStore.commit` puts the held messages of that member back in the projection queue. In a chat, all held messages of the conversation go back in the queue. The Contact recipe does not change for this. Migration 127 puts each live Teams message in the projection queue once, and the new Teams account is walked as a new account. The other sources are not walked again.

## Recognition and name review

Known status is separate from Person/Service and from having a usable name.
A current eligible contact/profile card from any supported source except Notes
or Obsidian, or explicit user creation, naming or approval, establishes Known.
Today the qualifying acquired cards are Apple Contacts, Google Contacts and Slack
profiles. A nameless card can be Known with `nameKnown: false`. Mail senders,
calendar attendees and WhatsApp delivery names remain suggestions.

`contactRecognition.ts` owns the status predicate and bounded page decoration.
The `v4-name-suggestions` Contact recipe repairs old observed-name consolidation
through the existing bounded, resumable projection/clustering owner. Pending or
refused repair discloses incomplete evidence; durable user approval still counts
as Known. Explicit decisions, placements, anchors and history survive repair.

People combines All/Known/Unknown with kind, Group and search before pagination.
Unknown rows lead with an identifier and label source-attributed suggestions.
`contactNameSuggestions.ts` projects disposable revision-bound alternatives:
at most five names, three provenance references each, and twenty references in
an explicit evidence read. Notes, Obsidian and placeholder names are excluded.
Dismissals are durable per identity and folded name.

Name review lives in Contact details › Profile › Name in Brief, reached through
the header's Edit (align-contact-page-with-mocks); the header has no Review name
button. An unnamed Contact's meta line reads "No name yet · N name suggestions"
and its Edit carries a name-to-review mark; a named Contact with suggestions
offers them behind a closed "Suggested names" disclosure.

`contactNameReviews.ts` atomically saves an approved name and the user-known
marker. Becoming known releases the Unknown default. The review has no attention
control of its own: attention is the pane's Needs your attention section, which
saves a choice at once as an explicit override and, while the name is not
approved, says what approval does ("Approving a name releases it: then ‹level›,
from ‹source›", from `knownInheritanceOf`, returned by the Contact read as
`inheritedAttention`). Approval keeps an explicit choice and writes no override
of its own. The receipt records the prior attention (an earlier build's
approval could set one), and revision-bound Undo restores it and refuses to
overwrite later edits. Migration 080 cleared, once, the Nevers earlier builds' approvals wrote
by default (receipt-matched, not undone, no later local edit). Linking previews one selected identity and
the destination's name/policy; a source explicit preference requires affirmative
acceptance of the destination policy. Shared identities use the existing holder
manager. Linking does not silently merge whole Contacts or change a provider.

## Contacts: consolidated people (migration 033)

A Contact is a person, not a card. The unit is an **identity**: a normalized
email, an E.164 phone, a source handle, or a card (`('card', <record id>)`, so
a card with no address still has one). Rules:
- **Every eligible party is a Contact.** Each non-self, non-resource participant
  identity of an eligible record has one, card-backed or not, and more than one
  only when it is shared (below). Self and resource parties stay readable in
  place and never become a person.
- **Identities belong to Contacts many-to-many** (add-contact-management,
  D124): `contact_identity_holders` is which Contacts hold each identity, and
  the ONE association rule reads it. `contact_identities.contact_id` is only
  the primary holder, for naming and the explanation tree
  (`gstack-shortcut(dec-holders-primary-column)`); a test in
  `contactConsolidationGuards.test.ts` fails any module that joins a record's
  parties to it. A **shared identity** is a phone on two or more cards whose
  first names differ and nothing else joins, or one the user shared (`contact_shares`, `src/db/contacts/contactShares.ts`):
  it never merges its holders, its records reach each of them, readers name
  it by its label or value (never one holder; `recordContacts.ts` `shared`,
  `searchPlace.ts`), and name-word search skips it (its full value and digits
  still match every holder). One stored choice covers attach, move and share:
  `contact_shares` lists an identity's holders, each anchored by an identity
  of that Contact, as decisions are; one holder is "attached by you". A
  holder's anchor (`holderAnchor`) is an identity the rules placed there
  (`RULES_PLACED`, read from the `contact_shares` placement rows, not from
  `attached_rule`), never one the user placed on any Contact, so attaching
  with move again, any number of times, lands on the same Contact.
  The Identities page's **Change…** sends the holders it showed when it opened
  (`setIdentityHolders(identity, holders, label, expectedHolders)`); a holder
  added or removed since is refused as `holders-changed` with nothing written
  (shown IDs are resolved first, so a merge of two shown holders is not a
  change), and Change… then shows who holds it now for a new choice. A
  Contacts change while Change… is open re-reads page 1 in place and marks a
  later page "Identities changed. Refresh to update this page.", so the open
  Change… keeps the user's choice.
- **The user's own details** (D123, `src/db/contacts/contactProfiles.ts`): a Contact the
  user created, or gave a name, relationship, group or hidden state, has a
  Brief-local identity `('local', <uuid>)` keyed to its `contact_profiles`
  row. An edited Contact's local identity is tied to its anchor identity
  (`anchor_kind`/`anchor_value`), so the details follow it through rebuilds,
  merges (`foldProfiles`: the survivor's fields win, empty ones fill, groups
  combine) and splits (`reanchorProfiles` keeps them with the id). When the
  anchor identity goes (a deleted card, a deleting Disconnect), `reanchorFrom`
  (`contactClustering.ts`) moves it, and any placed identity's holder, to
  another live identity of the same Contact first. A clustering pass writes
  only if the user's decisions, placements and anchors (`userInputs`) are
  unchanged since it read them; otherwise it leaves the work owed. These rows,
  shares and groups are the user's: no retention stage or rebuild removes
  them; only the user's own action does (REV-25, complete-uat-ws04-contacts-groups):
  - **Reset details…** (`resetContactDetails`, imported Contacts only;
    `created-contact` otherwise) removes every folded profile (name,
    relationship, attention override, approval), its local decisions and local
    identities (so its local Group memberships) and the placements it holds,
    then regroups by the rules. Identities the user attached or shared there
    go back (clustering's `demote`: a component holding only demoted identities
    never keeps the Contact's ID); a share left with one holder stops being
    shared and loses its label. A Contact known only through the user's name or
    approval becomes Unknown again. It keeps the records, cards, imported Group
    membership, splits and merges between source identities, the favorite,
    the kind, dismissed suggestions and saved Ask chats, and a hidden Contact
    stays hidden: the hidden profile is re-made on an identity the rules placed
    (`rulesAnchorOf`) and follows it.
  - **Hide from People** (`setContactHidden`, no dialog; imported Contacts)
    removes the Contact from the People listing and its counts (People counts,
    Group member counts, attention-rule totals); **Show in People** on the
    hidden banner reverses it. Search, Inbox, Content and Ask still read a hidden Contact.
  - **Delete contact…** (`deleteContact`, created Contacts only; `not-created`
    otherwise) gives each identity back as its own Contact, removes the profile,
    its local identity, placements and memberships, and the created Contact is
    gone; a link to it is not found. Earlier splits stay. Its saved Ask chats
    stay with their turns and evidence, unlinked, and its reply-channel
    choices go (below).
  - Both previewed writes send the `detailsRevision` the window showed
    (`contactDetailsRevision`: resolved ID, `localProfileRevision`, each
    identity's `holderFingerprint` from `contactRevisions.ts`, and local Group
    memberships); main recomputes it in the write's transaction and refuses a
    change as `details-changed` before writing. The renderer turns each code
    into one sentence and **Review again** (`lib/contactRefusals.ts`).

  Nothing is written to a card or a source.
- **Attention rules** (add-inbox-attention-rules, migration 067):
  `contactGroups.ts` owns sender precedence: explicit Contact override →
  Unknown default → editable Contact Favorites default → strongest Group (Always > Based on
  priorities > Never) → Services/Everyone else. Group rank orders display. The
  Unknown default applies only while a Contact is unknown: a card, creation,
  naming, approval or mapping an identity to a known Contact releases it without
  writing an override, and a Contact that becomes unknown again uses it again.
  `contactProfiles.ts` anchors nullable overrides to constituent local identities;
  merge adopts a missing survivor value, survivor value wins conflicts, Reset
  clears every constituent, and clustering fences committed preference edits.
  Legacy forward/usual/quiet encode canonical always/priorities/never.
  Favorites defaults Always, Everyone else By priority, Services and Unknown Never;
  migration preserves existing custom defaults and Group settings.
  `inboxAttention.ts` owns global/source message rules, local held evidence,
  exact counts, candidate eligibility and bucket reasons. Direct/Mentions default
  Always; Replies/Group conversations By priority; Cc/Broadcasts Never.
  Source exceptions replace only that message type across all source accounts.
  Standard Inbox membership and badges remain unchanged. Prioritized unions
  Standard with held live incoming non-system Slack messages made candidates by
  sender Always or a known matching message Always, and held incoming messages
  from all five Inbox sources promoted by a conversation Always or exact message
  star. Sender/Direct Always alone does not promote archived mail. Any effective
  sender/conversation/message-type Never puts the item in Muted by rule;
  other candidates wait in Needs your attention by an Always setting with no
  later reply, or by a match with an active priority (add-inbox-priorities;
  [Inbox](inbox.md), [Priorities](priorities.md)), and the rest go to For your
  information. By priority adds no wait of its own.
  Native chats identify Direct/Group; verified own mail To/Cc and List-Id,
  Slack self mentions/current acquired broadcast masks and held earlier outgoing
  mail/Slack thread participation supply facts. No inferred mentions/broadcasts
  or iMessage/WhatsApp Replies; unknown/pending evidence is disclosed.
  Shared sender identities use the strongest holder with shared provenance.
  ReaderPort owns corpus reads and consistent bounded pages, independent
  50-row bucket cursors bound to scope and committed generations. Counts and
  pages return the generation of the snapshot they read; main no longer fences
  them (only target/history/context reads; Standard list pages carry one too),
  and senders resolve once per Contact (`senderLevels` in `inboxAttention.ts`;
  each account's holder walk is kept until its or the policy's revision moves).
  Main owns validated atomic
  writes. Renderer reads counts before limits, refreshes on a newer generation
  or change event, and retains honest last-successful/error states.
  Attention rules is a tab of People (see "People: three tabs" below): a board with one column for each level. The
  Contact detail pane shows the effective setting, its provenance and Reset. A source with its own level for a
  message type stays active until the user resets it. Google Contacts' starred group supplies
  the default Contact favorite. An explicit Brief choice takes precedence for Favorites and its inherited attention.
  The Inbox sender card leads with the Contact profile. For 1 editable Contact, it shows an Attention rules area with
  Reset beside the heading only for an explicit override. A shared identity offers each holder's profile but no
  editable attention control; a matched priority can still appear.
  In a Contact preview, only **View profile** opens the profile. In the no-Contact card, only **Find in People** navigates. Hover or keyboard focus makes the link bold, blue and underlined. The avatar and identity stay plain. An unavailable profile has no link. Shared holders keep separate links from their existing references, without more profile reads. The same card
  serves selected Search and Ask mentions, Assistant answers, message senders, recipients and quoted senders, and the title of a direct conversation.
  Conversation stars and group chats never become Contact Groups.
  Apple/Google Contact Groups retain native account-scoped IDs and read-only
  source membership, name and deletion; their local attention preference remains
  editable. Missing cards stay unresolved and provider totals remain distinct
  from resolved local membership. Brief-created Groups retain editable membership.
  Catalog/member reads are bounded to fifty, with qualified scopes for collisions.
  Source mutes beat stars on the same conversation; an explicit conversation
  setting replaces only that layer. Exact-message stars stay message-scoped.
  Finite mute expiry, resume and clock changes refresh the relevant reads.
  Ask gets additive attention/provenance and defaults, retaining legacy fields.
  MCP inbox/unread still read Standard and cannot verify complete Prioritized
  attention. Preferences do not establish urgency or filter unscoped Search/Ask;
  frozen answers and routing remain unchanged.
- **The user's own addresses** (add-multiple-google-accounts, redesign-contact-page,
  add-slack-source): every Google account Brief holds, every Apple Mail
  account's own address (migration 050) and every Slack workspace's signed-in
  profile email (`ownSlackAddresses`), connected or with data kept, is the user
  (`src/db/contacts/ownAddresses.ts`, the ONE owner: `ownAddresses` is the union). An
  email party with one of those addresses is self in every source
  (`publishParties`), and the classifier leaves it out of the counterparts.
  Only a Google or Slack address's non-consumer domain becomes a work domain
  (`ownWorkAddresses`); an Apple Mail address (an iCloud custom domain) goes in `personal` and never does
  (`classifyParticipants(addresses, { account, addresses, personal },
  workDomains)`; the worker drivers read both sets once per run). When the set
  changes, `settleOwnAddresses` requeues the records that mention the changed
  address and records the applied set in `contact_own_addresses` (migration
  040); `gstack-shortcut(dec-040a3261)` for the unpaged requeue. Stored
  contexts are not rewritten: a re-delivery reclassifies
  (`gstack-shortcut(dec-5184deb9)`).
- **Consolidation evidence, strongest first:** the user's merge or attach,
  identities on one card, the same normalized value and historical name links
  preserved by migration 111. Brief keeps these links across rebuilds and
  reimports. New card names can suggest a merge only. Sender and attendee
  names never join Contacts. **A phone on two
  cards merges them only when their first names agree** (user decision
  2026-10-07, narrowing 2026-09-22; titles such as Dr. ignored,
  `cardFirstName`): "Anna Maria Lopez" and "Anna Lopez" are one person, the
  household's "Sam Park" and "Jo Park" share the phone unless other evidence
  joins the cards.
- **The user outranks the rules.** `contact_decisions` holds split and merge
  pairs; a split cuts the identity from every identity it was grouped with, and
  clustering treats those pairs as cannot-link constraints. Decisions and
  `contact_identity_kinds` are the only non-derived rows here: they survive a
  rebuild, a reimport and a Disconnect that deleted the data. Stale-safe
  corrections (complete-uat-ws04-contacts-groups D3–D5):
  - **Merge with…** opens a confirmation filled by the reader read
    `previewContactMerge` (`contactDecisions.ts`, served through
    `contactReads`): both Contacts with their identity and item counts, and
    which one keeps its ID and details ("empty fields take the other's").
    Confirm sends `mergeContacts(left, right, digest)`; `recordContactMerge`
    resolves both IDs and recomputes the digest (each side's resolved ID and
    identities, and the survivor) inside its write, and refuses `merge-same`
    when the two are one Contact already and `merge-changed` when either side
    was merged away, deleted, split, reset or gained or lost an identity. The
    dialog names the side that changed and offers **Review again**.
  - **Undo** lists a split once, as one correction with every cut it wrote
    (`listContactDecisions`, newest first), and names the version listed:
    `undoContactDecision(contactId, { decision, decidedAt, pairs })`. It must
    still be one the Contact lists, and every listed row must still stand with
    that kind and time (`recordContactUndo`), or it is refused as
    `decision-changed` and nothing is removed. Each decision's time strictly
    increases per pair (`decisionTime`), so a decision made again, even within
    a millisecond, is a new version that an older Undo cannot remove.
  - A split resolves the Contact ID it was given under its write lock, so a
    page opened before a merge splits the Contact that holds the identity now.
  - A refused correction is shown in words (`lib/contactRefusals.ts`) and the
    page re-reads its identities and corrections.
- **`src/db/contacts/contactClustering.ts` recomputes the whole graph** in one immediate
  transaction, gated by `contact_cluster_state.dirty`, refusing above
  `CLUSTER_MAX_NODES` rather than holding a long write
  (`gstack-shortcut(dec-cluster-full-recompute)`). It runs at the end of
  `stepContactProjection` in the backfill worker, and in the same worker for
  a user decision: main commits the decision row and answers `{ pending:
  true }`, the worker's `contact-cluster` request runs
  `settleContactDecision` ahead of queued import pages and its completion
  announces `contacts`, and People and the Contact page show the decision as
  pending until then (refactoring-roadmap-2026-10 D8). A merge of two
  Contacts that both had the user's details folds them (`foldProfiles`)
  after that pass, only while the merge decision still stands and both anchors
  actually share a holder. Decision anchors exclude explicitly placed identities,
  whose edges do not participate in component merges. This prevents a fold from
  deleting details on a separate Contact. Already emptied legacy rows without
  surviving operation-to-survivor provenance are preserved for explicit repair;
  no global zero-identity cleanup runs. A pass that
  fails stays owed to the next projection step. The user's other Contact
  edits (create, reset, delete, attach, detach, `setIdentityHolders`;
  `src/db/contacts/contactShares.ts`, `contactProfiles.ts`) still run the pass on
  main, in their own request. It no longer needs `defer_foreign_keys`: nothing references
  a card by its Contact since 043 dropped the card-match table.
  **Every production pass goes through `settleContactDecision`**
  (`src/db/contacts/contactSettle.ts`; complete-uat-ws04-contacts-groups D6):
  the projection's pass, the worker's decision pass and main's passes for
  those edits. Before the pass it reads the folds standing merges still owe
  from durable state (`owedFolds`: a `merge` row whose identities two Contacts
  with the user's details hold), so a merge whose fold was lost when Brief
  quit before its pass folds on the next launch, the survivor's details
  winning. After the pass, `foldJoinedMerges` folds one Contact still holding
  two profiles whose anchors a standing merge names into the oldest profile,
  whose fields the page already shows, and keeps the Contact hidden or known
  by the user when either profile was (`foldProfiles` carries both, as every
  fold does); profiles joined by anything else never fold, and the fold writes
  nothing when nothing is owed. No schema change.
- **One association rule** (read-contacts-through-identities,
  `src/db/contacts/contactRelations.ts`, `HOLDERS`, `partyOfContactSql` / `contactPartySql` /
  `recordsOfContacts` / `peoplePartySql`): a party belongs to every Contact that
  holds its identity, card or not, read live. `list_records`
  (after `resolveContactId`), calendar attendees, `find_people`, the Search
  person leg and Content's readers all read it; there is no stored copy to go
  stale. Content and Inbox (`src/db/contacts/recordContacts.ts`) link a party to its
  Contact and name it by the Contact only when `contactName`
  (`src/shared/web/sourceInspection.ts`) allows: a card holds the identity
  now, or a card or the user's merge joined it, and the Contact's name is one
  of its cards' names, or it carries the name the user gave it. Cards count only at their current revision while their
  source is eligible. A name a sender wrote (the same-name rule, a nameless
  card, a merge no card names) never hides the address, so a sender cannot
  pose as a known person. They label a one-to-one chat row by that verified
  name, an unnamed group by first names, and a mail row by its sender
  (`mailSenderLabel`: "Me", the verified name, else the address, never the
  name the sender wrote). Inbox conversation rows use `rowPerson` on their
  latest held preview (mail sender or "To" recipient, a chat's other person or
  group). Incoming email rows then use the Inbox-only fallback in
  `src/db/inbox/inboxEmailNames.ts`: eligible Contact name, that email's stored
  From name, then address. Shared-address and outgoing labels keep their rules.
  This fallback does not approve a Contact name or change Known status.
  See [Inbox](inbox.md). Rows are drawn by `components/inbox/InboxRow.tsx`
  with an intro card per avatar; the selected qualifying target can be older.
  An unnamed or unverified Contact keeps the recorded text. Don't
  reintroduce a stored record-to-Contact table.
- **The people resolver** (`src/db/contacts/personResolution.ts`, `resolvePeople`) backs
  global Search's Contacts group and `find_people`: word prefixes, an email or
  its beginning, 4+ phone digits, a handle, matched against each identity's
  `search_key` (`searchKeyFor` in `contactIdentityNames.ts`, the one owner) and
  grouped by Contact, so each appears once. A full address or number someone
  holds matches only its holder. Two stages
  (`gstack-shortcut(dec-resolver-two-stage)`): at most 50 candidates, then the
  listed kind and recency for those only. Stage one treats cached `one-way-bulk`
  kinds as provisional people; stage two checks current eligible evidence before
  ranking people ahead of services, then match tier, recency and name. Text of more than
  `RESOLVER_MAX_WORDS` (6) distinct words names no one (each word is one scan
  and one `INTERSECT` arm). The user's bound is 100 ms at p95
  (`personResolution.latency.test.ts`; `gstack-shortcut(dec-contact-search-scan)`
  is the `LIKE` scan).
  Current held name suggestions add a separate, explicitly unapproved match tier:
  the official title remains identifier-first, no verified alias is created, and
  Search's automatic person-to-record expansion excludes that tier. MCP reports
  known/unknown, official-name provenance, incomplete evidence and at most five
  unapproved alternatives with held provenance. Group lookup uses qualified
  source/account scopes and returns round-trippable choices for ambiguous names.
- **Identity is stable:** the oldest `contacts.created_at` survives a merge
  (Contacts minted in the same millisecond rank by their best identity, a card
  first; one owner, `compareSurvivors` in `contactClustering.ts`, which the
  merge confirmation reads through `mergeSurvivor`), the
  rest get `contact_id_redirects` rows that `resolveContactId` follows, and a
  split leaves the original id with the remainder (the decision layer passes
  `demote`). Only a Contact this projection minted is ever retired.
- `contact_source_cards` has no `UNIQUE(contact_id)`, so cards can share a
  person. The projection recipe is `consolidated-identities-v1`; a profile on an
  older recipe re-enumerates and replays.
- **Person or service** (`src/db/contacts/contactEntityKind.ts`): `card`,
  `address-pattern`, `one-way-bulk` (≥20 records, sender-only), else person; a
  Slack bot or app profile is a service by its own card's word, and a
  deactivated Slack user stays a person; a user kind wins and is stored per
  identity. A service is never merged in by
  name. `/contacts` filters All / People / Services and defaults to people.
  Bulk aggregates use current participant revisions and retrieval eligibility;
  listings re-evaluate cached bulk kinds from that evidence before clustering
  catches up after a deletion. That listing rule (`contactKindSql`) tests its
  cheap exits first (a card, then any non-sender row) and counts records only
  up to the threshold, so the first People page stays fast;
  `src/db/contacts/contacts.latency.test.ts` pins it.
- **Names:** the user's own name (`name_source='user'`) beats a current qualifying card's name,
  which beats the
  fallback title (the address, formatted phone or handle) with `nameKnown:
  false`. An Apple or Google card's name beats a Slack card's (ranked in
  `contactClustering.ts`); Slack profile cards qualify, but message-only labels do not. A record
  never renames a card. A placeholder (`isPlaceholderName`:
  empty, "(No name)", "(unnamed card)", the identity's own value) is never a
  name: it has no name key and never replaces one. "(unnamed card)" folds to
  two tokens, so treated as a name it merged every nameless card into one
  Contact (migration 052).
- **Slack identities in Contacts:** a Slack handle row in Identities and
  corrections leads with that identity's supplied label, with its full stored
  value underneath as "Slack ID". Without a supplied name, show the ID once
  and "Name not supplied"; never borrow the Contact's or another identity's
  name. Correction descriptions include the name and ID, and actions still
  target the exact original identity key. This is presentation only; naming
  ranks, acquisition and projection stay as above (including D117).
- **Participant lookups by identity repeat `self=0 AND resource=0`**, or
  SQLite cannot use the partial `idx_source_participant_identity` and scans
  every participant per identity (`participantIdentityPlans.test.ts`).
- **One phone formatter:** `src/shared/node/phone.ts` (`toE164(raw, region)` with
  libphonenumber-js, `storedPhone`), with the Mac's region from
  `app.getLocaleCountryCode()`. Never add a second normalizer.
- **Brazil's ninth digit** (normalize-br-mobile-ninth-digit): `toE164` writes an old
  8-digit Brazilian mobile in its 9-digit form when libphonenumber's full metadata
  calls the result a valid mobile and the old form not valid, so WhatsApp's legacy
  numbers match cards. Contact projection recipe `consolidated-identities-v2`
  re-derived every account once; `rekeyPhoneIdentities` (`phoneRekey.ts`) first
  carried decisions, kinds, shares, labels, anchors and own addresses to the new
  form. `contact_identity_holders` is derived and is never rewritten.
- Nothing here writes a source table (`src/db/contacts/contactConsolidationGuards.test.ts`
  proves it), calls a model or makes a network request.

## People: three tabs (restructure-people-three-tabs)

People is one route, `/contacts`, with 3 tabs: **All contacts**, **Review** and **Attention rules**
(`view=review|attention|all`). `rules=people|messages` names the Attention rules view, `list=people|groups` the All
contacts list, and `focus=contact:<id>|group:<id>` the item that Manage attention opened (`pages/peopleLocation.ts`).
People starts on All contacts even when decisions wait. **Review matches** on a Contact opens
Review with that Contact's group in focus. The earlier addresses `/attention-rules`, `/contacts/groups`,
`view=favorites`, `view=groups` and `status=unknown` are replaced by their current address.

- **Review** (`peopleReview.ts`, reader lane): one queue with 3 sections.
  - *New senders*: an Unknown Contact of kind person, not hidden, with no personal attention choice and with a held
    incoming Direct message in the last 30 days.
  - *Possibly the same person*: an Unknown Contact whose undismissed suggested name is the name of exactly 1 Known
    person, or a group of people with similar names on eligible cards. Each group counts once.
    Brief compares normalized names, reversed names and names with an omitted middle name.
    It excludes generic names and Services. Select two or more Contacts and confirm the merge.
    Only the selection merges. Keep all separate dismisses the current group. Skip writes nothing.
  - *Suggested group*: the pending Group suggestions.
  - A new sender has 4 answers, each an existing write: approve the name (and add to a Group), move the identity to
    an existing Contact, set the kind to service, or store a personal Never choice. Skip writes nothing. Undo covers
    the name approval, the service mark and Keep muted. The sidebar People item shows the count
    (`peopleReviewCounts`).
- **Attention rules** is a board with the columns Always, By priority and Never. This board is the one place in
  People that changes a level.
  - *People and groups*: each Group and each built-in set (Favorites, Everyone else, Unknown, Services) is a card
    in the column of its level. "Chosen for one person" lists the Contacts with a personal choice at that level
    (`listContactsPage` with `explicit`). Move, Reset to group, Add and Remove are one existing write each, with one
    level of Undo that never overwrites a newer value.
  - *Message types*: the 6 message types are cards in the column of their All-sources level. A source with its own
    level shows in "Chosen for one source". Conversation rules are in a disclosure below the columns.
  - *Preview on this week* (`attentionPreview.ts`): counts of held incoming Prioritized candidates of the last 7
    days in Needs your attention, For your information and Muted by rule, through `attentionSql`. After a saved change, the
    messages whose section changed show first with their earlier section. It reads held records only.
- **All contacts** has the lists People and Groups. Both show levels and change none.
  - *People* lists Known Contacts by default. The Group picker offers All groups, Favorites, each Group, No group and
    Unknown senders; a Group or built-in scope lists all its members, and a search finds Known and Unknown Contacts.
    The order is A–Z by default; Recent first orders the whole scoped set before the page limit and is slower on a
    large profile.
  - *Groups* lists Groups with their people count, origin and level, then the 4 built-in sets. Create, rename, delete
    (with a confirmation), add and remove members here. An imported Group shows its members and has no membership
    control.
- **Manage attention** on a row opens the board with the person as a temporary record in the column of the current
  level. Brief writes nothing until the user chooses a level or Keep. A Contact that has a personal choice shows as
  its existing row, highlighted.
- **The attention source tooltip** (`contactAttentionSources`, built on `levelChain`) lists each source that applies
  to a Contact in precedence order and marks the one that decides. It shows on the attention cell and on Reset to
  group, where it shows the level after reset.
- **Favorites** (`contactFavoriteSql`): a saved Brief choice comes before an acquired Google Contacts star. Brief
  choices follow Contact redirects. People Favorites is the Favorites scope of All contacts and the Favorites card on
  the board; each row in the scope names its origins. Choose **Remove favorite** on the Contact page, or remove the
  person on the Favorites card, to remove it from People and the Chat rail. Brief remembers the choice through sync
  and relaunch. The star in Google Contacts stays set. Message and conversation stars never add a Contact.
- **Removed controls:** Group reorder, Group pin and archive, the People tools disclosure and By group browsing have
  no control. Stored rank still orders cards and rows. Stored pin and archive state stays in the profile and is not
  read.

## Group suggestions (refresh-people-and-suggest-groups, migration 091)

- **Group suggestions** are separate from Contact Groups (`contactGroupSuggestions.ts`). Settings › People turns
  automatic analysis on for the Ask backend and model selected at that time (`people.groupSuggestions` in preferences,
  version 19). The analysis is off on new and upgraded profiles.
  - Evidence (`contactGroupSuggestionInput.ts`, background reader lane): held mail and messages of the last 90 local
    calendar days from Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp and Slack, from enabled accounts, never
    drafts, Slack system messages, purged or deleted-at-source records. Each record has an unambiguous person party. The
    50 most recent conversations, their newest records round-robin, at most 200 records, 2,000 code points per record and
    64,000 in total, and the 50 most frequent people. Shared identities stay ambiguous. Coverage says what was left out.
  - Scheduler (`src/main/contacts/groupSuggestionScheduler.ts`): a 60-second debounce, at most 1 automatic start per 6
    hours and 4 per rolling 24 hours, from durable run starts. One active run. Unchanged input is skipped. A failed or
    interrupted run waits for Retry or a saved configuration change. A missing key refuses before any read.
  - Interpretation (`src/ask/groupSuggestions.ts`): one tool-free request through `nativeStep`, 180 seconds, 64,000
    output code points, strict validation against the supplied references. No repair request and no fallback backend.
  - Review: each suggestion has a durable draft (name, members, priority) saved by compare-and-swap. A later run never
    overwrites it. Dismissal suppresses the same prompt, folded name and original members.
  - Acceptance (`acceptContactGroupSuggestion`): one transaction creates the local Group with the reviewed members and
    level, marks the suggestion accepted and writes a receipt. A repeated request ID returns the same Group. No personal
    override or default is written; existing attention precedence applies at once.
  - Removal: migration 091 triggers drop evidence references and the generated reason when a record is purged, deleted
    at source or removed. Drafts and accepted Groups stay.

## Ask and reply from a Contact's page (add-contact-ask-and-reply, migration 087)

The page's design is [contact-conversation](designs/contact-conversation.md)
(D144–D150). What it stores about a Contact:

The **Next event** summary reads held Apple Calendar and Google Calendar occurrences through
`listContactUpcomingEvents`. The read uses the Contact's current identity holders and source
eligibility. It includes timed starts at or after the read cutoff and all-day starts from the
local civil date in the requested time zone. It excludes canceled, removed, invalid and
pending-deletion records. A disabled retained account can still show its held events with
its stored phase and Apple Calendar error. Settings shows each calendar account's live
status. The read does not acquire data or request permission.

The initial summary returns at most 1 event. The expanded list returns at most 50 events per
page. Its cursor binds the Contact, cutoff, time zone and last stored record identity. The
Contact's source tabs affect conversation history only. Next event does not change history
membership, counts or reading position. Next event appears above Ask. Each new visit shows the title and time in a collapsed row.
Activate the disclosure to see the event details. Brief remembers the choice for the visit.

The Contact page scope applies to its history, source counts, exact record
reads and Thread. It requires a verified exchange with the user. A third
participant's record can appear in the full source conversation. A shared
identity needs evidence that resolves the Contact for the exchange.

- **Linked Ask chats** (`chat_contact_links`, `src/db/ask/chatContactLinks.ts`):
  a chat first asked from a Contact's page keeps that Contact's raw id.
  Reads walk `contact_id_redirects` back from the current id, as favorites
  do, so a merged Contact's chats reach the survivor and a split leaves them
  with the original id; nothing is rewritten. Reset details keeps the links,
  Delete contact removes them (the chats stay), and deleting a chat removes
  its link. A link adds no knowledge about the person: the Contact's name and
  identities reach Ask only as a run-time focus that is never stored
  ([Ask](ask.md)).
- **Reply-channel choices** (`contact_reply_channels`,
  `src/db/contacts/contactReplyChannels.ts`): per Contact, source and
  account, the address the user chose, the private draft it holds
  (`draft_ref`) and when. `contactReplyChannels` lists the channels of
  connected accounts, one address per channel, from the Contact's
  identities and the held direct chats; it writes nothing. Delete contact
  removes a Contact's rows, and account Delete removes the account's rows.
- Neither writes a Contact, a card or a source table, and neither is read
  by the clustering pass.

## Thread on a Contact's page

A Slack reply summary opens Thread. The pane counts and reads the held replies
that qualify for this Contact. If the original is unavailable, the pane shows a
neutral notice and offers the full Slack discussion.

**Show email** opens Thread with the Inbox mail reader. The selected email is
expanded, and other eligible emails start collapsed. The selected email follows
the existing read policy. The user can open the full source conversation to
see its other messages. Close or Escape returns to the preceding rail pane and
restores the timeline position.

