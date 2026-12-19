# composer-controls Specification

## Purpose
Gives every outbound composer in Brief (email, Slack, WhatsApp, iMessage and SMS, in every host) one icon-based layout for formatting and actions, limited to what each source can send.

## Requirements

### Requirement: Composers share one icon control layout

Every outbound composer SHALL use one layout:

- a formatting row above the message field, holding formatting icons only;
- the message field;
- a footer holding, from left to right, the action icons (attach, emoji, mention, preview), the save status, any Discard or Close control, and Send.

This applies to the mail composer (inline, Inbox compose pane, reader reply box, Contact reply box) and the chat composer for Slack, WhatsApp and iMessage (Chat pages, Inbox drafts, reader reply box, Contact reply box). It does not apply to Ask, which sends nothing outbound.

Formatting, attach, emoji, mention, preview, quote removal and per-file Remove and Show in Finder controls SHALL be icon buttons, not text buttons. Each icon button SHALL have an accessible name and a tooltip naming its action, a visible focus ring, a pressed state for toggles, and a disabled state with its reason when it cannot act. The icons SHALL come from the app's bundled icon set and render offline. Save, Discard, Close, Send and the explicit recovery and conflict choices of each source (Retry save, Check saved version, Use saved version and the like) SHALL stay text buttons.

#### Scenario: No text formatting buttons

- **WHEN** the user opens a Slack, WhatsApp, iMessage and Gmail composer in turn
- **THEN** none shows a text button for bold, italic, strikethrough, code, quote, link, attach, mention or preview, and each icon names its action on hover and to assistive technology

#### Scenario: Keyboard use

- **WHEN** the user moves through a composer with Tab
- **THEN** each formatting and action icon receives visible focus and works with Return or Space

### Requirement: Each source shows only the controls it can send

Every host SHALL show the same supported formatting set for a given destination and operation before focus, during editing and after blur. Focus, selection and draft content SHALL NOT add commands or change their order. At narrow widths any overflow SHALL depend only on space. Where formatting is supported, Brief SHALL render it in the editable text by default. The existing optional email source view SHALL remain available. Plain-text writers, including current Teams text operations, SHALL offer no unsupported formatting. Future sources SHALL follow their declared capabilities.

The formatting row and footer SHALL offer these source controls where applicable:

| Source | Formatting row | Footer actions |
|---|---|---|
| Email (Gmail, Outlook, Apple Mail when eligible) | the existing email formatting set under email-compose | attach |
| Slack | bold, italic, strikethrough, inline code, code block, quote, link | emoji, mention, preview |
| WhatsApp | bold, italic, strikethrough, monospace | attach, emoji; mention in group chats only |
| iMessage and SMS | none (no row is drawn) | attach, emoji |

Slack composers SHALL offer no attach control, because Slack sending refuses files. A Slack draft that already holds staged files SHALL still list them with Remove, and SHALL keep the existing refusal to send them.

A formatting control SHALL style the selection or subsequent typing at the caret. Brief SHALL serialize the source formatting for storage and delivery. Literal punctuation and pasted control tokens SHALL retain their literal meaning. Existing Slack mention metadata and WhatsApp mention spans SHALL move with the edit as they do for typing. Formatting SHALL load no remote resource and make no provider request. The emoji control SHALL open the picker defined by emoji-picker and SHALL insert the chosen emoji as ordinary draft text at the cursor, or in place of the selection, with the same mention-span and saving rules as typing. Email composers SHALL offer no emoji control. The Slack preview SHALL keep its existing local rendering under slack-text-sending.

#### Scenario: WhatsApp bold

- **WHEN** the user selects "tonight" in a WhatsApp draft and activates the bold icon
- **THEN** the editor shows tonight in bold and the stored draft retains the native markers, the selection's mention spans stay on the same names, and the change saves under the usual draft rules

#### Scenario: Slack has no attach

- **WHEN** the user opens any Slack composer
- **THEN** no attach icon is offered, and a draft that already holds a staged file lists it with Remove and keeps Send refused with its explanation

#### Scenario: iMessage has no formatting row

- **WHEN** the user opens an iMessage or SMS composer
- **THEN** no formatting row is drawn, and the footer offers the attach and emoji icons

#### Scenario: Mention in WhatsApp groups only

- **WHEN** the user opens a WhatsApp group draft and a WhatsApp direct-chat draft
- **THEN** only the group draft shows the mention icon

#### Scenario: Emoji control per source

- **WHEN** the user opens a Slack, WhatsApp, iMessage and Gmail composer in turn
- **THEN** the three chat composers show the emoji icon in the footer and the Gmail composer does not

#### Scenario: Emoji inserted at the cursor

- **WHEN** the user puts the cursor after "See you" in a WhatsApp group draft that has a mention and chooses 👋 in the picker
- **THEN** the draft holds "See you👋", the mention span stays on the same name, the cursor is after the emoji, and the change saves under the usual draft rules

#### Scenario: Format without visible delimiters
- **WHEN** the user applies a supported style and resumes the draft in another host
- **THEN** the draft displays that style without exposing generated syntax
- **AND** the saved representation and explicit mentions survive the round trip

#### Scenario: Unsupported or ambiguous conversion
- **WHEN** an edit cannot preserve the source representation
- **THEN** Brief preserves the draft and explains the problem before any lossy save or send

### Requirement: Composer icons show the app tooltip

Each icon button of an outbound composer SHALL show its name in the app's own tooltip after about 400 milliseconds of pointer hover and at once on keyboard focus. This applies to the formatting icons, attach, emoji, mention, preview, quote removal and the per-file Remove and Show in Finder controls, in the chat composers and in the mail composer. The tooltip SHALL close on pointer leave, on blur and on Escape.

