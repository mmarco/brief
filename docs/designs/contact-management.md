# Contact management: the user's own Contacts, shared identities and groups

Change: `openspec/changes/archive/2026-10-07-add-contact-management/` (proposal, specs, design,
tasks). Mocks the user approved:
<https://claude.ai/artifact/9X72aQmHtsXGN7Qfm7ZQBV>. This file records what
shipped and why, as decisions D123–D132; the change's `design.md` is the plan
it was built from, and the differences are noted below.

## What the user can do

- **Create** a Contact from a name, with a relationship, groups and any
  addresses, numbers or handles (New contact on People).
- **Name** a Contact (the name Brief uses, over its cards' names) and say **who
  it is to them** (a relationship, always "to you").
- **Attach**, **move**, **share** and **detach** identities; label a shared one
  ("Parents' home"); see every identity and its holders on **Identities**.
- **Group** Contacts, **rank** the groups and give each a **level**
  (Always, Based on priorities, Never); set Favorites, Everyone else and Services defaults
  (**Groups and priority**).
- **Reset details…** of a Contact Brief built from its records, **Hide** it from
  People (**Show in People** brings it back), or **Delete** a Contact the user
  created (REV-25, 2026-10-22; until then one **Delete** with a hide option
  served both).

Everything stays in Brief: no card, source or provider is written, and nothing
leaves the Mac except, like other tool results, in Ask's tool results to the
backend the user chose.

## Decisions

**D123 — A Brief-local identity anchors the user's details.** A Contact the
user created or gave any detail to has an identity `('local', <uuid>)` in
`contact_identities`, keyed to its `contact_profiles` row. An edited Contact's
profile records the identity it was anchored to (`anchor_kind`,
`anchor_value`: its card, else its first identity), and clustering joins the
local identity to it, so the details follow that person through rebuilds,
relaunches and a deleting Disconnect (the local identity is live while its
profile exists). *Shipped differently from the plan:* the plan tied the local
identity with a `user-merge` decision; storing the anchor on the profile keeps
decisions to what the user decided, and lets a split move the anchor
(`reanchorProfiles`) so the details stay with the Contact that keeps its id. A
user merge of two edited Contacts folds the profiles (`foldProfiles`). When
the anchor identity itself goes (a card deleted in Contacts, a deleting
Disconnect), `reanchorFrom` (`contactClustering.ts`) first moves the anchor,
and the holder of any identity the user placed, to another live identity of
the same Contact, its card first, so the details and attachments stay with
the person; the card projection calls it before deleting a card's identity,
and the orphan prune before deleting any other. A clustering pass also
fingerprints the user's decisions, placements and anchors (`userInputs`)
before it computes and again inside its write: when main committed a choice
meanwhile, the pass writes nothing and leaves the work owed, so a stale result
never overwrites a correction (this closes a race main already had for split
and merge decisions). Every profile write resolves the Contact under its own
write lock, so a merge committed first is followed rather than written past;
New contact and Attach pass the named holders their preview showed and are
refused (`holders-changed`) when a named Contact holds the identity since.

*Extended 2026-10-22 (P02, complete-uat-ws04-contacts-groups D3–D6).* Every
other Contact correction that confirms what a page showed is now refused when
it went stale, with nothing written:

- **Merge with…** opens a confirmation (`MergeContactDialog.tsx`) filled by
  the reader read `previewContactMerge`: both Contacts' names, identity and
  item counts, and which one keeps its ID and details. Confirm sends its digest
  (both resolved IDs, each identity set, the survivor);
  `mergeContacts(left, right, digest)` recomputes it in the write and refuses
  `merge-changed` (the dialog names the Contact that changed) or `merge-same`
  (already one Contact, never a self-merge row). The survivor the
  confirmation names comes from the rule clustering applies
  (`compareSurvivors`, `mergeSurvivor` in `contactClustering.ts`).
- **Undo** names the version listed, `{ decision, decidedAt, pairs }`; a split
  is listed as one correction with all its cuts, decision times strictly
  increase per pair, and a correction replaced or already undone is refused as
  `decision-changed`.
- **Change…** on Identities sends the holders it showed (`expectedHolders`); a
  holder added or removed since is refused as `holders-changed`, and Change…
  stays open through a Contacts change.
- A split resolves a merged-away Contact ID first, and every Contact refusal
  code is one sentence from `lib/contactRefusals.ts`.

The fold of a user merge of two edited Contacts no longer depends on the
worker's in-memory work: every pass runs through `settleContactDecision`
(`contactSettle.ts`), which reads the folds standing merges owe before it and
folds Contacts a merge joined without one after it, so a quit between main's
commit and the pass loses no detail. An attach with move anchors each holder on
an identity the rules placed (`holderAnchor`, `RULES_PLACED`), so a repeated
move-attach lands on the same Contact. See [contacts.md](../contacts.md).

**D124 — `contact_identity_holders` is the many-to-many association.** One row
per identity and holder. The association rule (`partyOfContactSql`,
`contactPartySql`, `recordsOfContacts`, `peoplePartySql`) joins it.
`contact_identities.contact_id` stays as the primary holder for naming and the
explanation tree (`gstack-shortcut(dec-holders-primary-column)`: two columns
describe holding until a later cleanup; a guard test fails any module that
joins a record's parties to the primary column). *Shipped differently:* the
table carries a `shared` flag instead of a rule, and three triggers keep an
ordinary identity's one row in step with `contact_identities.contact_id`, so
every existing writer of that column stays correct and only clustering writes
shared rows.

**D125 — Shared and placed identities stay out of union-find.** Before
union-find the pass sets aside phones on two or more current, eligible cards
whose first names differ, and identities the user placed (`contact_shares`). Afterwards a placed
identity with one holder joins that Contact (`user-attach`), a card phone whose
cards ended in one Contact joins it (an ordinary identity), and anything with
two or more holders is shared (rule `shared`, primary holder the oldest). This
narrows the 2026-09-22 decision ("a shared phone MERGES") by the user's
decisions of 2026-10-07: first "stop merging on shared phones", then, when that
split one person's Apple card from their Slack card, "merge if first names
match". Cards on one phone whose first names agree (`cardFirstName`: the first
folded word that is not a title such as Dr. or Mrs.) are still one person; when
every card agrees the phone is an ordinary identity and a card reads "Shares
the phone number … with …"; when only some agree, those cards join each other
(`shared-phone` between cards, "Same phone number and first name as …") and
the phone is shared with the rest. A nameless card agrees with no one. *Shipped differently:* attach, move and share are one
stored choice, the identity's holder set, each holder anchored by an identity
of that Contact; one holder means "attached by you".

**D126 — Groups, ranks and levels have one owner** (`src/db/contactGroups.ts`):
`contact_groups` (unique name ignoring case, rank, level),
`contact_group_members` keyed by the local identity, `contact_priority_defaults`.
A reorder rewrites every rank in one transaction (SQLite cannot defer a
UNIQUE). The effective level is `effectiveLevelSql` / `effectiveLevelOf`; a
shared identity's is `identityLevel`. Personal override wins, then Contact Favorites, then the strongest Group, then Services/Everyone else; rank orders display. Canonical always/priorities/never maps to legacy forward/usual/quiet. Group writes never re-run clustering.

**D127 — Main writes, the reader worker reads.** Every write is a request in
the IPC contract handled on main (`src/main/ipc/contacts.ts`,
`src/main/ipc/contactGroups.ts`) and announces a Contacts change, which sends
People back to page 1. Reads (`listPeopleByGroup`, `listContactGroups`,
`listIdentitiesPage`, `previewIdentity`, the extended `listContactsPage` and
`getContact`) run in the reader worker. A typed phone is read with the Mac's
region in main.

**D128 — Delete and hide reuse the profile.** Deleting removes the profile, its
local identity, the placements this Contact holds and its memberships; a
Contact the user created gives each identity back as its own Contact first, so
the rules regroup them and the created Contact disappears. Earlier splits stay.
Hide keeps a profile with only `hidden`; People leaves it out, Search, Inbox,
Content and Ask do not.

*Superseded for imported Contacts (2026-10-22, REV-25,
complete-uat-ws04-contacts-groups).* Delete now applies only to a Contact the
user created (`not-created` otherwise). An imported Contact gets **Reset
details…** (`resetContactDetails`), which runs the same removal of profiles,
local identities, local decisions, placements and memberships but keeps the
hidden state (`created-contact` for a created one), and a separate **Hide from
People** over `setContactHidden`; the delete dialog's hide option is gone. Both
previewed writes are refused as `details-changed` when `contactDetailsRevision`
moved since the preview. See [contacts.md](../contacts.md) and the
change (D1–D3).

**D129 — Naming accepts the user's name.** `nameContact` ranks
`name_source='user'` first; `recordContacts.ts` counts a Contact named by its
profile as verified, so a sender cannot borrow it. *Accepted risk (owner's
decision at /ship, 2026-10-07):* that verification covers every identity the
Contact holds, including one the same-name rule joined, so a sender whose
display name matches one of the person's observed names shows under the
user's name. The upgrade is to verify only identities on a card, attached by
the user, joined by a verifying rule, or the profile's anchor. A shared party has no
single Contact: rows show its label, else its value, and the Inbox intro card
lists the holders.

**D130 — Ask resolves group and relationship per page.** `group` and
`relationship` are names in `RagScope` and the list cursor (version 4);
`peoplePartySql` resolves them to member Contacts on every read
(`gstack-shortcut(dec-group-filter-in-list)`: an IN list of member ids). An
unknown group fails naming the user's groups; an empty one or an unused
relationship returns nothing with a note. `brief_context` lists groups without
members. A group or relationship counts as narrowing (`narrows`,
`src/db/rag/search.ts`), so search's vector leg ranks only the people's
records instead of filtering the global nearest neighbours afterwards.

**D131 — The renderer follows the mocks and the Manuscript.** People gets
group scope tabs, By group / A–Z, relationship lines and group pills, the
Groups rail and New contact; the Contact page's rail leads with Relationship,
Groups and Name; Groups and priority and Identities are new routes. Level marks
are three Ink squares; group pills are the rounded tokens the user picks.
Reordering works by drag and by Move up / Move down in each row's menu.

**D131b — People opens on Favorites** (refresh-people-and-suggest-groups D1, supersedes D131's group scope tabs and
initial By group). People has Favorites, All contacts and Groups. A bounded Group picker (the owned dropdown) replaces
the group scope tabs in All contacts, which keeps By group and A–Z. People tools holds Identities, Groups and
priorities, Attention rules and the contact source expanders. Groups shows suggested Groups apart from saved Groups and
puts imported and archived Groups behind Imported & legacy groups.

**D131a — Identities are housed by source** (user request 2026-10-07). The
Contact page's Identities and corrections pane groups the Contact's
identities by the source account they come from (`sourceSections`,
`ContactIdentities.tsx`): address books first, each of this Contact's cards
holding the identities it lists with the card's own labels (mobile, work) and
its other fields behind "Card details"; then each record source, ordered by
the items its identities take part in. An identity seen in several sources
appears in each, says where else ("Also in Messages"), and keeps its reason.
Its corrections (Not the same person, Detach) sit in one menu per row and act
on it everywhere. A card another Contact holds never appears through a shared
number. The data is `ContactIdentityView.seenIn` (one entry per source
account and card, `identitySightings` in `src/db/contactComposition.ts`, two
grouped reads) and the card view's `identifiers` and `details`. The account
is named only when a source has two; identities no source shows yet close
the list.

**D132 — Migration 066.** See [Profile and migrations](../agent-reference/engineering.md#profile-and-migrations). No precheck,
foreign keys on, older builds refuse the profile.

## Not in this change

Today interpretation, Search ordering, suggested group members and
relationship-to-group suggestions; relationships between other people;
dropping `contact_identities.contact_id`. All are in TODOS.md.


## Attention extension (migration 067)

`/attention-rules` adds Groups, People and Messages without replacing Group CRUD
or Contact identity actions. The shared selector uses existing Segmented/button
primitives, shows committed values while saving, leaves rejected values intact,
and offers Reset only for explicit overrides. Contact list/detail show canonical
settings and provenance. Group member/exception counts exclude hidden Contacts.
Local Contact Favorites supplies the editable default; conversation/provider
favorites retain their existing meaning. Overrides are durable profile data and
are fenced, merged, reset and deleted with the existing profile owner (the
Contact's Reset details… clears them too, and Delete contact… for a created one;
REV-25).
See Inbox attention acceptance and
change.
