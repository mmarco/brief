# Chat Favorites Specification

## Purpose

Keep local shortcuts to real conversations, consolidated Contacts and the existing app-wide Search experience without modifying provider stars or membership.

## Requirements

### Requirement: Favorites are durable local shortcuts
Favorites SHALL support adding/removing actual source/account conversations, Contacts and existing Search query destinations, persist across relaunches and prevent duplicate targets. Adding a Search favorite SHALL operate on the existing Search query and destination without introducing another search field or engine. Display labels SHALL reflect current identities when available and use truthful unavailable states for vanished targets. Contact favorites SHALL follow existing consolidation/remap decisions without retargeting to an unrelated person.

#### Scenario: Favorite then relaunch
- **WHEN** the user favorites a conversation and a Contact and relaunches Brief
- **THEN** both shortcuts remain and open their actual destinations

#### Scenario: Saved search
- **WHEN** the user opens a favorited Search query
- **THEN** the existing main Search page displays that query under its current behavior without automatically submitting Ask

### Requirement: Favorites never change upstream metadata
Brief-local conversation Favorites SHALL remain distinct local choices from imported Slack stars, VIPs and follows. The displayed Favorites collection SHALL combine eligible imported Slack-starred conversations with local conversation and Search shortcuts and effective Contact favorites, identify provider/local provenance, and deduplicate the same source/account/native conversation while preserving both origins. Source/account filtering SHALL affect conversation favorites only; Contact and Search favorites SHALL remain app-wide. Adding/removing a Brief-local conversation or Search favorite SHALL NOT change provider metadata or Inbox membership. Adding/removing a Contact favorite SHALL update its inherited attention and may change Prioritized candidates or buckets under inbox-attention; it SHALL NOT change Standard membership or upstream metadata. Removing a conversation favorite that has a provider origin SHALL remove it from Favorites in Brief with a Brief-local "not starred" choice, whether or not it also has a local origin. The action SHALL be named Remove favorite, SHALL NOT claim to remove the provider star and SHALL send nothing to the provider. That choice SHALL survive later source checks and SHALL stay until the user adds the favorite again in Brief. Adding it again SHALL restore the provider origin when the provider still has its star. Retained disconnected conversation favorites SHALL remain usable where their catalog/records remain; account data deletion SHALL remove account-owned shortcuts without removing other sources or app-wide favorites.

#### Scenario: Local Slack favorite
- **WHEN** an ordinary Slack channel is added to Favorites
- **THEN** the local shortcut appears and Slack stars, provider state and Inbox membership stay unchanged

#### Scenario: Imported and local origins overlap
- **WHEN** an imported Slack-starred conversation is also locally favorited and the user removes the favorite
- **THEN** no shortcut remains, no upstream mutation occurs, and the next Slack check does not restore the shortcut

#### Scenario: Provider-only favorite removed and added again
- **WHEN** the user removes a favorite that only Slack starred and later adds it again in Brief
- **THEN** the shortcut returns with local and provider provenance, and Slack received nothing

#### Scenario: Native unstar without a message
- **WHEN** a successful source catalog acquisition explicitly clears a Slack star while no message changes
- **THEN** the provider origin disappears from cached Favorites and an independent local origin remains if present

#### Scenario: Retained or deleted account
- **WHEN** a starred account is retained while disconnected or enters deletion pending
- **THEN** held retained shortcuts remain truthful, deletion-pending conversation shortcuts are hidden, and other account, Contact and Search favorites remain intact

#### Scenario: Contact favorite changes inheritance only
- **WHEN** the user favorites a Contact with no explicit override
- **THEN** it inherits the Favorites attention default, Prioritized updates, and Standard and provider state remain unchanged

#### Scenario: Explicit override survives favorite changes
- **WHEN** a Contact set directly to Never is favorited and then unfavorited
- **THEN** it remains Never and no provider preference changes

#### Scenario: The left nav follows the Contact choice

- **WHEN** Brief acquires an eligible source star for a Contact with no explicit local choice
- **THEN** the Contact appears once in the Favorites list in all Chat source scopes
- **AND** when the user unfavorites the Contact in Brief, the committed update removes the shortcut without a source write

### Requirement: Favorites is one conditional aggregate above recent conversations
The Chat rail SHALL present one aggregated Favorites section above recent Channels and Direct Messages, with no source-specific favorite headings. Favorites SHALL be additional shortcuts and SHALL NOT consume the 15 recent slots of either section. The section heading and rows SHALL be absent after a successful read with no favorites in the selected scope and no app-wide Contact or Search favorites. A loading or failed read SHALL be represented truthfully, rather than implying that a source has no favorites. Persisted local shortcuts with unavailable targets SHALL keep their truthful unavailable representation in the list. The rail SHALL NOT expose a Manage favorites entry; existing explicit management routes and local favorite creation remain supported. This release SHALL import native conversation Favorites only from Slack's stored starred-conversation evidence. WhatsApp native Favorites and iMessage pins/favorites SHALL remain unsupported; WhatsApp pins, starred messages and Slack VIP/follow metadata SHALL NOT be converted into conversation Favorites. Existing Brief-local shortcuts SHALL remain available for all supported sources.

#### Scenario: Mixed selected sources
- **WHEN** Slack, WhatsApp and iMessage are selected with imported Slack stars and local shortcuts
- **THEN** one Favorites list combines eligible entries above the recent lists without provider subsections or fabricated native WhatsApp/iMessage favorites

