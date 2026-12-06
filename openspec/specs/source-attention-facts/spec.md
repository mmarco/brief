# source-attention-facts Specification

## Purpose

Provide trustworthy source-scoped preferences and memberships for attention without copying provider settings into user choices or inferring facts that the integration cannot read.

## Requirements

### Requirement: Source preferences retain their original target and provenance
Every acquired attention fact SHALL identify its source account, original target, acquisition generation and known/unknown capability state. Contact favorites, conversation stars/mutes and exact-message stars SHALL remain different scopes. Mutes with finite expiry SHALL cease to apply at their boundary and after resume using an injected local clock. Missing evidence SHALL NOT mean unmuted, unstarred or empty membership. User overrides SHALL be stored separately and source refresh SHALL never overwrite them.

#### Scenario: WhatsApp message star
- **WHEN** WhatsApp reports one starred message
- **THEN** the star applies to that message and does not favorite its sender or star every message in the chat

#### Scenario: Expiring mute
- **WHEN** a WhatsApp chat mute expires while Prioritized is open or the app resumes after expiry
- **THEN** the effective conversation default and affected counts/reasons refresh without a provider request

#### Scenario: Equal-total change
- **WHEN** a committed refresh swaps one starred or muted target for another with unchanged totals
- **THEN** affected lists, reasons and cursors refresh to the new membership

### Requirement: Additional acquisition is bounded and read-only
Brief SHALL reuse existing Slack conversation preferences, WhatsApp chat mutes/message stars and Gmail/Apple Mail/Outlook Mail message stars (Outlook Mail's flag, from a held folder only). It SHALL acquire Apple contact groups/membership, Google contact group names/membership and contact stars, and Gmail thread mutes through the existing source acquisition owners. Google membership SHALL be associated through native contact references, not equal display names. Apple groups SHALL use the existing Contacts grant. Opening People or Rules SHALL not initiate acquisition, request new channel history or fetch a provider directory.

New metadata walks SHALL use bounded pages of at most 500 facts and yield between pages. A publish that removes a prior fact or member SHALL require explicit removal evidence or a verified complete snapshot of that same source/account/scope. Partial, malformed, failed or stale-generation runs SHALL preserve last committed facts and disclose incompleteness. Gmail mute search SHALL prove thread mapping and complete pagination; missing Inbox membership alone SHALL never prove muting.

#### Scenario: Google renamed group
- **WHEN** a complete Google group read renames a group whose native ID and membership remain unchanged
- **THEN** the imported Group updates its label, retains local attention settings and does not merge with an equally named local Group

#### Scenario: Partial Apple group snapshot
- **WHEN** Contacts permission is lost or a native group/member enumeration fails after returning some members
- **THEN** no committed member is removed and the previous snapshot is marked stale or unavailable

#### Scenario: Gmail archived but not muted
- **WHEN** a Gmail message is outside Inbox without verified mute evidence
- **THEN** Brief does not mark its thread muted

#### Scenario: Large Gmail history import
- **WHEN** a Gmail source check starts while its initial message history is still being imported
- **THEN** the existing acquisition owner reads and publishes the bounded current-generation mute snapshot before the message walk, without waiting for the full mailbox

#### Scenario: Gmail history fails after mute publication
- **WHEN** a complete mute snapshot changes the held thread set and the later message or file walk fails
- **THEN** the committed mute facts remain and the affected account is announced even when its coverage generation did not change

#### Scenario: Stale worker
- **WHEN** a metadata run returns after its account generation or helper-store epoch changed
- **THEN** publication is refused and neither preferences nor memberships change

#### Scenario: Outlook Mail flag
- **WHEN** a held Outlook Mail message carries Outlook's flag
- **THEN** Brief reuses that acquired flag as the message's star, reports Outlook Mail as its origin and makes no Microsoft request

### Requirement: Capability gaps remain explicit
Unsupported and not-yet-acquired SHALL be distinct from known false. This change SHALL NOT claim iMessage favorites/pins or mute evidence, WhatsApp native conversation Favorites, Slack individual saved-message stars/user-group membership, or Apple Mail or Outlook Mail conversation mutes without a verified pinned read-only contract. Slack channels/group chats SHALL still offer local conversation rules, even when complete participant membership is unavailable. Verified WhatsApp contact/profile evidence SHALL be distinguished from push names learned only through messages; a helper contact table name alone is not proof.

#### Scenario: Unsupported iMessage mute
- **WHEN** Rules shows an iMessage conversation with no acquired mute capability
- **THEN** it says source mute is unavailable and still allows a local conversation override

#### Scenario: Push-name cache
- **WHEN** wacli stores a sender push name in a contacts table but exposes no trustworthy profile/roster provenance
- **THEN** Brief uses it only as a suggestion and does not mark the Contact known

#### Scenario: Unsupported Outlook Mail mute
- **WHEN** Rules shows an Outlook Mail conversation
- **THEN** it says source mute is unavailable and still allows a local conversation override, and a Brief star on the conversation is its local conversation star

### Requirement: Facts follow account and retained-data lifecycle
Disconnect with Keep SHALL retain last committed source facts and imported memberships with access/freshness notices, making no further acquisition request. Delete SHALL remove that account's source facts and imported membership evidence, but SHALL preserve user names/approvals, local Groups, decisions and anchored explicit choices where the target still exists. Removing accounts SHALL be excluded before reads, and late writes SHALL not resurrect them. Imported Group settings that outlive deleted membership SHALL be retained as dormant user choices keyed to verified source/native identity, never displayed as a current empty source Group.

#### Scenario: Delete an imported group account
- **WHEN** an account owning an imported Group is deleted while a member also belongs to a local Group
- **THEN** the imported membership disappears, the local Group/member and user details survive, and effective attention recomputes

#### Scenario: Retained offline account
- **WHEN** a disconnected retained Slack account has a committed mute
- **THEN** Prioritized applies that fact with retained freshness and performs no provider call
