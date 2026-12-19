# Message Stars Specification

## Purpose

Let the user star or unstar one exact held mail or chat message in Brief, keep that choice across restart and keep it distinct from conversation favorites. Supported providers receive the change after the user allows it, and every message shows truthfully whether the original app has it.

## Requirements

### Requirement: An exact message can be starred and unstarred
Every held live Gmail, Apple Mail, Outlook Mail, Slack, WhatsApp and iMessage message SHALL offer a Star control. It appears in live mail readers, Inbox email and chat readers, Chat histories and discussion panes, Threads cards, Contact chat-source histories, live Content details and Ask's live thread pane.

What the choice applies to:
- Star and Unstar SHALL apply to that exact record in its own account and SHALL persist across relaunch.
- Two messages with the same native ID in different accounts SHALL keep independent stars.

What the choice SHALL NOT change:
- conversation favorites, Brief conversation stars, Contact favorites or Inbox membership;
- read state or drafts;
- any other message.

Control states:
- The control SHALL show starred or not starred from the message's effective star (see "Effective star and reconciliation").
- It SHALL have an accessible name and state, a tooltip naming the sync status, keyboard operation and visible focus.
- It SHALL follow the toolbar's existing hover, focus, touch and recycled-row rules.

Where no Star control appears: Frozen Ask source copies, Contact cards, events, notes and Drive files.

#### Scenario: Two stars in one conversation survive restart
- **WHEN** the user stars two messages in one WhatsApp chat, favorites and then unfavorites the chat, and relaunches Brief
- **THEN** both messages remain starred, the chat's favorite state followed only the favorite actions, and no other message is starred

#### Scenario: Equal native IDs in two accounts
- **WHEN** two Slack accounts hold messages with the same conversation and timestamp and the user stars the message in the first account
- **THEN** only that account's message is starred

#### Scenario: Star is not read state
- **WHEN** the user stars an unread message in Inbox's reader
- **THEN** its read state, Inbox membership and the conversation's Brief star are unchanged

#### Scenario: Frozen copies have no star
- **WHEN** the user opens a saved Ask source copy
- **THEN** no Star control appears on it

### Requirement: Each source has a declared star sync capability
Brief SHALL declare per source whether exact-message stars sync natively. Only a capability verified to produce a user-visible native star SHALL be supported.

| Source | Capability | Native star |
| --- | --- | --- |
| Gmail | supported | STARRED label on the exact message |
| Outlook Mail | supported | flag on the exact message (`flagged` / `notFlagged`) |
| WhatsApp | Only in Brief until a separate change verifies native starring through the pinned helper | — |
| Apple Mail | Only in Brief | — |
| Slack | Only in Brief | Slack's legacy stars are not user-visible |
| iMessage | Only in Brief | Messages has no message star |

A star on an Only in Brief source SHALL be labelled "Only in Brief" and SHALL NOT claim or attempt a provider change. A record retained Deleted at source SHALL accept only an Only in Brief star whatever its source.

A provider star Brief acquires on an Only in Brief source SHALL show as the message's star, with the provider named in the status. Examples are "Flagged in Apple Mail" and "Starred in WhatsApp". No second read-only mark SHALL show beside the Star. Unstarring that message in Brief SHALL record a Brief-local "not starred" choice: the message SHALL show not starred in Brief, the status SHALL say that the provider still has its star (for example "Still flagged in Apple Mail"), and nothing SHALL be sent to the provider.

#### Scenario: Slack message star
- **WHEN** the user stars a Slack message
- **THEN** it is starred in Brief, labelled Only in Brief, and nothing is sent to Slack

#### Scenario: Apple Mail flag and a Brief star
- **WHEN** a message is flagged in Apple Mail and the user stars and then unstars it in Brief
- **THEN** the message shows starred with "Flagged in Apple Mail", then starred with "Only in Brief", then not starred with "Still flagged in Apple Mail", and Mail is unchanged

#### Scenario: WhatsApp star removed in Brief
- **WHEN** the user unstars a message that is starred in WhatsApp and Brief later reads WhatsApp's starred messages again
- **THEN** the message stays not starred in Brief, its conversation is not listed in Starred for that message, and nothing is sent to WhatsApp

#### Scenario: Retained source-deleted record
- **WHEN** the user stars a Gmail message retained Deleted at source in its Content detail
- **THEN** the star is saved as Only in Brief and no Gmail request is made

### Requirement: Supported stars sync to the provider with truthful status
For a supported source, starring or unstarring SHALL first commit the local choice and then send one provider write that sets the exact message's native star to the chosen state.

