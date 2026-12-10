# Contact documents: real contact info, one person per contact

> **Task 17.10 of `add-browser-session-sources` (2026-12) removed the Contacts binding (§4.10) and the fake address book (§4.11) that this document describes.** Apple Contacts reads the iCloud address book in the Brief-owned Chrome, and `BRIEF_CONTACTS_FIXTURE` selects the fixture iCloud Contacts pages; see [Apple Contacts](../sources/apple-contacts.md).

> **Historical target decisions superseded (SQLite master M4, 2026-09-18):** [The source foundation](new-model-source-contract.md) replaces QMD-only storage/search and Markdown collection ownership as the target. Search R2/D14/D44/D60/D69/D73 and Calendar D26/D27 no longer prohibit SQLite source tables, reconciliation or the later shared watch driver. Existing runtime details remain valid until cutover; D42, D50, source/card identity and safety behavior remain unchanged. This pointer does not claim QMD removal has shipped.

>
> **D4 and D9 reversed (canonical-contact-dedup, user decision 2026-09-22):** a
> Contact is now the set of identities stated evidence ties together, so two
> Address Book cards sharing an email or phone DO merge into one Contact (D9),
> each keeping its own row, source and account; and a merged-away Contact id is
> kept in `contact_id_redirects` rather than dropped (D4), so an existing
> citation still opens the surviving Contact. The user can split any identity
> back out or merge two Contacts by hand, and those decisions outrank the
> automatic rules. See
> the change
> and its validation. Everything
> else below stands: one phone formatter, card identity, "only the Apple
> Contacts import writes card data", and the placeholder-name rule.

Status: implemented 2026-09-14, shipping as v1.3.0.0 (section 11 records where the code differs from the plan). Plan reviewed by /plan-eng-review on 2026-09-14 (decisions D2 to D21 below).
Branch: `claude/contact-md-data-validation-d426d4`.

## 1. Problem

The user's request:

- Contact documents in `<userData>/contact-md/` are missing real contact info.
- A person who exists in Apple Contacts should have a document that matches their Contacts.app card.
- A contact made from a Calendar invite only needs the email on the invite.
- Contacts that share an email or phone number should be one contact, not several documents.

## 2. What the reference profile showed (2026-09-14, read-only)

| Fact | Number |
|---|---|
| Contacts | 1,261 (550 Address Book, 405 iMessage stubs, 303 Gmail senders, 2 Apple Mail, 1 mixed) |
| Emails or phones shared by two contacts | 0 exact, 0 after approximate E.164 |
| Address Book phones stored without `+` | 614 (iMessage stores every phone as E.164) |
| Address Book contacts that survive an Apple Contacts Disconnect | 536 of 550, 413 still carrying birthday, address or company |
| Contacts fusing two Address Book cards | 7 |
| Address Book contacts holding the same value under another source | 29 contacts, 66 copies |
| iMessage links to Address Book contacts | 3,183, on 29 contacts (1 Gmail link, 1 Apple Mail link) |
| Calendar-made contacts | 0 |
| Briefs / avg `citations_json` size | 364 rows / 2 bytes |

What the code does today:

- **The document** holds only `# name`, `organization · jobTitle · nickname`, and recent subjects (contactDocStore.ts:89).
- **Merging** happens only at ingest, on an exact identifier match, and joins the first match (upsert.ts:320-327).
- **Phones** go through two normalizers. Apple Contacts keeps the local form (connector.ts:146), iMessage writes E.164 (normalize.ts:26).
- **Apple Contacts identifiers** carry no source, and `wipeAppleContactsData` deletes only rows tagged `apple-contacts` (disconnect.ts:113).
- **Boot** re-imports Apple Contacts at every launch whenever the binding loads (index.ts:1386-1392). The Disconnect preference is never read.
- **iMessage entity resolution** always reads the Address Book (backfill-worker.ts:95-100) and writes card data under `source: 'apple-contacts'` with its own name and normalizer.
- **Card data is add-only.** Identifiers are never deleted (upsert.ts:365), and card fields are `COALESCE`d (upsert.ts:346).
- **Every card has two source-id rows:** the raw CNContact identifier (connector.ts:163) and `apple-contacts:<identifier>` (upsert.ts:360-363).

## 3. Decisions

