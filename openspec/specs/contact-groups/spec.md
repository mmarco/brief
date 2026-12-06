# Contact Groups Specification

## Purpose

Lets the user organize Contacts into local and source-owned Groups, with durable attention choices, visible inheritance and clear ownership of membership.

## Requirements

### Requirement: The user can create and manage groups

A locally created **Group** SHALL be a user-named set of Contacts. It is flat and many-to-many: a Contact may be in several groups and a group holds any number of Contacts. The user SHALL manage Groups in People, in 2 places:

- **All contacts › Groups:** create a Group, rename it, delete it, and add and remove members.
- **Attention rules › People and groups:** on a Group's card, add and remove members, rename it and delete it.

A member row SHALL show the member's relationship. The user SHALL change a relationship on the Contact page. Delete SHALL ask for confirmation.

Locally created Group names SHALL be unique ignoring case, 1 to 60 characters, and not blank. Deleting a group SHALL remove only the group and its memberships. It SHALL NOT change any Contact's other details or any source record. Brief-created Groups SHALL never be created, filled or emptied automatically. Imported contact Groups SHALL instead reflect verified source-owned contact membership, with their origin and account visible and their names and memberships read-only. Only their Brief attention setting is editable. A Group remains a set of Contacts; a group chat, Slack group DM or Slack channel is a conversation rule, never a Contact Group.

#### Scenario: Close family
- **WHEN** the user creates "Close family" in All contacts › Groups and adds Ana (Partner), Helena (Mother), João (Father) and Pedro (Brother)
- **THEN** the open group lists the four with their relationships, and each one's page shows Close family

#### Scenario: Duplicate name
- **WHEN** the user creates "close family" while "Close family" exists
- **THEN** Brief refuses it and says a group with that name exists

#### Scenario: Deleting a group
- **WHEN** the user deletes "Recruiters" and confirms
- **THEN** its seven members stay Contacts with their names, relationships and other groups, and their records are unchanged

#### Scenario: Remove a member on the board
- **WHEN** the user opens the Family card on the board and removes Sam Okafor
- **THEN** Sam Okafor is no longer a member, the card count decreases by 1, and Sam Okafor's level follows the remaining rules

### Requirement: Groups are ranked and each has a level

Each group SHALL have exactly one **level**: Always, By priority or Never. The `inbox-attention` capability defines what each level does to a message. The user SHALL change a Group's level only with Move on the Group's card in Attention rules › People and groups. All contacts SHALL show levels and SHALL NOT change them.

The user's groups SHALL keep one stored order, the **rank**. Rank SHALL order Group cards in a column and Group rows in All contacts › Groups. Rank SHALL be presentation order only, never precedence between attention settings. A new group SHALL be ranked last with level By priority. Brief SHALL NOT offer a control to change rank. Ranks that exist SHALL survive this change.

Brief SHALL have 4 built-in sets with levels of their own:

- **Favorites:** effective Contact favorites. Default Always.
- **Everyone else:** Known Contacts in no group. Default By priority.
- **Unknown senders:** Contacts that are not Known. Default Never.
- **Services:** Contacts classified as services and in no group. Default Never.

Built-in sets SHALL be editable in level and SHALL NOT be renamed, deleted or reordered. In a column and in the Groups list, built-in sets SHALL come in the order above. Imported Contact Groups SHALL come after the ranked local Groups, ordered by source, account and display name with stable native ties. Their attention defaults to By priority unless a verified group-level source preference exists, with explicit local attention taking precedence. Services and Everyone else SHALL describe only known, otherwise-unhandled Contacts.

A level change SHALL apply immediately to inheriting Contacts without altering explicit Contact overrides. Existing Forward, Usual and Quiet choices SHALL map to Always, By priority and Never without resetting user data. Existing storage and legacy API level codes SHALL remain compatibility encodings of this single preference, not an independent priority system. Favorites and all other existing explicit values SHALL survive upgrade.

#### Scenario: Move a Group to another level
- **WHEN** the user opens the Vendors card and chooses Move, then Never
- **THEN** the card is in the Never column, members without a personal choice follow Never, and the level survives relaunch

