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

The formatting row and footer SHALL offer exactly these controls:

| Source | Formatting row | Footer actions |
|---|---|---|
| Email (Gmail, Outlook, Apple Mail when eligible) | the existing email formatting set under email-compose | attach |
| Slack | bold, italic, strikethrough, inline code, code block, quote, link | emoji, mention, preview |
| WhatsApp | bold, italic, strikethrough, monospace | attach, emoji; mention in group chats only |
| iMessage and SMS | none (no row is drawn) | attach, emoji |

Slack composers SHALL offer no attach control, because Slack sending refuses files. A Slack draft that already holds staged files SHALL still list them with Remove, and SHALL keep the existing refusal to send them.

A formatting control SHALL insert the source's own markers as ordinary draft text around the selection, or at the cursor with the cursor placed between them: Slack `*bold*`, `_italic_`, `~strike~`, `` `code` ``, fenced code blocks, `> ` quotes and links as today; WhatsApp `*bold*`, `_italic_`, `~strike~` and ` ``` ` monospace. Existing Slack mention metadata and WhatsApp mention spans SHALL move with the edit as they do for typing. Formatting SHALL load no remote resource and make no provider request. The emoji control SHALL open the picker defined by emoji-picker and SHALL insert the chosen emoji as ordinary draft text at the cursor, or in place of the selection, with the same mention-span and saving rules as typing. Email composers SHALL offer no emoji control. The Slack preview SHALL keep its existing local rendering under slack-text-sending.

#### Scenario: WhatsApp bold

- **WHEN** the user selects "tonight" in a WhatsApp draft and activates the bold icon
- **THEN** the draft holds "*tonight*", the selection's mention spans stay on the same names, and the change saves under the usual draft rules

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
