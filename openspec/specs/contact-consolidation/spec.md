# Contact Consolidation Specification

## Purpose

Gather the identities Brief has imported — card identifiers and the email addresses,
phone numbers and handles that appear as participants — into one Contact per person,
with the reasoning visible and every automatic decision reversible by the user.

## Requirements

### Requirement: Every eligible party identity is a Contact
Every non-self, non-resource participant identity of an eligible source record SHALL belong to at least one Contact, whether or not a card holds it. It SHALL belong to more than one only when it is a shared identity (see "A phone on two cards is shared, not merged" and contact-management's "One identity can belong to several Contacts"). An identity SHALL be a normalized email address, an E.164 phone number, or a source handle that normalizes to neither, and identities of different kinds SHALL NOT be equated by their text. A card SHALL also be an identity of its Contact, so a card with no email or phone still has one. A Contact the user created or gave details to SHALL also have an identity of its own that no source carries, so it exists with no source identity at all. Self and resource parties SHALL NOT create or join a Contact and SHALL remain readable in place. Ineligible records — an account being disconnected or deleted — SHALL NOT contribute identities.

A party SHALL be self when its source marks it as the user. It SHALL also be self when it is an email party whose normalized address is an own address, connected or with data kept:
- the address of a Google account Brief holds;
- the sign-in address of a Microsoft account Brief holds, or another address Microsoft reports for that account (microsoft-accounts);
- the own address of an Apple Mail account Brief holds (read from the macOS Accounts database).

This applies in every source, whichever account imported the record. When an own address is added (a Google or Microsoft account is added, a Microsoft check first reports another address for its account, or an Apple Mail check first finds an account's address), or stops being one (its account's data is deleted, or the Accounts database no longer describes it), Brief SHALL re-derive the Contacts of every record that has a party with that address. The re-derivation SHALL run locally and in the background, and SHALL finish without a new import. Until it has finished, Settings SHALL count those records as pending Contact projection for their accounts. It MUST NOT report them as current. A card that lists an own address SHALL keep that card identity, but record parties with that address SHALL NOT join the card's Contact. The user's split and merge decisions SHALL be kept and SHALL apply again if the address stops being an own address.

#### Scenario: Sender with no card
- **WHEN** a message arrives from an address no card holds
- **THEN** a Contact exists for that address, is listed, can be opened, counts that record once and is findable by its name or address

#### Scenario: Room and self are not people
- **WHEN** a calendar occurrence carries a resource attendee and the user's own address
- **THEN** neither becomes a Contact nor joins one, and both stay visible on the record

#### Scenario: Handle that is not an address
- **WHEN** an iMessage handle normalizes to neither an email nor a phone
- **THEN** it is its own identity and is never equated with an email or phone of the same text

#### Scenario: The user's own mailbox is not a Contact
- **WHEN** Gmail for `me@gmail.com` imports messages the user sent and received
- **THEN** `me@gmail.com` does not become a Contact, and it stays visible on each message as the user

#### Scenario: Adding a second Google account
- **WHEN** `me@gmail.com` holds messages from `me@work.com`, which is a Contact, and the user then adds `me@work.com` as a Google account
- **THEN** after re-derivation, `me@work.com` is self on those messages, its Contact no longer lists them and disappears if nothing else supports it, and no source record is re-imported

#### Scenario: Adding a Microsoft account
- **WHEN** Gmail holds messages from `me@contoso.com`, which is a Contact, and the user then adds `me@contoso.com` as a Microsoft account
- **THEN** after re-derivation, `me@contoso.com` is self on those messages, its Contact no longer lists them and disappears if nothing else supports it, and no source record is re-imported

#### Scenario: Deleting a Google account's data
- **WHEN** the user disconnects `me@work.com` with deletion on, while `me@gmail.com` still holds messages from `me@work.com`
- **THEN** after re-derivation, `me@work.com` is again a Contact supported by those messages, and a split or merge the user made for it earlier applies again

#### Scenario: Own address seen in another source
- **WHEN** an Apple Mail message or an Apple Calendar occurrence lists `me@work.com` while it is a Google account Brief holds
- **THEN** that party is self and neither creates nor joins a Contact

#### Scenario: Apple Mail account's own address
- **WHEN** Gmail holds messages from `me@own-domain.example`, which is a Contact, and an Apple Mail check then finds that address as an Apple Mail account's own address
- **THEN** after re-derivation, `me@own-domain.example` is self on those messages, its Contact no longer lists them and disappears if nothing else supports it, and no source record is re-imported

#### Scenario: A Contact with no source identity
- **WHEN** the user created a Contact and gave it no identity
- **THEN** it is a Contact with no records, listed in People, and no clustering pass removes it

### Requirement: Identities consolidate on stated evidence
Identities SHALL be gathered into one Contact by these rules and no others:
- identities carried by the same card;
- identities that are the same normalized email or phone, except a shared identity;
- existing card-name links preserved at upgrade, including after rebuild or reimport;
- the user's own merge or attach decision.

A shared identity SHALL NOT be merge evidence, whether the user shared it or a phone on two cards made it shared. Name evidence SHALL NOT apply to:
- an identity classified as a service;
- a folded name of fewer than two tokens;
- a folded name on the project's generic-name list;
- a name derived from an address or phone rather than observed in a source;
- a name the user gave a Contact.

Consolidation SHALL be transitive over these rules, deterministic, and independent of import order. No other similarity — nickname, fuzzy, partial name, domain, co-occurrence on a record or semantic — SHALL merge identities.

A message-, email- or invitation-only suggested name SHALL NOT supply cross-identity merge evidence. Approval of a suggested name SHALL name that Contact only; the existing explicit attach/merge action is required to link a different identity. Existing card/shared-phone rules and durable user decisions SHALL retain their precedence. An upgrade SHALL remove unsupported message-name-only automatic links through the existing background projection, preserving user details and deterministic redirects.

#### Scenario: Card in two providers
- **WHEN** an Apple card and a Google card share an email address
- **THEN** one Contact holds both cards, each card keeps its own identity and source, and both accounts stay visible on the Contact

#### Scenario: Shared home phone
- **WHEN** two cards with different first names and no other shared identifier share a normalized phone
- **THEN** they remain two Contacts, both hold the phone as a shared identity, and records from the phone appear on both

#### Scenario: Same name, two addresses
- **WHEN** two qualifying contact/profile records carry the same non-generic two-token name and no split or shared-identity restriction forbids consolidation
- **THEN** new cards remain separate until the user confirms a merge. A name alone SHALL NOT join new identities

#### Scenario: Same sender name, different addresses
- **WHEN** two message-only addresses claim the same name as a known Contact
- **THEN** they remain unknown, their names are suggestions, and neither joins that Contact automatically

#### Scenario: One-word name is not evidence
- **WHEN** two unrelated addresses both carry the display name "Ana"
- **THEN** they remain separate Contacts, because a name of fewer than two tokens is not evidence

#### Scenario: Generic name is not evidence
- **WHEN** two unrelated addresses both carry a display name on the generic-name list, such as "Mom" or "Info"
- **THEN** they remain separate Contacts

#### Scenario: Import order does not matter
- **WHEN** the same records and cards are imported in a different order, or the derived state is rebuilt from the source records
- **THEN** the same Contacts result, holding the same identities

### Requirement: A Contact explains itself
Each Contact SHALL report every identity it holds, and for each identity beyond the first, which rule attached it and to which other identity or card. The explanation SHALL name the rule in the user's terms — the same card, a shared email address, a shared phone number, the same name, or the user's own decision — and SHALL be readable without opening a source record. An identity attached by the user SHALL be shown as the user's decision, not as an automatic rule.

In the Contact page's Identities and corrections panel, a Slack handle identity with a supplied human-friendly name SHALL show that identity's name as its primary text. Its complete stored workspace-qualified handle SHALL remain visible and selectable on a separate line labeled **Slack ID**, with smaller, muted text. The panel SHALL retain the identity's source badges, nonzero item count, attachment explanation and available correction controls. A name shown here SHALL NOT acquire stronger verification status or alter the Contact's naming or consolidation rules.

A Slack handle identity without a supplied name SHALL show its complete value once in its name/ID presentation, labeled **Slack ID**, and **Name not supplied**; its existing attachment explanation SHALL remain available even when it also refers to that value. It SHALL NOT borrow a name from another identity or from the consolidated Contact. Correction controls SHALL target the original identity, regardless of the displayed name. Identical names SHALL NOT collapse distinct identity rows. Other identity kinds and handles from other sources SHALL retain their existing presentation.

#### Scenario: Reading why a Contact is one person
- **WHEN** the user opens a Contact that consolidated three identities
- **THEN** each identity names the rule that attached it and the identity or card it was attached to

#### Scenario: Explanation survives a rebuild
- **WHEN** the derived contact state is rebuilt
- **THEN** each automatic identity still reports the rule that attached it

#### Scenario: Named Slack identity
- **WHEN** the user opens a Contact holding a Slack handle whose supplied name is "Ana Costa"
- **THEN** its identity row leads with "Ana Costa" and shows the complete stored handle beneath it as smaller, muted text labeled "Slack ID"
- **AND** the ID is selectable and the source, item count, explanation and available correction control remain readable

#### Scenario: No supplied name
- **WHEN** a Slack handle identity has no supplied name, even if another identity names the Contact
- **THEN** the row's name/ID presentation shows the complete Slack ID once with "Name not supplied" and does not present the other identity's name as its own

#### Scenario: Conflicting identity names
- **WHEN** a Contact holds two Slack handle identities named "Ana Costa" and "Sam Rivera"
- **THEN** each row displays its own supplied name and its own complete ID, allowing the user to review the conflicting names

#### Scenario: Same name in two workspaces
- **WHEN** a Contact holds two Slack handles from different workspaces with the same supplied name
- **THEN** both rows remain separate with their full workspace-qualified IDs visible

#### Scenario: Correcting a named Slack identity
- **WHEN** the user chooses "Not the same person" on a named Slack handle row
- **THEN** Brief removes exactly that stored handle identity using the existing durable split behavior
- **AND** any Undo continues to refer to the original decision's identity keys

#### Scenario: Existing identity presentation
- **WHEN** the same panel holds an email, phone, card or non-Slack handle identity
- **THEN** that row retains its existing value or card-name presentation and correction behavior

#### Scenario: Name becomes available after projection
- **WHEN** the panel initially shows a nameless Slack identity while Contact projection is pending, and a later existing refresh supplies its name
- **THEN** the row changes to name-first presentation while its ID, explanation and correction target remain the same
- **AND** the presentation does not fetch a profile or start acquisition

#### Scenario: Retained data while Slack access is unavailable
- **WHEN** Slack is offline, needs Sign in again or has been disconnected keeping data, and the Contact composition is readable
- **THEN** the panel presents its stored names and IDs without requiring Slack access

#### Scenario: Identity details unavailable
- **WHEN** the Contact composition cannot be read
- **THEN** the existing identity-details unavailable message remains visible and Brief does not invent a name or ID

### Requirement: The user can split and merge by hand
The user SHALL be able to remove any identity from a Contact, which SHALL place that identity in a Contact of its own, and SHALL be able to merge any two Contacts into one. Both decisions SHALL be durable, SHALL outrank every automatic rule, and SHALL survive relaunch, reimport, disconnect with retained data and a full rebuild of the derived state. A split identity SHALL NOT be re-attached to the same Contact by the same evidence, and SHALL stay split when new evidence of the same kind appears. A user merge SHALL hold even when no automatic rule supports it. The user SHALL be able to undo a split or a manual merge, after which the automatic rules apply again.

**Merge confirmation.** Before a merge is recorded, Brief SHALL show a confirmation naming both Contacts, the number of identities and source items of each, and which Contact's ID and details survive. Confirming SHALL record the merge only when both Contacts and their identities are as the confirmation showed. Otherwise Brief SHALL refuse it with nothing changed, and SHALL say which Contact changed. This covers a Contact that was merged away, deleted, split, reset, or gained or lost an identity. Merging a Contact with itself, or with a Contact it is already part of, SHALL be refused rather than recorded.

**Split.** A split SHALL be refused, with nothing changed, when the Contact no longer holds that identity, when the identity is its only one, or when nothing would remain.

**Undo.** Undo SHALL name the exact decision it reverses: its two identities, its kind and when it was made. It SHALL remove only that decision. It SHALL be refused, with nothing changed, when that decision no longer stands. A decision no longer stands when it was already undone, or was replaced by a newer decision about the same identities (for example, a split made after the merge being undone). Undo SHALL never remove a newer opposite decision.

**Refusals.** Every refusal SHALL be shown in words with a way to refresh. It SHALL keep the page's other state, and SHALL NOT show the old grouping as current.

#### Scenario: Breaking up a wrong merge
- **WHEN** two family members were consolidated by a shared home phone and the user removes one identity
- **THEN** two Contacts exist, each keeps its own records and counts, and reimporting the cards does not merge them again

#### Scenario: Merging what the rules missed
- **WHEN** the user merges two Contacts that share no identifier and no name
- **THEN** one Contact holds both sets of identities and reports the merge as the user's decision

#### Scenario: Merge confirmation
- **WHEN** the user picks "Beta" in Merge with… on "Alpha"
- **THEN** a confirmation names Alpha and Beta with their identity and item counts and which Contact survives, and nothing is recorded until the user confirms

#### Scenario: Stale merge confirmation
- **WHEN** the merge confirmation for Alpha and Beta is open, and before the user confirms, Beta is merged into another Contact or an identity is detached from Beta
- **THEN** confirming is refused with nothing recorded, and Brief says Beta changed and offers to review the merge again

#### Scenario: Undoing a decision
- **WHEN** the user undoes a split
- **THEN** the automatic rules are applied to that identity again and the Contact reports the rule that reattaches it

#### Scenario: Undo of a superseded decision
- **WHEN** a page still offers Undo for a merge of identities A and B, but the user has since split A from B
- **THEN** that Undo is refused, the split stays, and the page refreshes its list of corrections

#### Scenario: Undo already done
- **WHEN** Undo is requested twice for the same split, for example from a page that did not refresh
- **THEN** the second request is refused with nothing changed

#### Scenario: Split of an identity that moved
- **WHEN** a page offers "Not the same person" on an identity the Contact no longer holds
- **THEN** the split is refused in words, nothing changes, and the page shows the current identities

### Requirement: A Contact is classified as a person or a service
Each Contact SHALL carry a kind of person or service, guessed from its identities and traffic and correctable by the user. A user-set kind SHALL be durable and SHALL outrank the guess. The reason for a guess SHALL be reportable. Contact lists SHALL offer all, people only and services only, and SHALL default to people only. A Contact of either kind SHALL keep its records, counts, history and detail page; classification SHALL only affect listing, eligibility for name suggestions and the reported kind.

#### Scenario: Automated sender
- **WHEN** a no-reply address imports thousands of one-way messages
- **THEN** its Contact is classified as a service, is excluded from the default people list, is still openable with its full history, and never merges into another identity by name

#### Scenario: Correcting a misclassification
- **WHEN** the user marks a service Contact as a person
- **THEN** it appears in the people list, its kind stays after relaunch and a rebuild, and it can receive name suggestions again

#### Scenario: Filtering the list
- **WHEN** the user switches the Contacts list to all or to services only
- **THEN** the list shows that set with its own count, and the choice does not alter any Contact

### Requirement: A Contact always has a name
A Contact SHALL be titled by the user's approved or manually entered name first, otherwise by a usable name on a current, eligible contact/profile record, preferring Apple or Google card names over Slack card names. With no such name it SHALL be titled by its stored email address, formatted phone number or source handle and SHALL report nameKnown false. Known contact status SHALL NOT imply that a usable name exists. Names observed only in messages, emails, invitations or other participant metadata SHALL remain source-attributed suggestions until approved; they SHALL NOT become the official Contact title. A later qualifying contact/profile record or user approval SHALL update the title without changing identity, decisions or history. No source name SHALL overwrite a user name or rewrite a source record.

#### Scenario: Nameless address
- **WHEN** every record carrying an address supplies no display name
- **THEN** its Contact is titled by the address and is marked as having no known name

#### Scenario: Name arrives later
- **WHEN** a later import carries a display name for that address
- **THEN** the name appears as an unapproved suggestion, the official title remains the address, and identities, decisions, counts and ID do not change

#### Scenario: A message does not rename a card
- **WHEN** a record carries a different display name for an address a card holds
- **THEN** the Contact keeps the card's name

#### Scenario: Address-book name over Slack name
- **WHEN** an Apple card names a person "Ana Costa Ruiz" and her Slack profile, sharing the same email, says "Ana Costa"
- **THEN** the Contact is named "Ana Costa Ruiz"

#### Scenario: The user's name over a card
- **WHEN** the user names a Contact "Ana Morgan" and its Apple card says "Ana L. Morgan"
- **THEN** the Contact is named "Ana Morgan", and clearing the user's name returns it to "Ana L. Morgan"

### Requirement: Contact identity is stable and redirects on merge
A Contact SHALL keep its ID while its identities change. When Contacts consolidate, one ID SHALL survive by a deterministic rule and the others SHALL resolve to it, so an existing reference (a citation, a link, a chat's stored copy) still opens the surviving Contact rather than failing. A split SHALL give the removed identity a new Contact ID and SHALL leave the original ID with the remainder. Rebuilding the derived state SHALL NOT change the ID of a Contact whose identities are unchanged.

#### Scenario: Citation to a merged-away Contact
- **WHEN** a saved chat holds a copy of a Contact whose ID did not survive a merge
- **THEN** opening that Contact from the copy opens the surviving Contact

#### Scenario: Rebuild keeps IDs
- **WHEN** the derived contact state is deleted and rebuilt from the source records and the user's decisions
- **THEN** every Contact keeps the ID it had

### Requirement: Consolidation is derived, local and bounded
Consolidation SHALL read only already-imported source records and SHALL write only derived tables and the user's own decisions; it SHALL NOT modify, re-request or delete any source record, account, checkpoint, credential or private file. It SHALL call no model and make no network request. It SHALL run in bounded, resumable, cancellable passes off the main thread, SHALL survive quit and relaunch mid-pass without losing or duplicating a Contact, and SHALL leave already-consolidated Contacts readable while later ones are still pending.

#### Scenario: Quit during consolidation
- **WHEN** Brief quits while identities are still being gathered and is relaunched
- **THEN** the pass resumes, no Contact is duplicated or lost, and no source data changed

#### Scenario: Disconnected and deleting accounts
- **WHEN** an account is disconnected with its data retained, and another account is being deleted
- **THEN** retained identities stay in their Contacts with their source status, and the deleting account's identities leave the Contacts without deleting the user's decisions about the rest

#### Scenario: All privacy contexts
- **WHEN** personal, work or ambiguous records contribute identities
- **THEN** the stored context is retained, no LLM is called, nothing leaves the device and background Brief generation does not start

### Requirement: Slack profiles are cards
A Slack profile card SHALL carry, as one card's identities, the Slack handle of the user in that workspace, the email the profile shows and its phone when it normalizes to a valid number, so they consolidate with other sources under the existing card rule. A Slack message party SHALL be the Slack handle, so it belongs to the Contact that holds that handle. The profile's real name SHALL be a card name and SHALL verify the Contact's name like an Apple or Google card name. The profile's display name SHALL be kept as an observed name only. A bot or app profile SHALL make its Contact a service. A deactivated user SHALL remain a person. The signed-in user's own Slack handle and profile email SHALL be self in every source, and that email SHALL join the user's own addresses; a non-consumer domain of it SHALL count as a work domain. A Slack card SHALL be removed from consolidation when its workspace's data is deleted, like any card.

#### Scenario: Colleague in mail and Slack
- **WHEN** Ana Costa's Slack profile shows ana@acme.com, and Ana has emailed the user from that address
- **THEN** one Contact holds her Slack handle and her email, its history shows her emails and Slack messages together, and it is named "Ana Costa"

#### Scenario: Bot
- **WHEN** a deployment bot posts in an imported channel
- **THEN** its Contact is a service, not listed among people by default, and never merges by name

#### Scenario: Own profile
- **WHEN** the user's own Slack profile shows their work email
- **THEN** their Slack messages and emails from that address are the user's own, and no Contact is created for them

#### Scenario: Display name differs
- **WHEN** a profile's real name is "Dev Patel" and its display name is "devp"
- **THEN** the Contact is named "Dev Patel", and "devp" does not count as a name verified by a card

### Requirement: A phone on two cards is shared unless their first names agree
When one normalized phone number is on two or more current, eligible cards (Apple, Google or Slack), cards whose first names agree SHALL merge through it. A card's first name SHALL be the first word of its folded name that is not a title (such as Dr., Mr., Mrs. or Prof.); a card with no usable name SHALL agree with no other card. When the cards' first names differ and no other rule or user decision joins them, the phone SHALL be a shared identity held by each resulting Contact, and cards with different first names SHALL NOT merge through it. When other evidence joins the cards (a shared email, the same name, a user merge), the phone SHALL be an ordinary identity of the one Contact. Record parties with that phone SHALL belong to every holder. The user SHALL be able to make it belong to one of them only (contact-management, Change… and Detach), which is durable.

On the first launch of this version, a profile whose Contacts were joined only by such a phone SHALL split them in the background:
- the part holding most of the identities SHALL keep the Contact ID;
- the other part SHALL get a new one;
- splits and merges the user already made SHALL still apply;
- no source record SHALL be re-imported.

Until the pass has finished, People and the Identities page SHALL say that Contacts are being updated, and Contacts SHALL stay readable as they were.

#### Scenario: Parents on one landline
- **WHEN** Helena's and João's Apple cards both list +1 415 555 0100 and share nothing else
- **THEN** Helena and João are two Contacts, both hold the phone, and an iMessage from it appears on both pages

#### Scenario: One person, two cards, one phone
- **WHEN** an Apple card for "Anna Maria Lopez" and a Slack card for "Dr. Anna Lopez" share only a phone
- **THEN** they are one Contact, the phone is not marked shared, and the card reads as joined through the shared phone number

#### Scenario: Two cards for one person
- **WHEN** an Apple card and a Google card for "Rachel Kim" share a phone and an email
- **THEN** they are one Contact, joined by the shared email, and the phone is not marked shared

#### Scenario: Upgrading a merged household
- **WHEN** a profile from the previous version holds one Contact made of two cards joined only by a phone, and the user launches this version
- **THEN** after the background pass the two cards are two Contacts, the one with more identities keeps the old ID, and a saved chat's link to that ID opens it

#### Scenario: User had merged them on purpose
- **WHEN** the user had merged those two Contacts by hand before upgrading
- **THEN** they stay one Contact

### Requirement: Shared and user-attached identities explain themselves
Each identity on a Contact SHALL say how it came to that Contact, in the user's terms:
- **On a card:** the same card.
- **Matched by Brief:** a shared email address, a shared phone number or the same name.
- **Attached by you:** the user attached it.
- **Shared:** naming the other holders, and its label when it has one.

A Contact the user created SHALL say so. Brief's own identity for a Contact, the one no source carries, SHALL NOT be shown as an identity.

#### Scenario: A shared phone explains itself
- **WHEN** the user opens Helena's identities
- **THEN** the landline reads as shared with João Morgan, labelled "Parents' home" when it has that label

#### Scenario: A Contact the user created
- **WHEN** the user opens a Contact they created
- **THEN** the page says the user created it, and lists only the identities they or Brief attached

### Requirement: A decision does not hold the window
A split, merge, kind change or other Contact decision SHALL be recorded in the main process and SHALL return to the window as soon as the decision row is committed. The clustering pass it requires SHALL run in the background process that owns Contact projection, ahead of any queued import page, and SHALL announce its completion as a Contacts change. Until it completes, People and the Contact's page SHALL show the committed decision as pending (the decision is saved, the regrouping is in progress) and SHALL NOT show the old grouping as current. A decision made while the background process is unavailable SHALL still be committed, and the pass SHALL run when the process next starts.

#### Scenario: A split on a large profile
- **WHEN** the user splits an identity out of a Contact on a profile with several thousand Contacts
- **THEN** the window stays responsive, the decision is shown as saved and pending at once, the main process logs no slow handler for it, and within a few seconds the People list and both Contacts show the regrouping

#### Scenario: A decision during an import
- **WHEN** the user merges two Contacts while a long Gmail import is running
- **THEN** the clustering pass runs before the next queued import page, and the import resumes afterwards from its committed progress

#### Scenario: The background process is down
- **WHEN** the backfill process has exited and the user changes a Contact's kind
- **THEN** the decision is committed, the page shows it as pending, and the pass runs when the process is next started by any work

### Requirement: A Brazilian mobile number is one phone with or without its ninth digit
Brief's phone formatter SHALL write an old 8-digit Brazilian mobile number in its current 9-digit form: a number with country code 55, a two-digit area code and an 8-digit subscriber number starting 6, 7, 8 or 9 SHALL be written with a 9 before the subscriber number. It SHALL do so only when the 9-digit form is a valid mobile number and the 8-digit form is not a valid number on its own, so a fixed line, a number from another country, or a number already in 9-digit form is written unchanged. Every source, Contact edit and typed query SHALL go through this formatter, so the two forms are one phone identity everywhere: a party in either form SHALL match a card that holds either form, and the user SHALL never see two Contacts for one Brazilian mobile number because of its ninth digit.

When a profile created before this rule opens, Brief SHALL re-derive every record's Contacts once, locally and in the background, with no new import. Until that has finished, Settings SHALL count the records as pending Contact projection and MUST NOT report them as current. Before the re-derivation, every choice the user made about an 8-digit form SHALL be carried to the 9-digit form: split and merge decisions, a shared identity's holders and label, an identity's person-or-service kind, the user's details anchored to it, and own addresses. A decision between the two forms of one number SHALL be dropped, since they are one identity. Stored source records SHALL NOT be rewritten by this step. A record SHALL keep the value it was imported with until its source delivers it again, and SHALL then gain one revision in the 9-digit form.

#### Scenario: WhatsApp's legacy number matches the card
- **WHEN** WhatsApp reports a party as `554499098085@s.whatsapp.net` and a contact card named "Lu Morgan" holds `+55 44 99909-8085`
- **THEN** the party's phone is `+5544999098085`, it belongs to the card's Contact by the card's own identity, and Inbox shows "Lu Morgan" for her messages

#### Scenario: Numbers that are not old Brazilian mobiles stay as they are
- **WHEN** the formatter reads `+55 44 3222-1234` (a fixed line), `+55 44 99909-8085` (already 9 digits), or `+1 508 555 1234`
- **THEN** each is written unchanged

#### Scenario: Typed query in the old form
- **WHEN** the user searches for `44 9909-8085` with the Mac's region set to Brazil
- **THEN** it matches the same Contact as `+55 44 99909-8085`

#### Scenario: Upgrade re-derives Contacts and keeps the user's choices
- **WHEN** a profile holds a Contact for `+554499098085` that the user split from another Contact and marked as a person, and the new rule ships
- **THEN** after the re-derivation the Contact is keyed on `+5544999098085`, the split decision and the person kind still apply to it, and no Contact keyed on `+554499098085` remains
- **AND** until the re-derivation finishes, Settings counts the account's records as pending Contact projection

#### Scenario: Two Contacts for one number become one
- **WHEN** before the upgrade a card's Contact holds `+5544999098085` and a separate Contact holds only `+554499098085`
- **THEN** after the re-derivation the records of both are on the card's Contact, and the separate Contact is retired because it holds no identity

#### Scenario: Stored messages keep their value until delivered again
- **WHEN** the upgrade completes and WhatsApp's next reconcile walk re-delivers a stored message whose party is `+554499098085`
- **THEN** the message gains one revision with the party `+5544999098085`, and a message outside the import window keeps `+554499098085` while still belonging to the same Contact

### Requirement: Known status requires source contact evidence or user approval
A Contact SHALL report known or unknown independently of person/service kind and nameKnown. Known SHALL require a current, eligible contact/profile record from any supported source except Apple Notes and Obsidian, or explicit user creation, naming or approval in Brief. Merely having a derived Contact row, local attention/group/relationship/hidden settings, a sender name, calendar attendance or file ownership SHALL NOT establish known status. All eligible identities SHALL retain their existing Contact association, stable IDs, history, shares and management actions. A known holder SHALL not falsely approve another unrelated or shared identity.

An absent, stale or unavailable profile lookup SHALL NOT be treated as proof of a profile. Last committed retained evidence SHALL remain usable with freshness disclosed; deletion of the last supporting profile SHALL recompute status unless durable user approval remains. Pending projection SHALL be reported as incomplete, not as a committed status change. On upgrade, existing user-created and user-named Contacts SHALL remain known; automatic observed names SHALL become suggestions.

#### Scenario: Slack profile
- **WHEN** an eligible Slack profile card holds a sender's handle
- **THEN** that Contact is known without requiring an Apple or Google card

#### Scenario: Calendar name only
- **WHEN** a Google or Apple Calendar invitation names an attendee without a qualifying profile or user approval
- **THEN** the Contact is unknown and the attendee name remains a suggestion

#### Scenario: WhatsApp sender name only
- **WHEN** a helper contact row contains only a push name learned from message delivery without verified contact/profile provenance
- **THEN** its existence does not establish known status

#### Scenario: A nameless card
- **WHEN** an eligible source contact record holds an address but supplies no usable name
- **THEN** the Contact is known, nameKnown is false, and its address remains the title

#### Scenario: Excluded note sources
- **WHEN** Apple Notes or Obsidian text contains a person's name or details
- **THEN** that text does not establish a known contact or a name suggestion in this review flow

#### Scenario: Retained and deleted evidence
- **WHEN** one profile account is kept after Disconnect and another account's profile data is deleted
- **THEN** retained evidence remains eligible with its freshness status and deleted evidence stops establishing known status

#### Scenario: Existing user choice
- **WHEN** the upgraded profile has a message-only Contact explicitly named by the user and another only given an attention override
- **THEN** the first stays known and the second is unknown while retaining its explicit attention override