#### Scenario: Reordering by keyboard
- **WHEN** the user focuses the Work VIPs card with the keyboard
- **THEN** Brief offers Move between levels, offers no control that changes rank, and keeps the stored order after relaunch

#### Scenario: Built-in rows
- **WHEN** the user moves Services to By priority
- **THEN** Services is in the By priority column, keeps its name, and keeps By priority after relaunch

#### Scenario: Change the Favorites default
- **WHEN** the user moves Favorites from Always to By priority
- **THEN** currently favorited Contacts without a personal override inherit By priority, and personal Never choices stay Never

#### Scenario: Rank survives without a control
- **WHEN** a profile has Work VIPs at rank 1 and Close family at rank 2, both Always
- **THEN** the Always column shows Work VIPs before Close family, and no control changes that order

### Requirement: People is ordered and narrowed by group

People SHALL offer 3 tabs in this order: Review, Priority rules and All contacts. People SHALL keep New contact and Identities in its header on each tab. An address with a scope and no tab SHALL open All contacts with that scope. An address with no scope and no tab SHALL open Review when a decision waits and All contacts in all other cases, without a wait for a count and without a tab change after the first paint. Explicit tabs, Back/Forward restoration and saved launch locations SHALL preserve their tab, list, scope and position. Each earlier People, Attention rules and Groups address SHALL open the equivalent tab.

All contacts SHALL have 2 lists, People and Groups.

**People** SHALL offer search by name, role or address, a bounded Group picker, a People/Services choice and an order choice (Recent first, A–Z). The Group picker SHALL offer All groups, Favorites, each Group with its origin and account when names match, No group, and Unknown senders. Choices SHALL combine before pagination. The list SHALL page at 50 Contacts by cursor and SHALL show the page position and the total. Each row SHALL show the name, a Favorite mark, relationship, identity count, item count, Groups or "No group", the effective attention with its source, and the last interaction. A personal choice SHALL be visibly different from an inherited level. Unknown rows SHALL retain their identifier and source-attributed name suggestions. The row's only attention control SHALL be Manage attention. Selecting a row SHALL open the Contact page.

**Groups** SHALL offer search by Group name and New group. It SHALL list local and imported Groups with their people count, origin, level and the count of members handled differently, then the 4 built-in sets with their counts and levels. An open Group SHALL show its first members, a control to show all, and the membership controls that its origin permits. Unknown senders SHALL link to Review with the review count. The list SHALL NOT change a level.

This layout SHALL NOT add relationship-health scores or sorting.

#### Scenario: Fresh People visit
- **WHEN** the user opens People without a tab or scope and 15 decisions wait
- **THEN** Review opens before any model run finishes

#### Scenario: By group
- **WHEN** the user opens All contacts › Groups with Close family at rank 1 and Work VIPs at rank 2
- **THEN** Close family and Work VIPs show in rank order with their people counts and levels, followed by the 4 built-in sets

#### Scenario: Fresh People visit without decisions
- **WHEN** the user opens People without a tab or scope and no decision waits or the count is not known yet
- **THEN** All contacts opens on People, and the tab does not change when the count arrives

#### Scenario: Existing scoped address
- **WHEN** an existing People address names Product team without a tab
- **THEN** All contacts opens on People with that Group scope and preserves its other filters

#### Scenario: Earlier Attention rules address
- **WHEN** a saved location or link opens the earlier Attention rules address or the earlier Groups and priority address
- **THEN** People opens on Priority rules, or on All contacts › Groups, and Back returns to the page before it

#### Scenario: A group tab
- **WHEN** the user chooses Product team with 64 matching members in the Group picker
- **THEN** page 1 shows 50 members with Next available and Previous unavailable, and the footer reports 64

#### Scenario: Back restores a list
- **WHEN** the user opens a Contact from page 2 of a scoped list and goes Back
- **THEN** the previous tab, list, filters, page and reading anchor return

#### Scenario: Groups unavailable
- **WHEN** Groups cannot be read
- **THEN** People retains usable Contact browsing, reports the Group failure, and offers Retry
- **AND** it does not report unread Group counts as zero