#### Scenario: Unsupported sources and empty local collection
- **WHEN** only WhatsApp/iMessage are selected and no app-wide or selected local favorite exists
- **THEN** the rail hides the Favorites section after a successful read while existing explicit management routes and local favorite creation remain supported

#### Scenario: Pinned chats and starred messages
- **WHEN** WhatsApp has a pinned chat or a starred message and iMessage has a native pin outside the exposed helper contract
- **THEN** neither creates a provider conversation favorite in Brief

#### Scenario: Favorite read unavailable
- **WHEN** a local Favorites read fails or retained favorites reference vanished destinations
- **THEN** the rail reports the read error or truthful unavailable target and does not claim an empty provider Favorites collection

#### Scenario: Starred conversation without imported history
- **WHEN** a Slack-starred conversation has no imported messages but its acquired catalog counterpart/member identities have available local names
- **THEN** its provider favorite is listed with the same canonical name as Show all and the other Chat views, keeps provider provenance, and requires no history import or remote lookup

### Requirement: A chat conversation's Brief star is its local Favorite
For an iMessage, WhatsApp or Slack conversation, Inbox's Brief star (inbox-filters) and the Brief-local conversation Favorite SHALL be one local choice. Starring a chat conversation in Inbox SHALL add its Brief-local conversation Favorite, and unstarring it SHALL remove that Favorite; adding or removing the Favorite in Chat SHALL star or unstar the conversation in Inbox. Every existing Favorite rule SHALL hold for a star made in Inbox: no upstream metadata change, deduplication with an imported Slack star, retention through a retained Disconnect and removal with the account's deleted data. Provider-only marks SHALL NOT become Favorites through Inbox: an imported Slack star stays a provider favorite until the user removes it in Brief, and a WhatsApp starred message SHALL qualify its conversation for Inbox Starred without becoming a conversation Favorite. Remove star in Inbox on a Slack-starred conversation and Remove favorite in Chat SHALL be the same Brief-local choice. Contact and Search favorites SHALL NOT appear in Inbox Starred.

#### Scenario: Star in Inbox, see in Chat
- **WHEN** the user stars an iMessage conversation from its Inbox row
- **THEN** Chat › Favorites lists it as a local favorite, Inbox Starred lists it with "Starred in Brief", and nothing is written to Messages

#### Scenario: Remove in Chat, gone from Starred
- **WHEN** the user removes a local WhatsApp conversation Favorite in Chat and that chat has no starred message
- **THEN** the conversation leaves Inbox Starred on its next read

#### Scenario: Slack star plus local star
- **WHEN** a Slack-starred channel also has a Brief star and the user chooses Remove star in Inbox
- **THEN** the channel leaves Starred and Favorites, nothing is sent to Slack, and no action claims to unstar it in Slack

### Requirement: Favorites lists every favorite with bounded paging
The Favorites rail SHALL list every conversation favorite in the selected source/account scope, whatever its newest held message's age, including favorites with no imported history. It SHALL also list every app-wide Contact and Search favorite, alphabetically by label with a deterministic tie order. The list SHALL be read in cursor pages of at most 50 rows. When more remain, a discreet Show more button at the bottom SHALL load the next page, and Show less SHALL return to the first page. Paging SHALL NOT change local or provider favorite membership. Loaded pages SHALL survive Chat/Brief toggles during the renderer session. A source/account scope change SHALL return to the first page. Committed favorite or catalog changes SHALL refresh the list. Time passing SHALL NOT change which favorites are listed, and no clock refresh SHALL be scheduled for Favorites.

#### Scenario: Old, catalog-only and recent favorites
- **WHEN** favorites include a conversation whose newest held message is two years old, a Slack-starred conversation with no held messages and a conversation active today
- **THEN** all three are listed on the first read with their canonical labels and origins, and no Show more is needed to see them

#### Scenario: More than fifty favorites
- **WHEN** 120 favorites exist in the selected scope
- **THEN** the first read lists 50, two Show more actions reach the rest exactly once each, Show less returns to the first 50, and favorite membership is unchanged

#### Scenario: Account scope
- **WHEN** the selected Chat source changes from Slack to WhatsApp
- **THEN** only WhatsApp conversation favorites plus Contact and Search favorites are listed, starting from the first page

#### Scenario: Time passes
- **WHEN** a favorite's newest message turns more than six months old while Brief stays open
- **THEN** it stays listed and no favorites re-read is triggered by the clock

#### Scenario: Favorite navigation icons
- **WHEN** favorite shortcuts target individual DMs, group DMs, public channels and private channels
- **THEN** they use person, people, hash and lock icons respectively, matching ordinary conversation rows

### Requirement: A saved Search keeps its Contact scope

A Search Favorite SHALL preserve an explicitly selected Contact with the query. Favorites with different Contact scopes SHALL remain distinct. Opening a Favorite SHALL resolve the saved Contact ID or show that the Contact is unavailable. Opening either kind of Search Favorite SHALL send no Ask question.

#### Scenario: Same query for two people

- **WHEN** the user favorites the same query with 2 different Contacts
- **THEN** Favorites shows 2 distinct shortcuts
- **AND** each opens Search with its saved Contact

#### Scenario: A saved Contact is missing

- **WHEN** the user opens a Contact-scoped Favorite whose Contact no longer has a valid ID or redirect
- **THEN** Search shows the unavailable Contact
- **AND** Search keeps the text and waits for removal or replacement of the chip

#### Scenario: Existing Favorite

- **WHEN** the user opens a Search Favorite saved before Contact mentions were available
- **THEN** Search opens the existing unscoped query
