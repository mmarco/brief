# contact-reply Specification

## Purpose

Lets the user write to a Contact from that Contact's page, on any channel Brief can already send through. Each send goes through that source's own composer rules, so nothing about drafts, approval or recovery is weaker than in Chat or Inbox.

## Requirements

### Requirement: The reply box lists the channels Brief can send on
The reply box SHALL sit below a Contact's conversation. Its channel picker SHALL list, for each connected source account (enabled and not being deleted), the channels Brief can write to this Contact on:

- **Slack DM:** only when Brief holds an existing direct conversation with the Contact in that workspace, named by the Contact's Slack handle. Brief SHALL NOT start a Slack conversation.
- **WhatsApp:**
  - the existing direct chat with the Contact;
  - otherwise one of the Contact's phone numbers, which the first Send checks and turns into a chat under whatsapp-sending.
- **iMessage or SMS:**
  - the existing direct chat with the Contact, with the service that chat uses;
  - otherwise one of the Contact's phone numbers or email addresses as an approved direct recipient, with the service stated (an email address is iMessage only).
- **Gmail, Apple Mail and Outlook:** one entry per account that can compose, addressed to the Contact's email address.

Each entry SHALL show the source, the account when the source has two or more, and the address, handle or number it writes to. When a channel has several addresses, the entry SHALL use the one either person used most recently.

On entry from any source conversation, the picker SHALL prefer the unique eligible direct destination for that Contact on the originating source and account. It SHALL preserve each destination's draft and any explicit selection during this visit. It SHALL NOT save the automatic choice as a preference, select a group or channel as the recipient, or send. For ordinary entry or an unavailable or ambiguous match, the picker SHALL use the last eligible choice, then the channel of the newest eligible record.

A Contact with no channel Brief can write to SHALL show no reply box and no placeholder. Its records keep their own actions.

#### Scenario: Channels for a Contact
- **WHEN** Jonas has a held Slack DM in the Northwind workspace, an iMessage chat on +1 555 0100 and the address jonas@northwind.example, and the user has Gmail connected
- **THEN** the picker lists "Slack DM @jonas", "iMessage +1 555 0100" and "Gmail jonas@northwind.example", and opens on the channel of the newest record either of them sent

#### Scenario: Slack without a DM
- **WHEN** a Contact appears only in Slack channels and has no direct conversation with the user
- **THEN** no Slack entry is listed

#### Scenario: Two Gmail accounts
- **WHEN** the user has two Gmail accounts that can compose
- **THEN** the picker lists one Gmail entry per account, each naming its From address

#### Scenario: Nobody to write to
- **WHEN** a Contact's only identity is a calendar organizer address with no mail account that can compose
- **THEN** the page shows no reply box, and the conversation ends at the newest record

#### Scenario: Enter from a Slack channel
- **WHEN** the user opens a sender with a saved eligible DM in that workspace and a remembered email choice
- **THEN** the box shows the DM and its own draft
- **AND** the email draft and remembered choice remain intact

#### Scenario: No matching direct destination
- **WHEN** the source account has no eligible match and the Contact has a remembered eligible email choice
- **THEN** the picker retains the email choice without creating a DM or requesting permission

#### Scenario: Multiple source accounts
- **WHEN** the user opens a Contact from a message and the same service has multiple accounts
- **THEN** a unique eligible match on that account takes precedence over a remembered choice
- **AND** the user can change the selection without a late lookup reversing it

### Requirement: The reply box tells the truth about a channel that cannot send yet
A channel that needs a step before it can send SHALL say so, and SHALL take the user to that step. It SHALL NOT pretend to send:

- **Mail without a write grant:** the existing grant flow that enables sending (email-compose).
- **A Slack workspace whose session is lost, or one that is stopped:** Reconnect in Settings.
- **WhatsApp unlinked:** Link in Settings.
- **Messages without Automation permission:** after the first explicit Send, the macOS prompt; when denied, how to allow Brief in System Settings, as imessage-sending says.

An uncertain delivery SHALL show Check and, only after explicit confirmation of the duplicate risk, Send again. A failed save or send SHALL keep the draft and say why.

Switching channels SHALL keep each channel's draft. Leaving the page or relaunching Brief SHALL keep every draft and every attempt's outcome. Viewing the page SHALL NOT open a kept mail draft (which would hold the account's mail sync); it waits behind Continue your draft until the user chooses it.

#### Scenario: Mail sending not allowed yet
- **WHEN** the user chooses Gmail on an account with no gmail.compose grant and starts typing
- **THEN** the box offers the existing grant flow that enables sending, and no draft is written to Gmail until the grant succeeds

#### Scenario: Messages Automation denied
- **WHEN** the user sends an iMessage from the box and declines the Automation prompt
- **THEN** the attempt says Messages access was denied and how to allow it, the draft is kept, and nothing is retried automatically

#### Scenario: Uncertain Slack delivery
- **WHEN** a Slack send's outcome is unknown after a network failure
- **THEN** the box shows Delivery uncertain with Check, and Send again appears only after the user confirms the duplicate risk

#### Scenario: Switching channels keeps drafts
- **WHEN** the user types on Slack DM, switches to Gmail, types there, and switches back
- **THEN** the Slack draft is unchanged, and the Gmail draft is kept for that account

#### Scenario: Relaunch
- **WHEN** the user quits Brief with an unsent draft in the box and reopens Jonas's page
- **THEN** the box opens on the same channel; a chat draft shows its text, and a mail draft offers Continue your draft, which reopens it without the page view having opened it

### Requirement: The reply box writes through the channel's existing composer and its controls
The reply box SHALL write through the chosen channel's existing composer:

- **Slack, WhatsApp, iMessage and SMS:** the box SHALL edit the same private draft as that conversation's composer in Chat, so text typed in one SHALL appear in the other, under the existing revision and save-conflict rules.
- **Mail:** the box SHALL start a new message to the Contact's address from the chosen account, under email-compose, with Subject, Cc and formatting. A reply in an existing mail thread stays the record's own Reply.

Send SHALL use the source's existing explicit writer, with its own rules:
- grants and permissions;
- immutable attempts;
- immediate mail preparation without Undo Send;
- checking an uncertain delivery, with no automatic resend;
- recovery after quit or crash.

The attach control SHALL be offered only on channels whose writer accepts files (WhatsApp, iMessage, SMS and mail), not Slack.

The box SHALL show the chosen channel's composer controls under composer-controls: the formatting row for Slack, WhatsApp and mail, and the footer actions (attach, mention, Slack preview) the channel allows. This reverses align-contact-page-with-mocks D6, which hid the Slack toolbar. The box SHALL NOT show Chat's WhatsApp or Messages send preview: the message field shows the formatted draft for supported sources and literal text for plain-text sources, and that conversation's composer in Chat keeps the full send preview. Formatting typed as text or inserted by a control SHALL be kept in the shared draft and sent as Chat sends it. Send SHALL still wait for the same checks those previews report (a WhatsApp draft's verified file presentation, text length and group creation), and the box SHALL say so in one line while one is outstanding. The message field SHALL grow with its text up to a bounded height and SHALL NOT show a resize handle.

