## MODIFIED Requirements

### Requirement: Assistant and messaging are simultaneously reachable

Priorities, Inbox, Knowledge and People SHALL appear in that order at desktop and compact widths, in the wide navigation and in the collapsed rail. Assistant SHALL open from the window’s top bar beside Search and remain reachable at both widths. The messaging rail SHALL show Favorites and Recent in the People list of the wide navigation and in the People menu of the collapsed rail, as left-navigation-layout specifies. Manage sources SHALL stay beside Favorites when it has no entries. The Settings footer SHALL remain reachable. The sidebar SHALL omit the mode switch and saved Ask rows.

#### Scenario: Navigate during an answer
- **WHEN** the user opens a message conversation while Ask is answering
- **THEN** the answer continues and no additional question is submitted

#### Scenario: Retired Chat address
- **WHEN** the user opens a retired Chat view address
- **THEN** the corresponding Inbox view opens with its existing scope

#### Scenario: Conversation while People is closed
- **WHEN** the user closes the People list while a message conversation from Recent is open
- **THEN** the conversation stays open and its reads continue
- **AND** opening the People list again shows Favorites and Recent without a second New message or Manage sources control
