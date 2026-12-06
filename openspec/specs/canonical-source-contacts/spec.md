# Canonical Source Contacts Specification

## Purpose

Connect independent source cards and participants to canonical Contacts with inspectable provenance, deterministic exact matching and explicit ambiguity.

## Requirements

### Requirement: Independent cards have stable canonical associations
Each source card SHALL retain its own identity, source and account, and a stable provenance-bearing canonical Contact association. Cards SHALL consolidate into one Contact when they share a normalized email or phone, or when consolidation evidence links their identities, and the Contact SHALL state which evidence joined them; the cards themselves SHALL NOT be rewritten, combined or renamed, and each SHALL stay separately inspectable with its own account. Semantic and fuzzy similarity MUST NOT merge cards. Existing canonical Contacts without verified source provenance MUST NOT be silently adopted by identifier similarity. Rebuild SHALL preserve established associations, the user's split and merge decisions, and user-owned relations.

#### Scenario: Cross-provider shared home phone
- **WHEN** two Apple cards and a Google card share a normalized phone
- **THEN** one Contact holds all three cards, each card remains visible with its own source and account, the Contact states that the shared phone joined them, and the user can split any of them out

#### Scenario: Unprovenanced legacy Contact
- **WHEN** a legacy Contact shares an identifier with an imported card but lacks verified card provenance
- **THEN** it remains distinct and is not attributed new source interactions by an inferred identity merge

#### Scenario: Cards are never rewritten
- **WHEN** cards consolidate into one Contact
- **THEN** no card record, field, account or source table is modified, and disconnecting one source leaves the other card's data intact

### Requirement: Exact associations reconcile edits and import order
Participant associations SHALL use exact normalized identifiers and retain source/account, participant role and identity provenance. A participant SHALL be associated with the Contact that holds its identity, whether or not a card holds that identifier, and every reader (Contact history and counts, record listing, Today attendees, Search and the people tools) SHALL read the association through the participant's identity at read time. No stored copy of the association SHALL exist that a reader could see out of date. When a card holds the identifier, the Contact's composition SHALL name that card. Self and resource parties SHALL remain usable without invented Contacts. Identifier changes and card deletion SHALL change affected associations independently of source import order and embedding readiness. Stale associations SHALL not be presented as current.

#### Scenario: Message arrives before card
- **WHEN** a message imports before its matching card
- **THEN** its participant is readable and already attributed to the Contact of its own identity, and after the card imports the same Contact results as card-first import, with its composition now naming the card

#### Scenario: Changed or deleted identifier
- **WHEN** a card removes a phone or is deleted
- **THEN** interactions no longer reach that card's Contact through the obsolete identifier, the identity itself remains a Contact with its own history, other associations survive, and unrelated Contacts are not modified

#### Scenario: Every reader agrees
- **WHEN** a Contact holds a carded address and a card-less address, each with records
- **THEN** its history, its count, `list_records` for it, Today's attendee links and the Search person leg all include both addresses' records

### Requirement: Contact history is source-backed and local
Contact counts and history SHALL read eligible source-backed associations through every identity the Contact holds, counting each source record once per Contact. Future occurrences SHALL not set last interaction time. Disconnected retained data SHALL remain visible with source status; deleting data SHALL be excluded. Large histories SHALL be cursor-paged and source details SHALL remain available during indexing.

#### Scenario: Multiple roles in one message
- **WHEN** the same Contact matches two identifiers or roles in one source record
- **THEN** its Content count increases once and the source roles remain inspectable

#### Scenario: Consolidated history
- **WHEN** a Contact holds two addresses that each appear in the same message
- **THEN** that message counts once, and the history shows both identities' records in one ordered page

#### Scenario: All privacy contexts
- **WHEN** personal, work or ambiguous interactions are viewed
- **THEN** the stored context is retained, no LLM is called and background Brief generation does not start
