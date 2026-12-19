# message-reactions Specification

## Purpose
Let the user add and remove their own emoji reaction on a Slack or WhatsApp message from Brief, so that the reaction reaches the source and other people in the conversation see it, with honest pending, failed and unconfirmed states.

## Requirements

### Requirement: Reactions are offered only where Brief can send them

Brief SHALL offer reaction controls on a live Slack message and on a live WhatsApp message in every view that shows the shared message action toolbar: conversation histories and discussion panes, Threads cards, the Inbox and Ask live reader, Inbox Sent, Contact histories and standalone Content details. Brief SHALL offer no reaction control on an iMessage or SMS message, on a mail message, or on a frozen Ask copy. The reaction chips of those messages SHALL stay readable as chat-conversations and content-inspection define.

A reaction control SHALL be unavailable, with its reason, when one of these conditions is true:

- the message is marked deleted or is removed;
- the account is disabled, is being disconnected or deleted, has lost its session or link, or is not idle enough to send under the rules of its source;
- the Slack conversation is archived, is unavailable, or the user is not a member;
- the installed helper build has no reaction operation.

In a Contact history, Brief SHALL offer the React control on a live Slack or WhatsApp row without an availability read at mount or reveal. Brief SHALL check the conditions above when the user chooses an emoji, and SHALL show the reason on that row when it refuses. A Contact history row SHALL show the same reaction chips, attribution and local reaction status as the same message in its source timeline. It SHALL keep the same capability checks and exact-message target.

Privacy contexts SHALL NOT route or gate reactions.

#### Scenario: Slack and WhatsApp messages
- **WHEN** the user opens a live Slack message and a live WhatsApp message in Chat
- **THEN** each message offers the React action, and each message that has chips offers the add-reaction control

#### Scenario: Content detail
- **WHEN** the user opens the standalone Content detail of a live Slack message
- **THEN** its toolbar offers React and its reaction row offers the same controls as in Chat

#### Scenario: iMessage message
- **WHEN** the user opens an iMessage message that has reactions
- **THEN** the chips show as before, and no React action or add-reaction control is drawn

#### Scenario: Deleted WhatsApp message
- **WHEN** the user opens a WhatsApp message that is marked deleted
- **THEN** the React action is unavailable

#### Scenario: Refusal in a Contact history
- **WHEN** the user chooses an emoji for a Slack row in a Contact history and the workspace's session is lost
- **THEN** nothing is sent, and the row shows that the account cannot send now

#### Scenario: Helper without the operation
- **WHEN** the installed Slack helper build has no reaction operations
- **THEN** the React action of a Slack message is unavailable and its reason says that this version of the helper cannot send reactions

#### Scenario: Contact history uses the source reaction row
- **WHEN** the same held Slack or WhatsApp message appears in Contact history and Chat
- **THEN** its available reaction controls, counts and attribution agree. Showing either row sends nothing.

### Requirement: The user adds a reaction from the message

The message actions SHALL include a React action. The reaction row SHALL end with an add-reaction control when the message has one or more chips. Each SHALL open the picker defined by emoji-picker, and choosing an emoji SHALL request that reaction on that message.

The details of a chip SHALL offer one action for the user's own reaction: add the same emoji when the user has not used it, or remove it when the user has. Activating a chip SHALL continue to open its details as chat-conversations defines.

A chip that holds the user's own reaction SHALL be visibly marked, and its accessible name SHALL say that the user reacted.

#### Scenario: First reaction on a message
- **WHEN** the user activates React on a Slack message that has no reactions and chooses 👍
- **THEN** a 👍 chip with a count of 1 appears on the message, marked as the user's own and as pending

#### Scenario: Join an existing reaction
- **WHEN** a message has a 🎉 chip with a count of 2 from other people, and the user opens that chip and chooses to add the same emoji
- **THEN** the chip shows a count of 3, marked as the user's own and as pending

#### Scenario: Keyboard use
- **WHEN** the user moves to the React action with Tab, opens the picker with Return and chooses an emoji with the keyboard
- **THEN** the reaction is requested, and focus returns to the React action

### Requirement: The user removes their own reaction

The user SHALL be able to remove only their own reaction. Brief SHALL offer no control that removes or changes the reaction of another person.