### Requirement: A Contact's effective attention follows explicit choices and inheritance
A Contact's effective attention SHALL resolve from an explicit personal override first, then the Unknown contacts default if its status is unknown, then the Favorites default if it is an effective favorite in Brief, then the most attentive of its local or imported Contact Groups (Always > Based on priorities > Never), then Services when classified as a service, otherwise Everyone else. Unknown senders SHALL use the editable Unknown contacts default, initially Never. A source conversation/message star or a suggested name SHALL NOT establish a Contact favorite or bypass that default. Source contact stars retain their origin and never become copied local favorites. Group rank SHALL break only provenance-display ties, not attention conflicts. A known service explicitly grouped or favorited SHALL follow those higher-precedence choices. A shared sender identity SHALL use the most attentive effective choice of its current holders, without crediting the record to one holder. Personal overrides on a Contact SHALL win over all of its Groups.

Recognition SHALL release the Unknown contacts default without writing a choice. When a Contact becomes known (a qualifying source contact or profile card arrives, the user creates or first names it, or the user approves a suggested name) or the user maps an identity to a known Contact, the Contact or identity SHALL follow the rest of the chain above. Recognition SHALL NOT create, change or clear an explicit personal override. A Contact that later becomes unknown again (for example when its only qualifying card is removed by a complete source snapshot) SHALL again use the Unknown contacts default unless it has an explicit override.

Recomputations SHALL follow changes to overrides, favorites, built-in defaults, Groups, identity holders, Contact kind and known status. People, Contact detail and Attention rules SHALL show the same effective setting and provenance. Prioritized Inbox SHALL use the policy as specified in inbox-attention; Today and Search ordering SHALL remain unchanged. The former highest-ranked-group precedence SHALL no longer apply.

#### Scenario: Most attentive Group wins
- **WHEN** a Contact is in Recruiters (rank 2, Never) and Friends (rank 4, Always)
- **THEN** it inherits Always from Friends despite the higher-ranked Never Group

#### Scenario: Individual wins over Groups
- **WHEN** that Contact is manually set to Never
- **THEN** its effective setting is Never, and reset restores Always from Friends

#### Scenario: Service with no Group
- **WHEN** an ungrouped, unfavorited service has no override and Services is Never
- **THEN** it is muted by default but remains listed under Services and found by Search

#### Scenario: Shared sender with mixed holders
- **WHEN** a shared address belongs to one Never Contact and one Always Contact
- **THEN** its sender setting is Always, its label stays shared, and an applicable message Never setting can still veto it

#### Scenario: Reordering does not change attention
- **WHEN** the user reorders Groups without changing their levels or members
- **THEN** presentation order changes and effective attention does not

#### Scenario: Two groups
- **WHEN** Pedro is in Close family (rank 1, Always) and Friends (rank 4, Based on priorities) with no higher-precedence choice
- **THEN** Pedro inherits Always from Close family, while the rank remains presentation order

#### Scenario: Standard Inbox unchanged
- **WHEN** the user sets Recruiters to Never
- **THEN** Standard still lists its existing eligible messages, while Prioritized places candidates effectively inheriting Recruiters Never in Muted by rule

#### Scenario: Unknown contact with an explicit exception
- **WHEN** an unknown Contact has an explicit Always override
- **THEN** that override wins over Unknown contacts Never while the Contact stays unknown

#### Scenario: A source card makes a Contact known
- **WHEN** an unknown Contact with no override, muted by Unknown contacts Never, gains a qualifying Apple Contacts card and Everyone else is Based on priorities
- **THEN** its effective attention becomes Based on priorities from Everyone else, its sender's Prioritized candidates move from Muted by rule to Needs your attention, and no override is written

#### Scenario: Recognition keeps an explicit Never
- **WHEN** an unknown Contact explicitly set to Never becomes known through a source card, naming or approval
- **THEN** it stays Never with Set directly provenance

#### Scenario: Recognized into a Never Group or as a service
- **WHEN** a newly known Contact with no override is in a local Group set to Never, and another newly known Contact is a service while Services is Never
- **THEN** both are Never, with the Group and Services provenance shown instead of Unknown contact