The box SHALL show the draft's saved state, with the time alone for a save made today ("Saved locally · 2:14 PM") and the date and time otherwise. It SHALL show the line "Local draft · Send only when ready" and SHALL have exactly one primary control, Send.

Switching channels SHALL carry the text in the box to the chosen channel. When the box holds text (not only whitespace) and the user chooses another channel:
- the chosen channel's draft SHALL take that text, replacing what it held;
- the channel left SHALL take the text the chosen channel's draft held, or be emptied when it held none, so no text is lost and one message is not left in two drafts;
- choosing a mail channel SHALL open a new message to the Contact with the text as its body. A mail channel's earlier kept draft SHALL NOT be replaced: it stays in Inbox › Drafts;
- leaving a mail channel SHALL carry its body text, and its Subject, Cc and recipients SHALL stay with that draft;
- choosing a WhatsApp number or Messages address with no chat SHALL start its draft, as a first action there does;
- files, quotes and mentions SHALL stay with the draft they were added to; carried text arrives as plain text.

If either draft cannot be saved, the box SHALL stay on its channel and say why, as a failed switch does. An empty box SHALL switch as before: the chosen channel shows its own draft.

#### Scenario: Send a Slack DM
- **WHEN** the user types "Can you post the numbers in the PR?" with Slack DM chosen and activates Send
- **THEN** Brief sends through Slack text sending to the held DM, the attempt shows its progress, and once Slack confirms, the message appears at the bottom of the conversation as the user's

#### Scenario: Draft shared with Chat
- **WHEN** the user types a line in the box on WhatsApp, then opens the same WhatsApp chat in Chat
- **THEN** the Chat composer shows the same draft text, and editing either keeps one draft

#### Scenario: New mail to the Contact
- **WHEN** the user chooses Gmail, types a subject and a body and activates Send
- **THEN** the message starts sending immediately from that Gmail account to jonas@northwind.example under email-compose

#### Scenario: iMessage to a number with no chat
- **WHEN** the user chooses "iMessage +1 555 0123", which has no held chat, and sends
- **THEN** Brief sends to that approved direct recipient over iMessage, and the attempt locks the recipient as in imessage-sending

#### Scenario: Files on Slack
- **WHEN** Slack DM is chosen
- **THEN** the attach control is not offered

#### Scenario: Slack formatting in the box
- **WHEN** Slack DM is chosen, the user selects "ship it" in the box and activates the bold icon
- **THEN** the box shows ship it in bold without visible markers, the same formatted text appears in that DM's composer in Chat, and Send sends it as Chat would

#### Scenario: iMessage has no formatting row
- **WHEN** iMessage is chosen
- **THEN** the box shows no formatting row, and the footer offers the attach icon

#### Scenario: No send preview in the box
- **WHEN** WhatsApp or iMessage is chosen and the user types a line and attaches a file
- **THEN** the box shows no send preview, and the same chat's composer in Chat still shows its send preview

#### Scenario: Typed text follows the channel
- **WHEN** the user types "Thanks, see you Friday" with Slack DM chosen and then chooses WhatsApp, whose draft is empty
- **THEN** the box shows "Thanks, see you Friday" on WhatsApp, saved as that chat's draft, and the Slack DM draft is empty in the box and in Chat

#### Scenario: Two drafts change places
- **WHEN** the box holds "See you Friday" on Slack DM and the WhatsApp chat's draft holds "Running late"
- **THEN** choosing WhatsApp shows "See you Friday" there, and the Slack DM draft now holds "Running late"

#### Scenario: Into mail and out of it
- **WHEN** the user types a line on Slack DM and chooses Gmail
- **THEN** a new message to the Contact opens with that line as its body, the Slack DM draft is empty, and an earlier Gmail draft for the Contact stays in Inbox › Drafts

#### Scenario: A failed save keeps the channel
- **WHEN** the box holds text and the chosen channel's draft cannot be saved
- **THEN** the box stays on its channel with the text, and says the draft is not saved

#### Scenario: Saved time
- **WHEN** the draft was saved today at 2:14 PM, and another draft was saved yesterday
- **THEN** the first box reads "Saved locally · 2:14 PM", and the other names the date with the time
