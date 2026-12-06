# emoji-picker Specification

## Purpose
Give the user one offline picker for standard emoji, recent emoji and a Slack workspace's custom emoji, used to write emoji into a message and to choose a reaction.

## Requirements

### Requirement: The picker lists standard emoji offline

The picker SHALL list the standard emoji in their usual categories and order. It SHALL render each emoji as a character with the system emoji font. The picker SHALL load no remote resource and SHALL make no provider request, at open time or at search time. Each emoji SHALL be a button with an accessible name. The picker SHALL close on Escape and SHALL return focus to the control that opened it.

Emoji are message content inside the picker. The control that opens the picker SHALL be an icon from the app's bundled icon set.

#### Scenario: Open without a network
- **WHEN** the user opens the picker while the machine is offline
- **THEN** all categories and emoji show, and no network request is made

#### Scenario: Keyboard choice
- **WHEN** the user opens the picker, moves through the emoji with the arrow keys and presses Return
- **THEN** the focused emoji is chosen and the picker closes

### Requirement: The user finds an emoji by search

The picker SHALL have a search field that has focus when the picker opens. Search SHALL match emoji names and keywords, and custom emoji names, without regard to letter case. When nothing matches, the picker SHALL say so.

#### Scenario: Search by keyword
- **WHEN** the user types "party"
- **THEN** the picker shows 🎉 and the other emoji whose name or keywords contain "party"

#### Scenario: No match
- **WHEN** the user types text that matches no emoji
- **THEN** the picker shows that no emoji matches and offers no choice

### Requirement: The picker shows recently used emoji first

The picker SHALL show the emoji that the user chose most recently in Brief before the categories. The list SHALL be local to the profile, SHALL hold a bounded number of emoji and SHALL survive relaunch. A recent custom emoji SHALL show only in a picker of its own workspace.

#### Scenario: Recent emoji after relaunch
- **WHEN** the user chooses 🙏, quits Brief and opens the picker again
- **THEN** 🙏 is the first recent emoji

#### Scenario: Recent custom emoji in another workspace
- **WHEN** the user chose workspace A's `shipit` and opens the picker in a composer of workspace B
- **THEN** `shipit` is not in the recent list

### Requirement: Slack pickers list the workspace's custom emoji

In a Slack composer, and for a reaction on a Slack message, the picker SHALL also list the custom emoji that Brief holds for that message's workspace under slack-custom-emoji. It SHALL show each one as its saved image with its name. An alias SHALL show what it points to. A custom emoji whose image is not saved yet SHALL be listed by name with a placeholder, and SHALL stay usable. The picker SHALL NOT download an image. The picker of a WhatsApp or iMessage conversation, and of another Slack workspace, SHALL NOT list these emoji.

#### Scenario: Workspace custom emoji
- **WHEN** the user opens the picker in a composer of workspace A, which has 1,200 custom emoji
- **THEN** the picker has a section for workspace A that lists them, and search for "ship" finds `shipit`

#### Scenario: Image not saved yet
- **WHEN** a listed custom emoji has no saved image
- **THEN** the picker shows its name with a placeholder, makes no request for the image, and lets the user choose it

#### Scenario: WhatsApp picker
- **WHEN** the user opens the picker in a WhatsApp composer
- **THEN** no custom emoji section shows

### Requirement: A chosen emoji becomes ordinary draft text

In a composer, a chosen standard emoji SHALL be inserted as its character. In a Slack composer, a chosen custom emoji SHALL be inserted as `:name:`. The Slack preview SHALL show a custom emoji of the draft's workspace as its saved image, and SHALL show an unknown `:name:` as typed. Text that the user types as `:name:` SHALL be handled the same way as text that the picker inserted. Inserting an emoji SHALL NOT send anything.

#### Scenario: Custom emoji in a Slack draft
- **WHEN** the user chooses `shipit` in a Slack composer and opens the preview
- **THEN** the draft text holds `:shipit:` and the preview shows the saved image

#### Scenario: Sent Slack message
- **WHEN** the user sends a Slack draft that holds "Done :shipit: 🎉"
- **THEN** the outgoing text holds `:shipit:` and the 🎉 character unchanged, and the published message in Brief shows both as emoji

#### Scenario: iMessage draft
- **WHEN** the user chooses 😀 in an iMessage composer
- **THEN** the draft holds the 😀 character and nothing is sent until the user chooses Send