Status shown with the star:
- **Saving**: while the write is in flight, the status SHALL be Saving.
- **Synced**: after the provider confirms success, the status SHALL be Synced. The star is then the provider's own star.
- **Not synced · Retry**: after a provider refusal, network failure, expired or missing grant, removed target or an interrupted write, the local choice SHALL stay and SHALL NOT roll back. The reason SHALL be one of:
  - "Review Google permissions", which opens the owning Google account's shared permissions in Settings, or "Allow star sync in Outlook", which starts that account's consent;
  - "Message no longer in Gmail" or "Message no longer in Outlook";
  - "Couldn't reach Gmail" or "Couldn't reach Outlook".

Write rules:
- Retry SHALL send the current local choice once.
- Brief SHALL send provider star writes only in response to the user's Star, Unstar or Retry. It SHALL never schedule or repeat them in the background.
- A write interrupted by quit or a crash SHALL show Not synced at the next launch and SHALL be sent again only by Retry.
- Repeated toggles SHALL send at most one write per message at a time. When the write in flight finishes and the local choice differs, Brief SHALL send one more write for the newest choice.
- A star SHALL never be reported as Synced from a successful-looking API response that does not match the exact message and state.

Write scope:
- Writes SHALL change only the STARRED label (Gmail) or the flag status (Outlook) of that one message.
- The Gmail write SHALL run only `gmail.messages.modify` with exactly `--add STARRED` or `--remove STARRED`.
- The Outlook write SHALL be only `PATCH /me/messages/{id}` with a body containing only the flag status.
- The access token SHALL travel only in the helper's environment or request header, never in arguments or logs.
- Diagnostics SHALL carry fixed codes only, never message text or addresses.

Disconnected and removed accounts:
- A retained disconnected account SHALL keep its stars and SHALL NOT dispatch.
- An account pending deletion SHALL refuse new star choices.

#### Scenario: Gmail star synced
- **WHEN** the user stars a held Gmail message on an account that granted star sync and Gmail accepts the change
- **THEN** the message shows starred and Synced, and the next Gmail check finds the STARRED label on that message only

#### Scenario: Network failure and restart
- **WHEN** an Outlook unflag fails because the network is down and the user relaunches Brief
- **THEN** the message stays unstarred with Not synced · Retry after relaunch, no write is sent until the user chooses Retry, and Retry sends exactly one write

#### Scenario: No star-sync grant
- **WHEN** the user stars a Gmail message on an account without the star-sync grant
- **THEN** the star is saved locally, the status says Not synced with "Review Google permissions", and no Gmail star write is made until the account grants the permission through shared Google consent and the user chooses Retry

#### Scenario: Rapid toggles
- **WHEN** the user stars, unstars and stars a Gmail message within one second
- **THEN** at most one write is in flight at a time, the final provider state is starred, and the status ends Synced

#### Scenario: Quit mid-write
- **WHEN** Brief quits while an Outlook star write is in flight
- **THEN** the next launch shows the local choice with Not synced · Retry and sends nothing by itself

### Requirement: Star sync is allowed per account
Brief SHALL ask for provider write access for stars per account through the provider consent described below. Holding a permission SHALL NOT by itself authorize a provider star write.

How each provider asks:
- **Gmail.** Every normal Google consent SHALL request `gmail.modify` with the other account permissions. Settings SHALL offer the shared Grant access to all action when star permission is missing and SHALL NOT offer a separate Allow star sync button for Google. A message missing that permission SHALL offer Review Google permissions, opening that account's Google Settings. Gmail read and compose credential protection SHALL remain in effect.
- **Outlook Mail.** Brief SHALL ask for `Mail.ReadWrite` through incremental Microsoft consent. An account that already granted compose writing SHALL need no further consent.

After the consent:
- A denied, cancelled or admin-approval-needed consent SHALL leave stars local with Not synced and the matching reason.
- Revoked or expired access SHALL turn later writes Not synced rather than failing silently.
- Settings SHALL show each account's star-sync state. Missing Gmail permission SHALL use the shared Google account action; Outlook SHALL keep Allow star sync while its grant is missing.
- Removing the grant at Google or Microsoft SHALL keep local stars, and later writes SHALL show Not synced with the matching Google review or Outlook Allow reason.

#### Scenario: Allow from the message
- **WHEN** the user chooses "Review Google permissions" from a Not synced Gmail star, then chooses Grant access to all for its owning account and completes Google's consent
- **THEN** if Google granted star sync the account holds that permission, Gmail reading continues unchanged, and a subsequent explicit Retry sends the star; consent alone sends no pending star