The icons of the mail formatting toolbar SHALL show their names in a tooltip with the same look. That tooltip SHALL show after a delay of at most 400 milliseconds.

A control that cannot act SHALL show its reason in the tooltip in place of its name. A pressed toggle SHALL keep its name. A composer icon SHALL NOT also show the system tooltip. The tooltip SHALL NOT take keyboard focus, change the selection in the message field or change the draft.

#### Scenario: Hover on Attach
- **WHEN** the pointer rests on the Attach icon of a WhatsApp composer for 400 milliseconds
- **THEN** a tooltip reads "Attach files" and no second system tooltip shows

#### Scenario: Keyboard focus on a mail formatting icon
- **WHEN** the user moves keyboard focus to Bold in the mail formatting toolbar
- **THEN** a tooltip reads "Bold"

#### Scenario: Control that cannot act
- **WHEN** the composer is locked and the pointer rests on Emoji
- **THEN** the tooltip gives the reason the control cannot act

#### Scenario: Selection survives
- **WHEN** the user selects text, rests the pointer on Italic until its tooltip shows, and then selects Italic
- **THEN** the selected text becomes italic

#### Scenario: Emoji picker still opens
- **WHEN** the user selects the Emoji icon after its tooltip shows
- **THEN** the emoji picker opens and the tooltip closes

### Requirement: Stable visual chat input

Slack and WhatsApp SHALL share one visual editing pattern with source-specific commands. Normal WhatsApp typing SHALL NOT add a generic readiness message or displace the input during autosave.

#### Scenario: Format before typing

- **WHEN** the user chooses Bold and types in either composer
- **THEN** the field displays bold text without exposing empty or surrounding delimiters
- **AND** Brief keeps the source syntax in the draft

#### Scenario: Save WhatsApp text

- **WHEN** a WhatsApp draft saves during normal typing
- **THEN** the field stays in place and send eligibility checks remain active

### Requirement: Author a chat link

Chat composers with Link SHALL collect a display label and a valid address. The visual field SHALL render the label as a link and preserve the address through draft restoration.

#### Scenario: Link selected text

- **WHEN** the user selects text and activates Link
- **THEN** Add link prefills Text and focuses Link
- **AND** Save applies the address while Cancel preserves the draft

#### Scenario: Enter a chat draft

- **WHEN** the user starts typing
- **THEN** the generic send-when-ready hint disappears and the save status remains available

### Requirement: Use one link dialog in all eligible composers

Every composer that supports labeled links SHALL use the same Text and Link fields, validation, Cancel and Save actions. This includes Inbox and Contact replies, messages, threads and eligible mail.

#### Scenario: Link a phrase in a reply

- **WHEN** the user selects a phrase and chooses Link
- **THEN** the dialog shows the phrase in Text and focuses Link
- **AND** Save links only that phrase and restores editor focus without sending

#### Scenario: Cancel the link

- **WHEN** the user cancels or presses Escape
- **THEN** the draft and selected text remain unchanged

### Requirement: Show send progress inline

Chat and mail composers SHALL show routine progress in the existing action row in all hosts. Mail SHALL show progress immediately without a countdown or Undo Send. After a chat part is dispatched, its delivery state and its recovery controls SHALL show under the sent message in the conversation, not in the composer. A chat composer SHALL keep only a failure before dispatch with Retry, and, in New message, Sending while Brief waits for the conversation identity.

#### Scenario: Send a reply

- **WHEN** a reply starts sending
- **THEN** the status replaces the saved label without adding a row
- **AND** the composer keeps cancellation and recovery actions available until the first part is dispatched

#### Scenario: Start a draft after a successful send

- **WHEN** the provider accepts a message
- **THEN** the composer SHALL show routine confirmation in the existing status area without adding a panel
- **AND** the next draft SHALL replace the confirmation with its own save status
- **AND** controls for unresolved delivery and partial failures SHALL show under the sent message in the conversation

### Requirement: New message chat composer shows only the message
The New message composer for WhatsApp, iMessage, Slack and Teams SHALL show only Send via, To, the message, attachment chips, the composer actions, the save state, Discard and Send. Each attachment chip SHALL show its name, a short size and Remove. When a WhatsApp file will be sent as a document instead of native media, its chip SHALL say so before Send. The composer SHALL NOT show a local-draft heading, a source coverage or import notice, a send preview, a send-status panel or byte counts. When the source distinguishes services, the service in use SHALL stay visible beside Send. When Send is blocked, one line beside Send SHALL say why. Conversation composers for these sources SHALL likewise show no send preview, send-status panel or byte counts. Send-status and delivery state SHALL appear in the conversation (see chat-conversations "Sent messages show their delivery state").

#### Scenario: WhatsApp message with a file
- **WHEN** the user writes a WhatsApp message to a Contact and attaches a PDF
- **THEN** the composer shows Send via, To, the text, one chip with the file name and size, the actions, the save state, Discard and Send
- **AND** no preview of the send parts appears

#### Scenario: iMessage service stays visible
- **WHEN** the user writes to a phone number and chooses SMS
- **THEN** SMS shows beside Send before sending

#### Scenario: Blocked send
- **WHEN** Messages reports the service of the conversation as unknown
- **THEN** Send is disabled and one line beside it says to refresh the conversation before sending

#### Scenario: Partial history
- **WHEN** the selected WhatsApp account has missing older messages
- **THEN** the composer shows no coverage notice; the conversation and Settings keep showing it