#### Scenario: Remove own reaction
- **WHEN** the user opens a chip that holds their own reaction and chooses to remove it
- **THEN** the chip count decreases by 1 and shows as pending, or the chip shows as pending removal when the count was 1

#### Scenario: Another person's reaction
- **WHEN** the user opens a chip that holds only reactions of other people
- **THEN** the details offer to add the same emoji and offer no remove action

### Requirement: A reaction needs an explicit action and a validated target

Brief SHALL send or remove a reaction only after the user explicitly chooses that emoji for that message. Navigation, hover, focus, opening the picker, opening chip details, draft restoration, startup, import and status checks SHALL NOT authorize a reaction. Ask, MCP tools, models, timers and scheduled work SHALL remain read-only and SHALL NOT request a reaction.

Before Brief accepts a request, and again before dispatch, the main process SHALL validate the account that owns the record, its current generation, pending retention, the conversation and the target message. Brief SHALL NOT fall back to another account, another conversation or another message. Brief SHALL NOT create, open or join a conversation to react.

Each accepted request SHALL be durable and SHALL bind the account, the target message, the emoji and the add or remove action. The request surface SHALL be available only through Brief's validated trusted-frame IPC. The emoji, the message text and credentials SHALL NOT appear in command arguments, logs or diagnostics.

#### Scenario: Forged or automated request
- **WHEN** a foreign frame, a malformed payload or a model-driven tool requests a reaction
- **THEN** Brief refuses the request with no provider effect

#### Scenario: Account changes before dispatch
- **WHEN** the user signs the workspace out, or the account generation changes, after a reaction is accepted and before it is dispatched
- **THEN** Brief does not dispatch the reaction and the request fails with a reason

#### Scenario: Repeated request
- **WHEN** the same request reaches the main process twice
- **THEN** Brief dispatches it one time

### Requirement: Pending, confirmed, failed and unconfirmed states are honest

An accepted reaction SHALL show at once as pending. While a request for a message and emoji is pending or not confirmed, Brief SHALL refuse another request for the same message and emoji. For WhatsApp, Brief SHALL refuse another request for the same message while one is pending or not confirmed. A failed request SHALL NOT block a new request: a new request for the same message and emoji SHALL replace it.

A reaction SHALL show as confirmed only when the source's own data holds it. After the source acknowledges a request, Brief SHALL read the current reactions of that message from the source and SHALL store them as it stores imported reactions. Brief SHALL keep no separate permanent copy of a reaction.

When the source definitely refuses a request, or Brief does not dispatch it, the pending state SHALL be removed and the message SHALL show the reason with a control to dismiss it.

When Brief cannot know whether the source received a request, the reaction SHALL show as not confirmed. Brief SHALL NOT send the request again automatically. Brief SHALL settle the state by a read of the source: confirmed when the source holds the result, failed when it does not. When that read cannot run, Brief SHALL try the read again with the account's next successful work for that source, and the user SHALL be able to dismiss the not-confirmed mark. Dismissal SHALL send nothing and SHALL leave the message showing what the source last reported.

Pending and unconfirmed states SHALL survive relaunch.

#### Scenario: Confirmed reaction
- **WHEN** Slack acknowledges an added 👍 and reports the message's reactions
- **THEN** the pending mark is removed and the chip shows the count and names that Slack reported

#### Scenario: Refused reaction
- **WHEN** the source refuses a reaction because the message no longer exists
- **THEN** the pending chip is removed, and the message shows that the reaction was not sent and why

#### Scenario: Lost response
- **WHEN** the helper exits after a WhatsApp reaction is dispatched and before a result arrives
- **THEN** the reaction shows as not confirmed, Brief does not send it again, and the next completed check of that chat settles it as confirmed or failed

#### Scenario: Offline after a lost response
- **WHEN** a Slack reaction is not confirmed and the machine is offline
- **THEN** the chip keeps the not-confirmed mark with a dismiss control, no write is sent, and the read runs again when Slack work next succeeds for that workspace

#### Scenario: New request after a failure
- **WHEN** a 👍 request failed on a message and the user chooses 👍 on that message again without dismissing the failure
- **THEN** the failure line is removed and the new request shows as pending