#### Scenario: Mapping an identity to a known Contact
- **WHEN** the user attaches or links an unknown sender's identity to a known Contact with no override that inherits Always from a Group
- **THEN** that sender's messages follow Always from the Group, and neither Contact's override changes

#### Scenario: A Contact becomes unknown again
- **WHEN** a complete source snapshot removes the only card that made a Contact known, and it has no name, creation or approval by the user and no override
- **THEN** it uses the Unknown contacts default again

#### Scenario: Acquired contact favorite
- **WHEN** a known Contact is in Google's starred contact group and has no personal override
- **THEN** it follows the Favorites default with Google provenance without creating a local favorite

#### Scenario: Imported group changes
- **WHEN** a complete source snapshot removes a known Contact from an imported Always Group
- **THEN** its inheritance is recomputed without editing its local memberships or personal override

### Requirement: Imported groups and conversations preserve scope

Brief SHALL show imported Apple and Google contact Groups in All contacts › Groups with source and account attribution, the current resolved local member count, a separately labelled provider count when available, and members without membership-edit controls. On the board, an imported Group's card SHALL show its name and resolved count, SHALL show its source and account when another Group has the same name, and SHALL list members without Add, Remove, Rename or Delete. Every membership mutation route SHALL reject an imported group even if invoked outside the UI. Names that match across accounts or a local Group SHALL stay distinct. A partial snapshot SHALL not remove committed members, and missing card projections SHALL be disclosed as unresolved membership.

Slack channels, native group DMs and WhatsApp/iMessage group chats SHALL be manageable as conversation-scoped attention targets with source-owned participant views. Their star/mute preferences SHALL apply only inside that conversation and SHALL NOT create a global Contact Group or change participants' sender settings. Participant history SHALL NOT be presented as a complete current membership list.

#### Scenario: Local group edit
- **WHEN** the user adds or removes a Contact from a Brief-created Group
- **THEN** its membership and inherited attention change durably without a provider write

#### Scenario: Imported mutation refused
- **WHEN** a user or stale UI requests Add, Remove, Rename or Delete on an imported Group
- **THEN** Brief refuses the mutation as source-owned and keeps committed membership

#### Scenario: Imported Group level
- **WHEN** the user moves the imported Group Coworkers to Never on the board
- **THEN** its level is Never in Brief, and its source name and membership are unchanged

#### Scenario: Channel mute stays in the channel
- **WHEN** a Slack channel is muted and a member sends an otherwise eligible DM
- **THEN** that channel's setting does not mute the DM

#### Scenario: Incomplete roster
- **WHEN** a channel has only held message participants and no verified complete membership snapshot
- **THEN** Brief labels the participant list incomplete rather than claiming all members

#### Scenario: Duplicate imported names
- **WHEN** two Google accounts and a local Group each have Product team
- **THEN** the rows and the cards retain distinct identities, origin labels, membership and attention choices

### Requirement: Favorites show current Contact origins

Brief SHALL use an eligible acquired Contact star as the default. A saved Brief choice SHALL take precedence. Unfavorite SHALL save a local opt-out for an acquired favorite. Favorite SHALL restore the local favorite. Source stars and explicit personal attention overrides SHALL stay as recorded.

#### Scenario: Imported Contact star

- **WHEN** an eligible Google Contacts star is acquired and the Contact has no explicit Brief choice
- **THEN** the Contact page shows a favorite that the user can remove in Brief
- **AND** People Favorites and the Chat rail each show the Contact once

#### Scenario: Unfavorite in Brief

- **WHEN** the user unfavorites a source-starred Contact in Brief
- **THEN** the Contact page shows an unfavorited state and both lists remove the Contact
- **AND** the source star stays recorded and the local choice survives a relaunch and a source refresh
- **AND** the user can favorite the Contact again in Brief

#### Scenario: Write failure

- **WHEN** Brief cannot save the favorite choice
- **THEN** Brief shows the error and restores the last committed state on both lists and the Contact page

### Requirement: Contact favorite views share effective membership

The Contact page, People Favorites, and the Chat rail SHALL use the effective Contact favorite state. People Favorites SHALL be the Favorites scope of All contacts and the Favorites card on the board. The Favorites scope SHALL show each eligible Contact once, with its origins. Count and filter before paging at 50 rows. With the order Recent first, sort by latest interaction, with undated Contacts last. Break ties by name and stable ID. Disclose incomplete source coverage. Restart at the first page when a continuation is stale.

