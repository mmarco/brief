## MODIFIED Requirements

### Requirement: The user can change the sender's attention in the sender card
On an Inbox row, only the visible sender name SHALL trigger the sender card. The surrounding header, source mark, recipient prefix and extra-recipient count SHALL remain part of the record control. On a row that leads with a person, the trigger SHALL be the leading name. On a channel or group row, the trigger SHALL be the writer's name after the separator. A row that names no sender SHALL have no trigger. The row SHALL show no Why control, no deciding reason and no "wrote last" text.

Opening and closing:
- The card SHALL open when the pointer rests on the trigger, and SHALL stay open while the pointer is on the trigger or on the card and while the user uses its controls.
- Enter, Space and a touch on the trigger SHALL open the card.
- Escape and a press outside the card SHALL close it and return focus to the trigger.
- A change of view, scope or page, and the removal of the trigger, SHALL close the card. A late Contact response SHALL NOT open or fill a card for another row.
- The trigger SHALL be a separate control beside the row's record control, not inside it. Opening the card SHALL NOT select the row, load a message body or mark a record read.
- At most 1 card SHALL be open. The card SHALL stay inside the window, and its content SHALL scroll when the window is too small.

Content:
- The header SHALL show the source mark, the source name and the account, channel or conversation that the row does not already name. On Drafts & Sent it SHALL also name the place of the item. On Starred it SHALL also name where the star is set.
- For a sender that is exactly 1 resolved Contact with an editable setting, the card SHALL show "Show messages from <Contact name>…", then the attention setting (Always, Based on priorities, Never), then a control named What do these do?. The setting is the same committed personal choice as in Contact details and in Attention rules. A choice here SHALL create an explicit personal override for that Contact on every source. Where the existing setting control offers Reset for an override, Reset SHALL remove the override.
- What do these do? SHALL be closed by default. It SHALL open, inside the card and below the setting, one entry for each of the three choices with its level mark, its name and what that choice does to this sender's messages, and it SHALL close it again.
- The card SHALL NOT show a reason sentence, a provenance line or a group label for the setting.

The card SHALL apply to the Contact whose name the trigger shows. If the trigger's name is not the sender that decides the row's section, if several Contacts hold the sender's identity, or if no Contact is resolved, the card SHALL show the header only and SHALL offer no setting. A choice for an unknown Contact SHALL set that Contact's own rule and SHALL NOT approve a suggested name. Brief SHALL NOT infer a Contact or make a provider read for the card.

After a save, the lists and the counts SHALL refresh. If the row stays in its section, the card SHALL stay open with the committed value. If the row moves to another section, the card SHALL close, list focus SHALL return to a usable target, and Brief SHALL show a notice that names the change and offers Undo. While a save is pending the setting SHALL refuse a second choice. A failed save SHALL leave the previous committed value and show an error in the card. Outside Prioritized the same save SHALL apply and no row moves.

#### Scenario: Hover a mail sender
- **WHEN** the pointer rests on "Anna Lindqvist" on a Gmail row from the Work account, and Anna is 1 resolved Contact on Always
- **THEN** the name is underlined, a card opens under the row with the header "Gmail · Work", then "Show messages from Anna Lindqvist…" and the setting with Always selected, the help is closed, the row is not selected, and no message is marked read

#### Scenario: Keyboard and Escape
- **WHEN** the user moves focus to the sender trigger, presses Enter, moves to Never with the keyboard and presses Escape before choosing
- **THEN** the card opens on Enter, each control is reachable in order, Escape closes the card, focus returns to the trigger and no setting changes

#### Scenario: Writer on a channel row
- **WHEN** a Slack row reads "#tds-traveling-band | Patrick Scully" and the user opens the card from "Patrick Scully"
- **THEN** the card header names Slack, the workspace and the channel, the setting applies to Patrick Scully's Contact, and the channel name itself opens no card

#### Scenario: Never from the card
- **WHEN** the user selects Never for the sender in the card of a waiting row
- **THEN** the Contact has a personal Never override, the sender's messages move to Muted by rule on every source, the card closes, a notice names the change with Undo, and the Contact page shows the same choice

#### Scenario: A choice that keeps the row
- **WHEN** a Favorite on Always wrote to the user directly, Direct messages is Always, and the user selects Based on priorities in the card
- **THEN** the Contact has a personal override, the row stays in Needs your attention, and the card stays open with Based on priorities selected

#### Scenario: What do these do?
- **WHEN** the user selects What do these do? in the card
- **THEN** the card shows one entry each for Always, Based on priorities and Never, with the level mark of each, below the setting, and selecting it again hides them

#### Scenario: Shown name differs from the deciding sender
- **WHEN** a row previews a message from Bea while the message that decides its section is from Carl
- **THEN** the card opened from "Bea" shows the source header only and offers no setting

#### Scenario: A shared sender
- **WHEN** two Contacts hold the sender's address
- **THEN** the card shows the source header only and offers no setting

#### Scenario: An unknown sender
- **WHEN** the user selects Always for an unknown Contact in the card
- **THEN** that Contact's rule is Always, its name stays unapproved, and the name suggestion is unchanged

#### Scenario: Failed save
- **WHEN** the save of a new choice fails
- **THEN** the setting shows the previous committed value, the card shows an error, and the row does not move

#### Scenario: Late response after a move
- **WHEN** the user opens a card, moves to another view before its Contact read returns, and the read then returns
- **THEN** no card opens in the new view

#### Scenario: Card from Drafts & Sent
- **WHEN** the user opens the card on a draft row "To Celtics Game" that is saved in Brief for WhatsApp
- **THEN** the header names WhatsApp, the WhatsApp account and "Saved in Brief"

#### Scenario: Reset from the card
- **WHEN** the sender has a personal override and the user selects Reset in the card's setting
- **THEN** the sender inherits its current default again, and the row is in the section that the inherited setting gives

#### Scenario: Hover beside the sender
- **WHEN** the pointer rests over the source mark, subject or unused heading space
- **THEN** the card stays closed
- **WHEN** the pointer rests on the displayed sender name
- **THEN** the card opens for that sender