#### Scenario: Relaunch while pending
- **WHEN** Brief quits while a reaction is pending and is opened again
- **THEN** the reaction shows as pending or not confirmed and is settled by a read of the source, with no second dispatch

### Requirement: Slack reactions use the workspace's rules

A Slack reaction SHALL name its emoji by Slack name. The user SHALL be able to use a standard emoji and a saved custom emoji of that workspace, and SHALL be able to hold several different reactions on one message. When the user adds or removes the emoji of an existing chip, Brief SHALL send the exact name that Slack stored for that chip, including a skin-tone form or a custom name that Brief's list does not hold. A custom emoji of one workspace SHALL NOT be offered or sent for a message of another workspace.

When Slack reports that the user already has that reaction, an add request SHALL settle as confirmed. When Slack reports that the user has no such reaction, a remove request SHALL settle as confirmed. A refusal for a reaction limit, an unknown emoji name, an archived conversation, a missing message or a rate limit SHALL settle as failed with its own reason.

Reactions SHALL share the account's existing pace and order for Slack work, and SHALL NOT change which conversations are selected for import.

#### Scenario: Custom emoji reaction
- **WHEN** the user reacts to a message of workspace A with A's custom emoji `shipit`
- **THEN** Brief requests the reaction by the name `shipit`, and the confirmed chip shows the saved image

#### Scenario: Join a skin-toned chip
- **WHEN** a message has a chip that Slack stored as `+1::skin-tone-3` and the user chooses to add the same emoji from its details
- **THEN** Brief requests the reaction by that exact stored name

#### Scenario: Two reactions on one message
- **WHEN** the user holds a 👍 on a message and adds 🎉
- **THEN** the message shows both chips as the user's own

#### Scenario: Already reacted
- **WHEN** the user added 👍 in the Slack app and then adds 👍 in Brief before Brief imported the first one
- **THEN** the request settles as confirmed and the chip shows the count that Slack reports

#### Scenario: Reaction limit
- **WHEN** Slack refuses a reaction because the message has too many reactions
- **THEN** the request fails and the message says that the message cannot take more reactions

### Requirement: WhatsApp reactions use the chat's rules

A WhatsApp reaction SHALL be one standard emoji. The user SHALL hold at most one reaction on a message: a new reaction SHALL replace the user's earlier one, and removal SHALL clear it. The picker for a WhatsApp reaction SHALL offer no custom emoji.

A WhatsApp reaction SHALL target a held live message by its chat, its message identity and, in a group chat, its sender. Brief SHALL refuse a reaction on a message it does not hold. Every dispatch SHALL obey the authorization, account-ownership and store-ownership rules of whatsapp-linked-device and whatsapp-sending, and SHALL announce no available or typing presence.

#### Scenario: Replace own reaction
- **WHEN** the user holds a ❤️ on a WhatsApp message and chooses 😂
- **THEN** the ❤️ chip loses the user's reaction and the 😂 chip gains it, pending until WhatsApp confirms

#### Scenario: Group message
- **WHEN** the user reacts to another person's message in a WhatsApp group
- **THEN** the request names the chat, the message and that sender, and the reaction appears on that message only

#### Scenario: Waiting for a running check
- **WHEN** the user reacts while a WhatsApp check holds the account's store
- **THEN** the reaction stays pending and is dispatched after the check releases the store

### Requirement: Blue reaction outlines

Emoji reaction borders in every source and host, including read-only reactions, SHALL use the theme blue accent in both themes. Ownership and availability SHALL remain distinguishable.

#### Scenario: Compare reactions
- **WHEN** the user views their own reaction beside another reaction
- **THEN** the outlines are blue and the selected fill stays distinct
- **AND** read-only reactions retain their restrictions

### Requirement: Exact WhatsApp reaction confirmation

Brief SHALL use WA-JS exclusively in the existing leased WhatsApp session. Brief SHALL add, replace or remove a reaction only on the authorized exact message and verify the signed-in user’s resulting reaction. No other browser or alternate writer is permitted.

#### Scenario: Confirmation is missing
- **WHEN** a dispatched operation loses its response
- **THEN** Brief reports uncertainty and checks provider state without issuing a second write

#### Scenario: Target mismatch
- **WHEN** the page identity or recipient differs from the authorized request
- **THEN** Brief refuses before sending anything