#### Scenario: Compose already granted on Outlook
- **WHEN** an Outlook account that granted compose writing stars a message
- **THEN** no new consent is shown and the flag write is sent

#### Scenario: Consent refused
- **WHEN** the user cancels Microsoft's consent for star sync
- **THEN** the star stays local with Not synced and "Allow star sync in Outlook", and Outlook reading is unaffected

#### Scenario: Google star permission declined
- **WHEN** the user completes shared Google consent but withholds star sync
- **THEN** Gmail stars remain local with Not synced and Review Google permissions, the account still offers Grant access to all, and no star writes are sent automatically

### Requirement: Effective star and reconciliation follow the newest choice
For a supported source, the message's effective star SHALL be the local choice while that choice is Saving or Not synced. It SHALL also be the local choice after Synced, until a provider check that started after the confirmation observes the message. Otherwise it SHALL be the provider's acquired star.

How provider observations apply:
- A provider change observed by such a later check SHALL replace the effective star and SHALL clear the local choice, with no write back.
- A check that started before the latest local choice, or one that observes the message while a local choice is Saving or Not synced, SHALL NOT overwrite that choice. It SHALL keep the Not synced status.

Unknown provider state:
- Unknown provider star state SHALL stay distinct from not starred.
- On an Only in Brief source with a provider star (Apple Mail, WhatsApp), the effective star SHALL be the local choice when Brief holds one, and the provider's acquired star otherwise. A provider observation SHALL NOT replace or clear that local choice. The choice SHALL stay until the user changes it in Brief.
- On Slack and iMessage, an Only in Brief star SHALL be its local choice alone.

Where the effective star is used: the Star control, the Starred list, Starred origins and the attention message-star fact SHALL all use the same effective star.

#### Scenario: Unstarred in Gmail after a synced star
- **WHEN** a message starred in Brief is Synced and the user later removes its STARRED label in Gmail
- **THEN** after the next Gmail check, Brief shows it unstarred and sends no write

#### Scenario: Pending local choice survives an import
- **WHEN** an unstar is Not synced and the next Outlook check still reports the message flagged
- **THEN** Brief keeps it unstarred with Not synced · Retry and does not adopt the flag

#### Scenario: Stale check after a successful write
- **WHEN** a Gmail check that started before a successful star write commits the message without STARRED
- **THEN** the message stays starred and Synced until a check started after the write observes it

### Requirement: Message stars follow record and account lifecycle
Delete from Brief of a record SHALL remove its exact-message star and any record-keyed Brief mail star for that record, without a provider write. This includes every retained version.

Account lifecycle:
- Account Delete SHALL remove all of the account's message stars.
- A retained Disconnect SHALL keep them, with no dispatch.
- A star write whose account starts deletion SHALL be abandoned with no success claim.

Records that leave live states:
- A record that becomes Deleted at source SHALL keep its star as Only in Brief. A pending write to it SHALL end Not synced with "Message no longer in Gmail" or "Message no longer in Outlook".
- An ordinary reimport SHALL NOT restore a star removed by Delete from Brief.

#### Scenario: Delete from Brief removes stars
- **WHEN** the user accepts Delete from Brief for a starred threadless Gmail message that also has a record-keyed Brief mail star
- **THEN** both stars are gone, Starred no longer lists it, and Gmail receives no request

#### Scenario: Retained Disconnect
- **WHEN** an Outlook account with a Not synced star is disconnected with Keep
- **THEN** the star remains visible on its retained message and no write is sent

### Requirement: Message stars respect effective Never
A message's effective star SHALL count as its exact-message star for Prioritized candidacy under inbox-attention. An effective Never from the sender, the conversation or a matched rule SHALL still place the message in Muted by rule. The message SHALL remain listed in Starred. Starring SHALL NOT approve a name, change a Contact or write an attention choice.

#### Scenario: Starred message from a Never sender
- **WHEN** the user stars an incoming message whose sender's effective attention is Never
- **THEN** the message appears in Starred, stays Muted by rule, and does not enter Needs your attention

### Requirement: Consistent message toolbar icons

In every host and source that offers a message star, the star SHALL match the size, alignment and target of adjacent actions in both states.

#### Scenario: Focus a starred message
- **WHEN** hover or keyboard focus reveals the message toolbar
- **THEN** the filled or outline star uses the same 16 CSS pixel icon box and 32 CSS pixel target as its neighbors