#### Scenario: Eligible source evidence

- **WHEN** Brief acquires Google Contacts starred membership
- **THEN** it qualifies as Contact favorite evidence
- **AND** Apple contact lists, message stars, conversation stars, and conversation frequency do not establish Contact favorites
- **AND** the favorite does not change Contact recognition, Contact kind, or source identity

#### Scenario: Favorite in Brief and Google

- **WHEN** the same Contact has a Brief favorite and an eligible Google Contacts star
- **THEN** Brief shows it once with both origins
- **AND** removing it in Brief preserves the Google Contacts star

#### Scenario: Message stars do not favorite senders

- **WHEN** the user stars a message or a conversation
- **THEN** that action does not add the Contact to People Favorites

#### Scenario: Favorite remains Unknown

- **WHEN** the user favorites an Unknown Contact that has no explicit attention override
- **THEN** the Contact remains Unknown and still inherits the Unknown default

#### Scenario: More than one favorite page

- **WHEN** 64 effective Contact favorites have different alphabetical and interaction orders
- **THEN** the first page of the Favorites scope shows the 50 most recent favorites and reports 64 in total

#### Scenario: No favorites

- **WHEN** the completed reads confirm that People has no effective Contact favorites
- **THEN** the Favorites scope says that there are no favorites, explains how to add one, and offers All groups

#### Scenario: Remove a favorite on the board
- **WHEN** the user opens the Favorites card and removes Ana Lima
- **THEN** Ana Lima is not a Favorite on the Contact page, in the Favorites scope or in the Chat rail

### Requirement: The board shows each level as a column of Groups and people

Attention rules › People and groups SHALL show 3 columns in this order: Always, By priority and Never. Each column SHALL show its level name and the count of people whose effective level is that level.

Each Group and each built-in set SHALL be a card in the column of its level. A closed card SHALL show the name and the count. An open card SHALL show its first members and a control to show all of them in All contacts. Where the origin permits, an open card SHALL offer Add a person, Remove for each member, Rename and Delete. Each card SHALL offer Move with the 3 levels and a mark on the current level. The Unknown card SHALL link to Review with the review count.

Each column SHALL have a "Chosen for one person" block that lists the Contacts with a personal choice at that level, with a count. Each row SHALL offer Move and Reset to group. A row for an Unknown Contact SHALL offer Review again in place of Reset to group. The block SHALL show its first 5 rows and a control to show all. A column with no personal choice SHALL NOT show the block.

Each column SHALL offer Add a person or group. Adding a person SHALL store a personal choice at that column's level. Adding a Group SHALL move that Group to that column. A search field SHALL find a Group or a person. Selecting a Group SHALL open its card. Selecting a person SHALL use the Manage attention behavior.

The board SHALL show one intro sentence and SHALL NOT show per-person explanation lines, card type labels or a rule ladder. After each saved change the board SHALL say what changed and SHALL offer Undo for that change until the user navigates. All moves SHALL be possible with the keyboard.

#### Scenario: Cards by level
- **WHEN** Family is Always, Book club is By priority and Vendors is Never
- **THEN** each card is in its column with its member count, and Favorites, Everyone else you know, Unknown and Services are in the columns of their levels

#### Scenario: Personal choice
- **WHEN** Tom Keller is a member of Coworkers (By priority) and has a personal Never choice
- **THEN** Tom Keller is in "Chosen for one person" under Never with Move and Reset to group

#### Scenario: Reset to group
- **WHEN** the user activates Reset to group for Tom Keller
- **THEN** the personal choice is removed, Tom Keller follows Coworkers, the row leaves the block, and the board offers Undo

#### Scenario: Add a person to a column
- **WHEN** the user activates Add a person or group under Always and selects Olivia Park
- **THEN** Olivia Park has a personal Always choice and is in the block under Always

#### Scenario: Undo a move
- **WHEN** the user moves Vendors to Always and activates Undo
- **THEN** Vendors is in the Never column again and its members' levels are as before

