## Why

An Inbox reply and a question for Assistant can be in progress at the same time. The right-of-Search design gives each its own composer, keeps the selected message in view and makes saved Assistant chats available where the user asks questions. The six pinned Subframe states define the desktop implementation target.

## What Changes

- Move the global Assistant entry out of the left navigation. Place a compact filled button immediately after Search. On open, replace it with the dock-width Assistant header and show a right-hand pane. Preserve the established Ask routes, saved conversations, citations and Search handoff.
- Let users resume a chat, start a new one, search History, prepare a question from screen-specific suggestions, and add or remove explicit record context using the composer’s anchored + menu.
- Place email reply actions directly after the message. Put Open in Gmail and Open in Apple Mail in the reader heading. Grow an inline draft editor to the available reader height. Give channel and thread replies distinct, source-owned composers in the Inbox reader. Omit the mock’s “Also send to channel” checkbox as requested. A Slack thread reply continues to go only to its canonical thread.
- Require at least 95% pixel agreement on every pinned desktop frame and every named feature region. Require separate interaction, accessibility and source-ownership checks. Store the comparison method and inputs with this change.

## Capabilities

### New Capabilities

- `assistant-dock`: Shell entry, hosted chat states, explicit context selection, source-aware suggestions and visual acceptance for the right-of-Search design.

### Modified Capabilities

- `ask-chats`: Reuse the active Ask session and expose saved sessions from inline History.
- `app-navigation-history`: Open, dismiss and browse the dock without replacing the host visit. Preserve routed Ask visits.
- `chat-navigation`, `left-navigation-layout`: Remove Assistant from the sidebar, compact sheet and icon rail while retaining messaging access.
- `manuscript-design-system`: Specify the open and closed shell geometry and scoped Inbox composer styles.
- `composer-controls`: Group supported chat actions in the inline footer and connect the email editor’s Write for me action to an editable Assistant draft.
- `inbox-conversations`: Separate inline email actions, the channel composer and the in-place thread view.

## Impact

App shell and navigation, shared Ask controls, local context retrieval and turn input, Inbox reader and source composers, isolated Electron fixtures, design and behavior documentation. The bottom-right design is outside this change. Existing Ask link destinations and source-specific send owners remain compatibility entry points. Repository changes in this proposal are design references and planning artifacts only.

Desktop navigation starts collapsed on each launch and expands with its button. Inbox opens the attention card from the visible sender name.