| # | Decision | Choice |
|---|---|---|
| D2 | Scope | Everything Brief reads from Contacts.app, widened by D21.3 |
| D3 | Consolidation site | `consolidateContacts(db)` at the end of every `runBackfill`, before `enqueueAllBriefJobs` |
| D4 | A merged-away id | Move links and identifiers; delete the loser's Briefs and jobs, and Briefs citing `contact:<loserId>`; no alias table — **reversed 2026-09-22**: redirects are kept (`contact_id_redirects`) and references are repointed, not deleted |
| D5 | Phone formatting | `toE164(raw, region)` on libphonenumber-js; region from `app.getLocaleCountryCode()` |
| D7 | Later Address Book changes | Each Apple Contacts sync replaces card data and scrubs cards gone from Contacts.app |
| D8 | Apple Contacts Disconnect | Tag identifiers, reuse the hand-off, clear `metadata_json` and `avatar_uri` on survivors, keep the name |
| D9 | Two cards sharing a value | Never merge two Address Book cards — **reversed 2026-09-22**: a shared email or phone merges the Contact above the cards, with the reason shown and a one-click split |
| D10 | iMessage and the Address Book | Read it only while Apple Contacts is connected (`useAddressBook`) |
| D11 | Who writes card data | Only the Apple Contacts import; entity resolution emits a link |
| D12 | Identifiers in documents and search | Phones written three ways; a query term containing `@` becomes a quoted phrase (reverses `dec-1f5101ac` for `@`) |
| D14 | Upgrade | In-place migration; no contact deletes, no cursor changes; the 7 fused contacts stay fused (supersedes D6/D7's reset) |
| D15 | Boot | Apple Contacts syncs at boot only when `permissions.contacts === 'granted'`, like Calendar |
| D16 | Replace scope | Per contact, from the union of all its cards; the lowest card key supplies name and fields |
| D17 | iMessage renames | iMessage stubs never rename a contact (`selfNamed = 0`) |
| D18 | Copies under other sources | Kept when a value leaves a card (accepted shortcut `dec-1e0ed0d1`) |
| D19 | Import-time rules | A card not found by its key adopts the single non-card contact holding its email or phone; a stub matching 2+ cards creates no contact |
| D20.1 | Valid numbers | E.164 only when `isValid()` passes |
| D20.2 | Empty fetch | Zero cards: replace and scrub are skipped |
| D20.3 | Merge race | `mergeContacts` re-checks both contacts inside its transaction |
| D20.4 | Card key | `apple-contacts:<CNContact identifier>`; the raw row goes |
| D21.2 | Tests | `BRIEF_CONTACTS_FIXTURE` plus one e2e spec in this PR (supersedes D13) |
| D21.3 | More fields | Binding reads phone and email labels, name prefix and suffix, social profiles, IM handles, related names, dates |

Not taken: D21.1 (Apple Notes boot gate) and D21.4 (split the 7 fused contacts) were skipped, not recorded as TODOs.

## 4. Design

### 4.1 Data flow

```
FIRST LAUNCH AFTER UPGRADE (main, open())
  migration 009 (SQL only, in place)
    ├─ email/phone identifiers with source NULL  → source 'apple-contacts'   (UPDATE OR IGNORE, then drop leftovers)
    ├─ raw card source-ids (source 'apple-contacts', value NOT LIKE 'apple-contacts:%') → deleted
    └─ metadata_json, avatar_uri → NULL on contacts holding no apple-contacts source-id

BOOT BACKFILL (startBackfillAfterWindow → bootConnectorList(prefs, ...))
  apple-contacts   only when prefs.permissions.contacts === 'granted'                     D15
  imessage spec    useAddressBook = prefs.permissions.contacts === 'granted'                D10, D15
  every request    phoneRegion = app.getLocaleCountryCode()                                 D5

EVERY runBackfill(connector, { phoneRegion })
  batch ─▶ upsertBatch
     upsertContact(card)  key 'apple-contacts:<id>'; found → identity + new identifiers only
                          not found → adopt the ONE non-card contact holding its email/phone,
                          else insert                                                       D19, D20.4
     upsertContact(stub)  matches 2+ cards → no contact; imessage never renames             D17, D19
     upsertContent        resolveParticipant(toE164 / lowercase) → every card holding it,
                          else the single best match                                        D9
  connector.fullSnapshot (Apple Contacts), after the last batch:
     0 cards → log "[contacts] empty snapshot, skipped"                                     D20.2
     replaceCardData(db, snapshot)   per contact: apple-contacts emails/phones = union of its cards;
                                     name, fields, labels from the lowest card key          D16, D18
     scrubMissingCards(db, seenKeys) Disconnect scrub scoped to cards not returned          D7, D8
  consolidateContacts(db)
     step 0  rewrite any phone identifier whose value ≠ toE164(value, region)               D5
     step 1+ merge chains import could not see; mergeContacts re-checks existence           D3, D19, D20.3
  enqueueAllBriefJobs(db)

BEFORE EVERY qmd RESCAN   writeContactDocs ─▶ contact-md/<slug>-<hash16>.md                 D12, D21.3
SEARCH                    search(q) ─▶ toQmdQuery(q) ─▶ searchContent / searchContacts      D12
```

### 4.2 Phone formatter (D5, D20.1)

`src/shared/phone.ts`:

- **`toE164(raw, region)`:**
  - Strips a trailing parenthetical first (`+16174318466(smsfp)`, TODOS.md:555).
  - Parses with libphonenumber-js and returns `number.number` only when `isValid()` is true. Otherwise returns null.
  - An old 8-digit Brazilian mobile (`+55`, area code, 8 digits starting 6–9) is returned in its 9-digit form when libphonenumber's full metadata (`libphonenumber-js/max`) calls that a valid mobile and the old form not valid (normalize-br-mobile-ninth-digit, 2026-10). WhatsApp keeps the old form for numbers registered before the ninth digit.
  - An empty region (`getLocaleCountryCode()` can return `''`) parses only `+` numbers.
- **`storedPhone(raw, region)`** returns `toE164(...)` or the digits-only form (leading `+` kept). Digits-only never equals an E.164 value, so a bad parse can miss a merge but never cause one.
- **`phoneDocForms(e164)`** returns `[E.164, national format, national digits]`, e.g. `+15085551234`, `(508) 555-1234`, `5085551234`. It returns `[value]` for a digits-only value.
- **Callers:** `upsertContact`, `resolveParticipant`, `formatStoredIdentifiers` (step 0 below, moved out of consolidation in §11), and `renderContactDoc` via `phoneDocForms`.
  - `normalizePhone` (apple-contacts) is deleted.
  - `normalizeHandleToE164` survives only as entity resolution's phone/email/handle classifier, built on `toE164`.
- **Region transport:** main passes `phoneRegion` on every backfill request. In-process runs read `app` directly.

### 4.3 Migration 009, in place (D14, D20.4)

`src/db/migrations/009_contact_identifiers_in_place.sql`:

```sql
UPDATE OR IGNORE contact_identifiers
   SET source = 'apple-contacts'
 WHERE source IS NULL AND kind IN ('email', 'phone');
DELETE FROM contact_identifiers WHERE source IS NULL AND kind IN ('email', 'phone');
DELETE FROM contact_identifiers
 WHERE source = 'apple-contacts' AND kind = 'source-id' AND value NOT LIKE 'apple-contacts:%';
UPDATE contacts SET metadata_json = NULL, avatar_uri = NULL
 WHERE id NOT IN (SELECT contact_id FROM contact_identifiers
                   WHERE source = 'apple-contacts' AND kind = 'source-id');
```

- **Nothing is deleted from `contacts`.** No Brief and no link moves, and no cursor file is touched. There's no `onMigrated` hook for 009.
- **Phones:** stored values in the old local form are rewritten by `formatStoredIdentifiers` at the start of the first backfill. That pass is idempotent and runs every time, so a failure is retried at the next import instead of being lost in a one-shot hook.
- **Legacy `metadata_json`** shapes (`urls` joined by `\n`, `postalAddresses` joined by `\n\n`) stay readable by `renderContactDoc` until the first Apple Contacts sync rewrites them (4.8). The pre-backfill rescan still renders them.
- **Accepted by D14:** the 7 fused two-card contacts keep both card keys.

### 4.4 Address Book import and sync (D7, D9, D15, D16, D18, D19, D20.2, D20.4)

**Boot.** The boot list moves into a pure `bootConnectorList(prefs, env, files)` in `src/main/bootConnectors.ts` so a unit test can pin it.

- Apple Contacts is included only when `permissions.contacts === 'granted'`, mirroring Calendar at index.ts:1402-1404.
- Connect writes the preference at index.ts:1846, and Disconnect resets it at index.ts:2211.
- The reference profile's preference is `granted`, so its next launch still syncs.

**Connector** (`src/connectors/apple-contacts/connector.ts`):

- Emits one ConnectorContact per card with `id: 'apple-contacts:<identifier>'` and no raw source-id row.
- Emails (trimmed, lowercased) and raw phones carry `source: 'apple-contacts'`.
- Labeled fields go into `metadata` (4.10).
- Declares `readonly fullSnapshot = true`. That is a new optional member of `Connector` in `src/connectors/types.ts`, documented as "backfill yields the complete source on every run".

**`upsertContact` for a card:**

- Looks up the contact by its card key only.
- Found: inserts new identifiers (`INSERT OR IGNORE`, phones via `storedPhone`). Name, fields and avatar are left for `replaceCardData`, so fused contacts don't flip mid-import.
- Not found: finds non-card contacts holding any of its emails or phones. Exactly one gets adopted: the card key is added and it becomes the card's contact. Otherwise a new row is inserted with the card's name.
- Never matches another card (D9).

**`upsertContact` for a stub** (any other source):

- Two or more matching cards: creates no contact and returns null. Its content still links through `resolveParticipant`.
- One matching card: joins it.
- Otherwise: first match, or a new row.
- `imessage` passes `selfNamed = 0`, like `apple-calendar` (D17).
- The existing placeholder rules stay (upsert.ts:302-309).

**`resolveParticipant`** returns every card contact holding the identifier, else the single best match as today. `upsertContent` links each.

**After the last batch of a `fullSnapshot` connector**, in `src/index/cardSync.ts`:

1. **Zero cards:** log `[contacts] empty snapshot, skipped` and stop (D20.2).
2. **`replaceCardData(db, snapshot)`:** group the snapshot's cards by contact.
   - For each contact, the `apple-contacts` emails and phones become the union of its cards' values; others are deleted.
   - `display_name` (placeholder rules still apply), `metadata_json` and `avatar_uri` come from the card with the lowest card key, replaced outright, never `COALESCE`d.
   - Mark the deletion in code: `gstack-shortcut(dec-1e0ed0d1)`. A value removed from a card stays on the contact through another source's copy. Upgrade when a removed or reassigned number shows on the wrong person or attaches a new text to them. Fix: delete every copy on the contact of a value that carried the `apple-contacts` tag before the replace and is gone after (D18).
3. **`scrubMissingCards(db, seenKeys)`:** for each contact holding a card key the snapshot did not return, apply `wipeAppleContactsData(db, [contactId])` (4.6). A partial fetch is not guarded (D7). A missing card is scrubbed, keeps its message links through the hand-off, and is re-imported at the next launch under its same key.

### 4.5 Consolidation (D3, D4, D9, D19, D20.3)

`src/index/consolidate.ts`, `consolidateContacts(db)` (as built, §11: step 0 is `formatStoredIdentifiers`, run once before the batches):

- **Step 0.** Rewrite each phone identifier whose value differs from `storedPhone(value, region)`, using `UPDATE OR IGNORE`, then delete the rows left behind by a collision.
- **Step 1.** Two contacts share an edge when they hold the same email (lowercased) or phone. A "card" is a contact holding an `apple-contacts:` source-id.
- **Step 2.** A stub whose neighbours include exactly one card merges into that card. This covers a card that later gains a phone an existing stub already holds.
- **Step 3.** Connected components of stubs with no card neighbour merge into their oldest member (`created_at`, then `id`). This covers a stub arriving with an email matching stub X and a phone matching stub Y.
- **Step 4.** Repeat until a pass merges nothing. A stub with 2+ card neighbours and any two cards are left alone.

`mergeContacts(db, survivorId, loserId)`, one `IMMEDIATE` transaction:

1. **Re-check** that both ids still exist; skip the pair if not (D20.3).
2. **Links:** `content_contacts` and `group_contacts` get `INSERT OR IGNORE ... SELECT` onto the survivor, then the loser's rows are deleted.
3. **Identifiers:** `contact_identifiers` get `UPDATE OR IGNORE` onto the survivor, then the loser's leftovers are deleted.
4. **Briefs:** delete the loser's `briefs` and `brief_jobs`, and any `briefs` whose `citations_json` names `"contact:<loserId>"`.
5. **The survivor** keeps its name unless the name is a placeholder, and keeps its card fields.
6. **Delete the loser row.** Its document is pruned by the next `writeContactDocs`.

### 4.6 Apple Contacts Disconnect (D8)

`wipeAppleContactsData(db, contactIds?)`:

- **Hand-off:** `handOffLinkedIdentifiers(db, source, contactIds?)` is extracted from `wipeContentSourceData` (disconnect.ts:72-80). An `apple-contacts` email or phone on a contact that other sources' rows link to is re-tagged to the linking source.
- **Delete** the remaining `apple-contacts` identifiers, card keys included.
- **Clear** `metadata_json` and `avatar_uri` on contacts that held a card. `display_name` stays.
- **Orphans:** delete contacts with no identifiers and no links.
- **Call sites:** `brief:disconnectConnector` passes no ids. `scrubMissingCards` passes the missing cards' contacts.

After D15, a Disconnect also stops the next launch from re-importing, and after D10 and D17 the iMessage import neither re-adds Address Book data nor renames the kept names.

### 4.7 iMessage entity resolution (D10, D11, D17, D20.4)

- **Flag transport:** `BackfillSpec` for `imessage` and `ImessageConnectorOptions` gain `useAddressBook: boolean`. It is set from `permissions.contacts === 'granted'` at index.ts:1465, 1961 and 1990, and in the in-process constructions.
- **Disconnected:** when `useAddressBook` is false, `resolveHandle` makes no native call and every handle is a plain stub.
- **Exactly one matching card:** `resolveHandle` returns `{ id: 'imessage:<handle>', source: 'imessage', displayName: <handle>, identifiers: [<handle identifier, source imessage>, { kind: 'source-id', value: 'apple-contacts:<identifier>', source: 'apple-contacts' }] }`.
- **Deleted:** `displayNameOf` and `identifiersFromRawContact`.

### 4.8 Document format (D2, D12, D21.3)

```
# Anna Lopez
Name: Dr. Anna Maria Lopez Jr.
Acme Corp · Finance Director · Finance · Annie
Email (work): anna@acme.com
Email (home): anna.lopez@gmail.com
Email: anna@example.org
Phone (mobile): +15085551234 · (508) 555-1234 · 5085551234
Handle: anna-handle
Birthday: March 4
Date (anniversary): 2010-06-12
Related (sister): Maria Lopez
Social (LinkedIn): annalopez
IM (Skype): anna.lopez
Address: 221 Five Corners Rd, Centerville MA 02632
URL: https://example.org/anna
Recent conversations:
- Re: Q3 launch: final numbers
```

- **Heading:** `display_name`. A `Name:` line appears only when a prefix or suffix exists.
- **Card line:** `organization · jobTitle · department · nickname`, whichever exist.
- **Email and Phone:** card values in card order with their label, then other sources' values (deduplicated by value) with no label. Each phone renders `phoneDocForms`. `Handle:` lists `handle` identifiers.
- **Birthday and Date:** a stored year of `0000` renders month and day with English month names from a constant array.
- **Address:** each postal address is one line, internal newlines joined with `, `. Every value passes `oneLine`, every line but the card line starts with a label, and the card line loses leading Markdown, so no value can open a second `#` heading.
- **A Calendar-made contact:** heading, `Email:` and its meetings.
- **A stub:** its identifiers and recent conversations.
- **Loading:** `listContactDocSources` adds ONE identifiers query (`WHERE kind IN ('email','phone','handle') ORDER BY contact_id, kind, id`), grouped in JS.
- **Legacy shape:** string `urls`/`postalAddresses` still render until the first sync (4.3).

### 4.9 Search (D12)

`toQmdQuery(query)` in `src/db/search.ts`, applied once to `trimmed` before both qmd asks (search.ts:147-151):

- **Rewrite:** a whitespace-separated term containing `@` becomes a quoted phrase of its letter-and-digit parts (`anna@acme.com` becomes `"anna acme com"`). A leading `-` stays outside the quotes, a term already inside quotes is untouched, and a term with no parts is dropped.
- **Highlighting** is unchanged (`queryTerms`, markTerms.ts:61).
- **The shortcut comment** at search.ts:236-247 narrows to URL and colon terms.
- **The pinned test** at qmd-fixture-integration.test.ts:245 flips for the email address, and URL and colon terms still find nothing.

### 4.10 Contacts binding extension (D21.3)

> Task 17.10 of `add-browser-session-sources` removed this binding. The text records the earlier design.

`src/connectors/apple-contacts/native/src/contacts.mm`:

- **§2 readers:**
  - One `LabeledValues` helper returns `{ label, value }` arrays, with built-in labels passed through `[CNLabeledValue localizedStringForLabel:]`, custom labels verbatim and no label as `null`.
  - `emailAddresses` and `phoneNumbers` become labeled arrays.
  - New readers: `namePrefix`, `nameSuffix`, `socialProfiles` (`{ label, service, username, url }`), `instantMessageAddresses` (`{ label, service, username }`), `contactRelations` (`{ label, name }`) and `dates` (`{ label, date }`).
  - `BirthdayValue` and `dates` share one `DateComponentsString` helper.
- **§4 `AllReadableKeys()`** gains `CNContactNamePrefixKey`, `CNContactNameSuffixKey`, `CNContactSocialProfilesKey`, `CNContactInstantMessageAddressesKey`, `CNContactRelationsKey` and `CNContactDatesKey`.
  - Every new reader checks `isKeyAvailable:` first, as `ImageDataValue` does.
  - Reading an unfetched property raises `CNPropertyNotFetchedException` and kills the whole fetch.
- **Types:** `native/index.ts` `RawContact` is updated to match. `ConnectorContact.metadata` becomes a typed `ContactCardFields` in `src/shared/types.ts`, with optional strings and labeled arrays. No other connector sets it.
- **Rebuild:** `npm run rebuild:electron` rebuilds `brief-apple-contacts-native`. Brief-Dev.app is not re-signed, so the Contacts grant stays.
- **Verification is manual.** Run Brief-Dev on the real profile and confirm the card count is unchanged and a card with a social profile renders it. The fixture cannot exercise the Objective-C.
- **Out:** the Notes field, which needs the `com.apple.developer.contacts.notes` entitlement, and labels on addresses and URLs.

### 4.11 Contacts fixture and e2e (D21.2)

> Task 17.10 of `add-browser-session-sources` removed this fake address book. `BRIEF_CONTACTS_FIXTURE` now selects the fixture iCloud Contacts pages (`src/connectors/apple-contacts/browser/__fixtures__/contactsWeb.ts`). The text records the earlier design.

**Fake address book:** `src/connectors/apple-contacts/test-fixtures.ts` exports `createContactsFixture(): NativeContacts`.

- **Anna Maria Lopez:** prefix `Dr.`, work email, mobile `+14155551234` (the imsg stub's chat 1), a second phone, a birthday with no year, a LinkedIn profile, a sister, an anniversary.
- **Alice Chen:** `alice@example.com` (the imsg stub's chat 2).
- **Sam Park and Jo Park:** both hold home `(617) 555-0100`.
- **A `+55` number.**
- **Second `fetchAllContacts()`:** drops Anna's second phone.
- **Stubs:** `getAuthStatus` is `authorized`, predicates filter the same cards, `subscribeChanges` does nothing, and `getCurrentUserMe` is null.

**Wiring:**

- `BRIEF_CONTACTS_FIXTURE=1` is honored only when `isDev`.
- `fixtureActiveFor` returns true for `apple-contacts` when it is on, and for `imessage` when either the iMessage or the Contacts fixture is on, so entity resolution sees the fake book in-process. That follows the per-spec rule at index.ts:975-1003.
- `safeLoadNative()` returns the fixture.
- The Contacts Connect path skips `requestContactsAccess` and writes `permissions.contacts = 'granted'`, like the Calendar bypass at index.ts:1900.
- `scripts/dev-launch.cjs` `FORWARD` gains `BRIEF_CONTACTS_FIXTURE`.

**`e2e/contact-docs.spec.ts`**, with `BRIEF_CONTACTS_FIXTURE=1`, `BRIEF_IMESSAGE_FIXTURE=1` and its own userData:

1. Connect Apple Contacts, then iMessage.
2. Anna's contact-md document holds `Name: Dr. Anna Maria Lopez`, `Email (work):`, `Phone (mobile): +14155551234 · (415) 555-1234 · 4155551234`, `Birthday:` with no year, and the `Related`, `Social` and `Date` lines. Sam and Jo are two contacts, and the landline is in both documents.
3. Search `(415) 555-1234` and `alice@example.com` after `contentStatus === 'ok'` (the `searchUntil` pattern). The contacts results include Anna and Alice.
4. Connect Apple Contacts again (second fetch). Anna's document no longer lists the dropped phone.
5. Disconnect Apple Contacts, then relaunch on the same profile:
   - Apple Contacts is not connected.
   - No document holds a `Birthday`, `Related`, `Social` or labeled `Email` line.
   - Anna's heading is still `Anna Lopez`, not `+14155551234`.
   - The iMessage import added no `apple-contacts` identifiers.

## 5. NOT in scope

- **Apple Notes re-importing after Disconnect** (index.ts:1393-1397): seen during D15, skipped by the user (D21.1).
- **Splitting the 7 fused two-card contacts:** D14 kept them fused, and D21.4 skipped the follow-up.
- **Removing other-source copies of a value removed from a card:** D18, shortcut `dec-1e0ed0d1`.
- **A guard against a partial (non-empty) Address Book fetch:** D7. Only the empty case is guarded (D20.2).
- **An alias table, or undoing and splitting a merge:** D4.
- **Merging by name without a shared identifier.**
- **Driving Apple Contacts `watch()`:** changes arrive at launch and on Connect.
- **The Notes field; labels on addresses and URLs.**
- **A Gmail or Apple Mail sender whose From name is the bare address still renaming a contact:** D17 ceiling, logged.
- **URL and colon search terms still finding nothing:** `dec-1f5101ac`, narrowed.
- **An upper time bound on document subjects:** `dec-320080c7`.
- **Distribution:** no new artifact.

## 6. What already exists and is reused

| Existing | Reused how |
|---|---|
| `upsertContact` exact-identifier merge and placeholder rename rules | Kept; lookup gains card key, adoption and the 2+ cards rule |
| `wipeContentSourceData` hand-off (disconnect.ts:72-80) | Extracted as `handOffLinkedIdentifiers`, used by the Apple Contacts wipe and `scrubMissingCards` |
| Calendar boot gate (index.ts:1402-1404) | Same shape for Apple Contacts |
| `fixtureActiveFor` per-spec routing, `createCalendarFixture`, the Calendar Connect bypass | Same pattern for the Contacts fixture |
| `writeContactDocs`, atomic write, byte-compare skip, prune | Kept; a loser's document is pruned with no new code |
| contacts.mm §2 reader / §4 key discipline, `isKeyAvailable:` in `ImageDataValue` | Every new field follows it |
| Brief worker `entity_missing` (worker.ts:141-144) | Handles a job queued for a loser |
| qmd-fixture-integration harness over `briefContacts` | Extended with phone and email search |
| `searchUntil` e2e helper (increment-11) | Used before asserting search results |

## 7. Tests (unit, integration, and one e2e spec)

```
CODE PATHS                                                             STATUS
[+] src/shared/phone.ts
  ├─ toE164: +E.164; US local with region US; +55; +62; isValid false → null     [GAP]
  ├─ toE164: empty region; junk; (smsfp) suffix                                   [GAP]
  └─ storedPhone digits-only fallback; phoneDocForms three forms                  [GAP]
[+] migration 009 (src/db/migration.test.ts pattern)
  ├─ populated v8: NULL email/phone → apple-contacts, collision dropped           [GAP]
  ├─ raw card source-ids gone, prefixed kept; stray metadata cleared              [GAP]
  └─ no contact, link, Brief or cursor touched; fresh database no-op              [GAP]
[+] src/main/bootConnectors.ts
  └─ apple-contacts only when contacts pref granted; useAddressBook follows it    [GAP][REGRESSION]
[+] src/index/upsert.ts
  ├─ card found by prefixed key only; two cards on one landline = two contacts    [GAP][REGRESSION]
  ├─ card not found adopts its single non-card contact; 2 candidates → new row    [GAP]
  ├─ stub matching 2+ cards creates no contact; content links both cards          [GAP]
  ├─ imessage stub never renames; rename rules upsert.test.ts:433-476             [★★★ TESTED, must stay green]
  ├─ card batch writes identity only (no name/field flip mid-import)              [GAP]
  └─ resolveParticipant: local-form participant resolves via storedPhone          [GAP]
[+] src/index/cardSync.ts
  ├─ empty snapshot skipped with log                                              [GAP]
  ├─ replaceCardData: union of fused cards kept; removed value dropped; lowest key names   [GAP]
  ├─ replaceCardData: fields replaced, cleared field disappears                    [GAP]
  └─ scrubMissingCards: missing card scrubbed, links kept via hand-off             [GAP]
[+] src/index/consolidate.ts
  ├─ step 0 rewrites local phones; idempotent                                     [GAP]
  ├─ stub gains single-card neighbour → merged; stub between two cards stays      [GAP]
  ├─ stub bridging two stubs → one contact, repeated until stable                 [GAP]
  ├─ merge moves links, group links, identifiers (unique-index collision)         [GAP]
  ├─ loser Briefs, jobs and Briefs citing contact:<loser> deleted                 [GAP]
  └─ survivor deleted on a second connection mid-pass → pair skipped              [GAP]
[+] src/index/orchestrator.ts
  └─ fullSnapshot sync then consolidation run before enqueueAllBriefJobs          [GAP]
[+] src/connectors/apple-contacts/connector.test.ts:105-243        [★★ TESTED → rewrite: key, tags, labeled fields, fullSnapshot]
[+] src/connectors/imessage/entity-resolution.test.ts:36-189        [★★★ TESTED → rewrite: link only]
  └─ useAddressBook false: native never called                                    [GAP]
[+] src/main/backfill-worker.test.ts
  └─ useAddressBook and phoneRegion reach the connector and runBackfill           [GAP]
[+] src/db/disconnect.test.ts:61-137                               [★★ TESTED → extend]
  ├─ Gmail-only-linked contact keeps its links (hand-off)                         [GAP][REGRESSION]
  ├─ survivors lose metadata_json and avatar_uri, keep the name                   [GAP]
  └─ scoped variant touches only the given contacts                               [GAP]
[+] src/main/contactDocStore.test.ts:22 "and nothing else"          [★★★ TESTED → rewrite for the new format]
  ├─ every field with labels in order; empty ones omitted; Name line only with prefix/suffix   [GAP]
  ├─ birthday and dates without a year; Calendar-made contact: Email only         [GAP]
  ├─ legacy string urls/postalAddresses still render                              [GAP]
  └─ identifiers deduplicated; one identifiers query for any contact count        [GAP]
[+] src/db/search.ts toQmdQuery: @ term, negation, quoted input, lone @            [GAP]
[+] contacts.mm readers                                           [MANUAL: real-profile Brief-Dev run, 4.10]

USER FLOWS                                                             STATUS
[+] Upgrade launch: migration 009, boot sync, consolidation rewrites phones      [GAP → integration: v8 DB + fake binding]
[+] Paste a phone in any typed form, or an email → contact found                  [GAP → qmd-fixture-integration, real qmd]
[+] Disconnect Apple Contacts → iMessage backfill → no Address Book data           [GAP → integration + →E2E]
[+] Connect, card edit on second fetch, Disconnect, relaunch                        [GAP →E2E e2e/contact-docs.spec.ts]
[+] Reconnect Apple Contacts → cards adopt their handed-off stubs                  [GAP → integration]

COVERAGE: 5 existing test groups carry over or are rewritten; every GAP above is a planned test.
E2E: 1 spec. Manual: native readers on the real profile.
```

## 8. Failure modes

| New codepath | Realistic failure | Test | Handling | What the user sees |
|---|---|---|---|---|
| `bootConnectorList` | Preference says `granted` but a bundle rebuild orphaned the TCC grant | existing connector init tests | `initialize()` requests access; the fetch rejects → status `error` | Settings shows the Contacts error, as today |
| `toE164` | Region is `''` | yes | Only `+` numbers parse | Nothing; some merges are missed |
| `toE164` | A number fails `isValid()` (new range) | yes | Digits-only | Nothing; that number doesn't merge |
| Migration 009 | `UPDATE OR IGNORE` collision leaves a NULL row | yes | Deleted by the next statement | Nothing |
| `formatStoredIdentifiers` | Throws mid-pass | yes (idempotent rerun) | Import errors; the next import retries | Settings error for that launch |
| `mergeContacts` | Survivor deleted by a concurrent Disconnect | yes | Pair skipped (D20.3) | Nothing |
| `mergeContacts` | Brief job already past `getBriefInputs` writes for the loser | no | none | Nothing; the row is never read, at most 3 kept |
| `replaceCardData` | Two fused cards | yes | Union of both | Both numbers keep linking |
| `replaceCardData` | Value removed from a card, copy under iMessage | yes (documents the ceiling) | Kept (D18) | The number still shows and links, as accepted |
| Empty snapshot | iCloud contacts switched off | yes | Skipped (D20.2) | Nothing |
| `scrubMissingCards` | Partial iCloud fetch | yes | Hand-off keeps links | Missing people lose fields until the next launch (D7) |
| Native readers | A new reader runs without its key in `AllReadableKeys()` | manual only | `isKeyAvailable:` guard | Without the guard, every Contacts fetch fails; with it, that field is empty |
| Native labels | Built-in labels localize to the Mac's language | manual | Accepted | Search matches labels in that language |
| Fixture | Flag set in a packaged build | yes | `isDev` gate | Nothing |
| e2e search | qmd not ready | spec | `searchUntil` waits for `contentStatus === 'ok'` | Nothing |

No critical gaps. The one silent, untested path (an orphan Brief row) is never read. The native readers are guarded and verified by hand.

## 9. Parallelization

| Step | Modules | Depends on |
|---|---|---|
| S1 phone formatter | src/shared | none |
| S2 migration 009 | src/db/migrations | none |
| S3 upsert, cardSync, consolidate, orchestrator | src/index | S1, S5 |
| S4 native binding | src/connectors/apple-contacts/native | none |
| S5 connector, Connector type, card field types | src/connectors, src/shared/types | S4 |
| S6 entity resolution | src/connectors/imessage | S1 |
| S7 boot list, spec, worker and main wiring | src/main | S3, S6 |
| S8 Disconnect scrub | src/db (disconnect.ts) | none |
| S9 document format | src/main (contactDocStore.ts), src/db (contacts.ts) | S1, S5 |
| S10 search rewrite | src/db (search.ts), src/main (qmd test) | none |
| S11 Contacts fixture and e2e | src/connectors/apple-contacts, src/main, scripts, e2e | S5, S7 |
| S12 docs and diagrams | CLAUDE.md, docs/designs, file headers, TODOS.md | all |

**Lanes:**

- **Lane A:** S4, then S5, then S9.
- **Lane B:** S1, then S6.
- **Lane C:** S2 and S8.
- **Lane D:** S10.

**Order:** launch A, B, C and D in parallel. Then S3, then S7, then S11, then S12.

**Conflict flags:**

- S7 and S11 both edit `src/main/index.ts`; run them in order.
- S3 imports `handOffLinkedIdentifiers` from S8; land S8 first or stub the import.
- Lanes A (S9) and D (S10) both touch `src/db/` in different files, which is a low risk.

## 10. Implementation tasks

- [x] **T1 (P1, human: ~3h / CC: ~15min)** phone: `toE164`, `storedPhone`, `phoneDocForms` with `isValid()`
  - Surfaced by: D5, D20.1. Files: src/shared/phone.ts, src/shared/phone.test.ts, package.json. Verify: `npx vitest run src/shared/phone.test.ts`
- [x] **T2 (P1, human: ~3h / CC: ~20min)** db: migration 009 in place
  - Surfaced by: D14, D20.4. Files: src/db/migrations/009_contact_identifiers_in_place.sql, src/db/migration.test.ts. Verify: `npx vitest run src/db/migration.test.ts`
- [x] **T3 (P1, human: ~1d / CC: ~40min)** index: card key lookup, adoption, no stub for 2+ cards, iMessage never renames, identity-only card batches, `storedPhone` at write, multi-card `resolveParticipant`
  - Surfaced by: D9, D17, D19, D20.4. Files: src/index/upsert.ts, src/index/upsert.test.ts. Verify: `npx vitest run src/index/upsert.test.ts`
- [x] **T4 (P1, human: ~1d / CC: ~45min)** index: `replaceCardData`, `scrubMissingCards`, empty-snapshot skip, `fullSnapshot`, shortcut marker `dec-1e0ed0d1`
  - Surfaced by: D7, D16, D18, D20.2. Files: src/index/cardSync.ts (+test), src/index/orchestrator.ts (+test), src/connectors/types.ts. Verify: `npx vitest run src/index`
- [x] **T5 (P1, human: ~1d / CC: ~45min)** index: `consolidateContacts` (phone rewrite, chains) and `mergeContacts` (Brief cleanup, existence re-check)
  - Surfaced by: D3, D4, D19, D20.3. Files: src/index/consolidate.ts, src/index/consolidate.test.ts. Verify: `npx vitest run src/index/consolidate.test.ts`
- [x] **T6 (P1, human: ~4h / CC: ~25min)** connectors: Apple Contacts key, tags, labeled `ContactCardFields`, `fullSnapshot`; delete `normalizePhone`
  - Surfaced by: D8, D11, D20.4, D21.3. Files: src/connectors/apple-contacts/connector.ts (+test), src/shared/types.ts. Verify: `npx vitest run src/connectors/apple-contacts`
- [x] **T7 (P1, human: ~1d / CC: ~45min)** native: labels, prefix and suffix, social, IM, relations, dates; `isKeyAvailable:` guards; shared date helper
  - Surfaced by: D21.3. Files: src/connectors/apple-contacts/native/src/contacts.mm, native/index.ts. Verify: `npm run rebuild:electron`, then a real-profile Brief-Dev run (4.10)
- [x] **T8 (P1, human: ~4h / CC: ~30min)** iMessage: link-only resolution, `useAddressBook`, `phoneRegion` through spec and worker
  - Surfaced by: D5, D10, D11. Files: src/connectors/imessage/entity-resolution.ts (+test), src/connectors/imessage/connector.ts, src/main/backfill-protocol.ts, src/main/backfill-worker.ts (+test). Verify: `npx vitest run src/connectors/imessage src/main/backfill-worker.test.ts`
- [x] **T9 (P1, human: ~4h / CC: ~25min)** main: `bootConnectorList` with the Contacts preference gate; `useAddressBook` at three call sites
  - Surfaced by: D15. Files: src/main/bootConnectors.ts (+test), src/main/index.ts. Verify: `npx vitest run src/main/bootConnectors.test.ts`
- [x] **T10 (P1, human: ~3h / CC: ~20min)** db: `handOffLinkedIdentifiers`, field clearing, scoped Apple Contacts wipe
  - Surfaced by: D8. Files: src/db/disconnect.ts, src/db/disconnect.test.ts. Verify: `npx vitest run src/db/disconnect.test.ts`
- [x] **T11 (P1, human: ~5h / CC: ~35min)** documents: every field with labels, phone forms, legacy shapes, one identifiers query
  - Surfaced by: D2, D12, D21.3. Files: src/main/contactDocStore.ts (+test), src/db/contacts.ts (+test). Verify: `npx vitest run src/main/contactDocStore.test.ts src/db/contacts.test.ts`
- [x] **T12 (P2, human: ~3h / CC: ~20min)** search: `@` term rewrite, flip pinned test, narrow shortcut comment
  - Surfaced by: D12. Files: src/db/search.ts, src/db/search.test.ts, src/main/qmd-fixture-integration.test.ts. Verify: `npx vitest run src/db/search.test.ts src/main/qmd-fixture-integration.test.ts`
- [x] **T13 (P1, human: ~2d / CC: ~1.5h)** fixture and e2e: `createContactsFixture`, `fixtureActiveFor`, Connect bypass, FORWARD, e2e spec
  - Surfaced by: D21.2. Files: src/connectors/apple-contacts/test-fixtures.ts, src/main/index.ts, scripts/dev-launch.cjs, e2e/contact-docs.spec.ts. Verify: `npm run test:e2e`
- [x] **T14 (P1, human: ~4h / CC: ~30min)** integration: Disconnect then iMessage import holds no Address Book data; reconnect adoption; phone and email search on real qmd
  - Surfaced by: Section 3. Files: src/index/contacts-flow.test.ts, src/main/qmd-fixture-integration.test.ts. Verify: `npm test`
  - Status (2026-09-14): done in the pre-landing review: `src/index/contacts-flow.test.ts` runs Disconnect, a partial sync, Reconnect and a shared landline through runBackfill.
- [x] **T15 (P2, human: ~3h / CC: ~20min)** docs: CLAUDE.md (key files, Testing, core rule 3 fixture list), qmd-adoption.md §3, headers in contactDocStore / upsert / entity-resolution / disconnect, TODOS.md:555 to Completed
  - Surfaced by: Section 2. Verify: `npm run check`

## 11. Implementation notes (2026-09-14)

Where the code differs from sections 4 to 10, and why.

- **Migration 009 also rebuilds `idx_contact_identifiers_unique` per contact.** 001 indexed `(kind, value, source)`, so two cards could never both hold a shared home phone under `apple-contacts`: the second row was silently ignored, which made D9's "a text from a shared landline links to every card holding it" impossible. The index is rebuilt before the re-tag, so the re-tag collides only with a twin on the same contact.
- **Card batches still write name, fields and photo.** That keeps `upsertBatch` self-sufficient; its existing rename tests call it directly. `syncCardSnapshot` then re-settles each contact from its lowest card key and removes what the cards no longer list, so the end state is the one §4.4 describes.
- **Stored phones are reformatted by `formatStoredIdentifiers`.** It runs once, at the start of `runBackfill`, so this run's participants match rows older imports stored. It lowercases stored emails too.
- **`normalizeHandleToE164(handle, region)` is rebuilt on `toE164`,** so the codebase keeps one phone formatter.
- **Apple Contacts renames only through its authoritative branch.** A card's `(No name)` never blanks a name a sender gave.

### Real-profile run (2026-09-14)

The §4.10 manual check, on the reference profile, with the worktree running through `npm run dev`:

- **Migration 009:** schema 9, no email or phone without a source, no raw card source-id, and the unique index is per contact. Identifiers went from 3,349 to 2,742: 558 raw card ids and 52 duplicate Address Book rows removed, 3 added by a new iMessage contact. No contact was deleted.
- **Phones:** 495 stored in local form before, 10 after. The 10 are short codes that are not valid numbers.
- **Apple Contacts:** 558 cards read on 551 contacts, the same as before. `build-dev-app.sh` took its fast path, so the bundle was not re-signed and the Contacts grant held.
- **Documents:** before the run no document had an email, phone or card field. After it, 344 carry an unlabeled Email line and 75 a labeled one, 324 an unlabeled Phone line and 506 a labeled one, 36 a Birthday, 45 IM, 1 Social, 77 Address and 18 URL. 15 hold only a name: cards with no email or phone.
- **Native readers, checked against the Address Book database** (`AddressBook-v22.abcddb`, opened read-only): social profiles 1 of 1, messaging addresses 48 rows on 45 contacts, related names 0 of 0, custom dates 0 of 0, name prefixes and suffixes 0 of 0, birthdays 36 of 37. The related-name and date readers have no real data on this profile yet.
- **Consolidation merged nothing.** After formatting, the only values on two contacts are two phones held by two separate cards for one person, which D9 keeps apart.
- **Two-card contacts (D16, D21.4):** of the 7, two now show their lower-keyed card's name, one changing from a company name to a person's, and one lost a birthday that only its other card holds.
- **Calendar:** none of the 103 events has an organizer or attendees, so no invite-made contact exists on this profile. That rule is covered by tests only.
- **Log:** no ERROR or WARN line in `main.log`. qmd updated 543 contact documents and embedding finished.
- **Not written, by choice:** the §7 test that `backfill-worker.ts` hands `useAddressBook` and `phoneRegion` to the connector and `runBackfill`.

### Pre-landing review fixes (2026-09-14)

`/review` reproduced three identity bugs and found more. What changed:

- **Former-card markers** (`dec-99fe6597`, changes part of D8). An Apple Contacts Disconnect, or a scrub of a card a sync no longer finds, keeps the card key under source `apple-contacts-former`. Consolidation and linking treat it like a card, and Reconnect or the next full sync finds the same contact by it. Before, the next consolidation after a Disconnect or a partial sync merged two people who shared a landline, and Reconnect duplicated them. A marker never keeps a contact that nothing links to.
- **Shared numbers.** runBackfill holds an Address Book snapshot until its last batch. A card adopts an existing contact only through a value no other card of the snapshot holds, and consolidation spreads a stub that reaches several cards through the value they all hold: its links and groups go to each card.
- **A card key from iMessage** only finds its card. A key no contact holds is dropped, so it can no longer land on another card that holds the handle's number.
- **Digits-only phones** never join two contacts in consolidation.
- **Migration 010** makes every source-id unique across contacts and drops `idx_contact_identifiers_contact`. `formatStoredIdentifiers` repeats 009's repairs on every sync, because a build from before 009 opened on the same profile writes those rows again, and it now runs once per backfill.
- **Contact documents:** the card line loses leading Markdown, and the digit form of a phone keeps its trunk prefix (`02079460018`).
- **Accepted shortcuts:** `dec-77ea44ca` (no boot scrub for profiles disconnected before this work), `dec-28333324` (a Disconnect does not cancel a running import), `dec-d65e8c7a` (the hand-off keeps every Address Book value of a linked contact), `dec-3a33b9f9` (a Brief in flight for a merged contact is still written), `dec-0946f0a6` (statements prepared per call).

### Ship review fixes (2026-09-14)

`/ship`'s review found more identity gaps. The fixes chosen:

- **A card under a new Contacts id keeps its contact.** runBackfill passes each card upsert the snapshot's card keys with its shared values (`CardSnapshot`). A new card takes over the one contact holding its unshared emails or phones when every card key that contact holds, live or former, is missing from the snapshot and the contact has the card's name, and the old keys go. The name check came from the fix review: a partial fetch also looks like cards that went away, and without it a new card sharing a missed person's number took over that person, so the missed card came back as an empty contact. Before, a card moved to another account, or deleted and re-created, became a second contact, and every new text linked to both. The accepted cost: a new card with a vanished card's name and one of its unique values inherits that person's history. If the vanished card was only missed by a partial fetch, it comes back as a second, empty contact and new texts link to both. A card moved and renamed in the same sync, or a card with no name, gets no takeover and shows as a former card plus a new contact.
- **Merge and spread check card status inside their own transaction,** so a contact that a Contacts sync adopted after the pass planned never merges into another card.
- **Only a whole stub spreads:** every card it reaches holds every email, phone and handle it holds. A stub holding anything else stays, with that value and its name.
- **A sender's own name never renames a contact holding any Address Book row,** a former-card marker included.
- **`formatStoredIdentifiers` parses phones before its transaction opens,** and card adoption no longer scans every card holder with `NOT IN`.
- **One definition per rule:** card-key SQL comes from `contactCards.ts` everywhere, the placeholder-name rule from `contactNames.ts`, and merge and spread share one link-copy helper.
- **Not fixed, by choice:** repairs for rows a build from before this work writes on a shared profile (a live key next to a former marker, a contact holding only a marker), older builds' US-only phone forms, and a two-card contact whose missing card loses its key without a marker. The reference profile has none of the first three. A card deleted for good still collects texts as a former card (TODOS.md P2).

## GSTACK REVIEW REPORT

| Review | Trigger | Why | Runs | Status | Findings |
|--------|---------|-----|------|--------|----------|
| CEO Review | `/plan-ceo-review` | Scope & strategy | 0 | — | — |
| Codex Review | `/codex review` | Independent 2nd opinion | 0 | — | — |
| Eng Review | `/plan-eng-review` | Architecture & tests (required) | 1 | CLEAR (PLAN) | 20 issues (7 architecture, 2 code quality, 1 test strategy, 10 confirmed from the outside voice), 0 critical gaps |
| Design Review | `/plan-design-review` | UI/UX gaps | 0 | — | — |
| DX Review | `/plan-devex-review` | Developer experience gaps | 0 | — | — |

- **VERDICT:** ENG CLEARED — ready to implement. The outside voice ran as a Claude subagent because Codex is not installed. Two of its 12 findings were refuted by measured data, and the rest were decided in D14 to D20.

NO UNRESOLVED DECISIONS