#### Scenario: A write fails
- **WHEN** Brief cannot save a move
- **THEN** the card or row stays in its earlier column and the board shows the error

#### Scenario: Compact width
- **WHEN** the window is narrow
- **THEN** the columns stack in the order Always, By priority, Never, and each control keeps its label

### Requirement: Manage attention opens the board without a saved change

A Contact row in All contacts SHALL offer Manage attention on hover and on focus. Activating it SHALL open Attention rules › People and groups and SHALL show that Contact in the "Chosen for one person" block of the column of the Contact's current effective level, as a temporary record. The record SHALL be visibly different from saved rows and SHALL say that it is not saved. Brief SHALL NOT store a choice, change a level or change a message's section when the record shows.

The temporary record SHALL offer one button for each other level, a button that keeps the current level, and Close. A level button or Keep SHALL store a personal choice at that level. The record SHALL then be a normal row, and the board SHALL say what changed with Undo and a link back to All contacts. Close, Back or a tab change SHALL remove the record and store nothing.

When the Contact has a personal choice already, the board SHALL highlight the existing row and SHALL NOT show a temporary record. A Group row in All contacts › Groups SHALL offer Manage attention, which SHALL open the board with that Group's card open and highlighted.

#### Scenario: Open in the current column
- **WHEN** Olivia Park follows Everyone else at By priority and the user activates Manage attention on the row
- **THEN** the board shows Olivia Park as a temporary record under By priority, the column counts and the preview are as before, and no personal choice is stored

#### Scenario: Move from the temporary record
- **WHEN** the user activates Never on the temporary record
- **THEN** Olivia Park has a personal Never choice and is a normal row under Never, and the board reports the messages from this week that changed section

#### Scenario: Keep the current level
- **WHEN** the user activates Keep at By priority
- **THEN** Olivia Park has a personal By priority choice that stays when the Everyone else default changes

#### Scenario: Leave without a decision
- **WHEN** the user activates Back to All contacts or Close
- **THEN** the record is removed, Olivia Park has no personal choice, and All contacts returns to its earlier page and position

#### Scenario: Person with a personal choice
- **WHEN** the user activates Manage attention on Tom Keller, who has a personal Never choice
- **THEN** the board highlights Tom Keller's row under Never and shows no temporary record

#### Scenario: Group row
- **WHEN** the user activates Manage attention on Design team in All contacts › Groups
- **THEN** the board opens with the Design team card open and highlighted

### Requirement: One tooltip explains the source of a level

Brief SHALL have one attention source tooltip. It SHALL show on the attention cell of a Contact row in All contacts and on Reset to group on the board, on hover and on keyboard focus. Escape SHALL close it. Its content SHALL be available to assistive technology.

The tooltip SHALL show a title with the level, then one row for each source that applies to the Contact, in precedence order: the personal choice, the Unknown senders default, Favorites, each Group the Contact is in, then Everyone else or Services only when no earlier row applies. Each row SHALL show the source and its level. The row that decides SHALL be marked. When 2 or more rows show, a last line SHALL state the rule that decided.

On the attention cell, the title SHALL be the current effective level. On Reset to group, the tooltip SHALL leave out the personal choice, and the title SHALL be the level after reset. The rows and the result SHALL come from the same precedence owner that decides the effective level.

#### Scenario: Personal choice over Favorites and a Group
- **WHEN** Jonas Berg is a Favorite (Always), a member of Design team (Always) and has a personal By priority choice
- **THEN** the tooltip on the attention cell shows "Set for Jonas, By priority" as the deciding row, then Favorites and Design team, and the line that a choice for one person comes first

#### Scenario: Reset preview
- **WHEN** the pointer is on Reset to group for Jonas Berg
- **THEN** the tooltip title is Always after reset, Favorites is the deciding row, Design team shows below it, and the line says that Favorites come before groups

#### Scenario: Two Groups
- **WHEN** a Contact with no personal choice and no favorite is in Book club (By priority) and Family (Always)
- **THEN** Family is the deciding row and the line says that the most attentive group applies

#### Scenario: One source
- **WHEN** a Contact follows only Everyone else
- **THEN** the tooltip shows one row and no rule line
