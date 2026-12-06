## MODIFIED Requirements

### Requirement: The left navigation collapses to an icon rail

At desktop width the sidebar header SHALL show a collapse button with the accessible name "Collapse navigation". Selecting it SHALL replace the sidebar with a rail 60 CSS pixels wide. The rail SHALL show, from the top: the Brief mark, an "Expand navigation" button, New message, Priorities, Inbox, Knowledge and People. The accounts mode menu and Settings SHALL be at the bottom. Each rail control SHALL be a 40 CSS pixel square with an icon and no visible label. Each control SHALL have the accessible name of its wide entry and SHALL show that name as a tooltip on pointer hover and on keyboard focus.

The rail SHALL mark the current destination. Inbox SHALL show its unread count as a badge on the icon. The People icon SHALL show no count; the People menu SHALL show the waiting count on All people. A count of 0, a pending count and an unavailable count SHALL show no badge. The badge SHALL show a count above 999 as its whole thousands followed by K, without rounding up, and the Inbox control's accessible name SHALL keep the full number. The wide navigation and the People menu SHALL show the full number. Every rail destination SHALL open the same address as its wide entry. The accounts mode menu SHALL offer the same modes as its wide form.

Selecting "Expand navigation" SHALL restore the wide sidebar. The page content SHALL use the width that the rail frees. Collapse and expand SHALL NOT change the open page, the selected record, a draft or the navigation history. After a collapse, keyboard focus SHALL be on "Expand navigation". After an expand, keyboard focus SHALL be on "Collapse navigation". The compact navigation sheet SHALL show no collapse button, and a collapsed desktop state SHALL NOT change the sheet.

#### Scenario: Collapse from the Inbox
- **WHEN** the user selects "Collapse navigation" with a message open in the Inbox reader and 8 unread conversations
- **THEN** the rail shows the Inbox icon as the current destination with a badge of 8
- **AND** the same message stays open in a wider reader
- **AND** keyboard focus is on "Expand navigation"

#### Scenario: Destination from the rail
- **WHEN** the user selects the Knowledge icon in the rail
- **THEN** Knowledge opens and the rail stays collapsed

#### Scenario: Names without labels
- **WHEN** the user moves keyboard focus to the Priorities icon in the rail
- **THEN** a tooltip reads "Priorities" and the control's accessible name is "Priorities"

#### Scenario: Count above 999
- **WHEN** the left navigation is collapsed with 1,999 unread conversations
- **THEN** the Inbox badge shows 1K
- **AND** the accessible name of the Inbox control states the full number

#### Scenario: No People count in the rail
- **WHEN** the left navigation is collapsed with 12,500 People decisions that wait
- **THEN** the People icon shows no badge
- **AND** the All people row of the People menu shows 12,500

#### Scenario: Count unavailable
- **WHEN** the Inbox unread count read fails
- **THEN** the Inbox icon shows no badge and no 0

#### Scenario: Compact width while collapsed
- **WHEN** the window narrows to compact width while the navigation is collapsed
- **THEN** the top bar shows "Open navigation" and no rail shows
- **AND** the sheet opens with the wide navigation and no collapse button

#### Scenario: Return to desktop width
- **WHEN** the window returns to desktop width after it was collapsed and then compact
- **THEN** the rail shows again

### Requirement: Brief remembers the navigation layout on this device

Every desktop launch SHALL start with the 60 CSS pixel icon rail. An explicit expand or collapse SHALL hold for the current window across navigation and compact-width transitions. Brief SHALL continue to remember the People list preference on this device.

#### Scenario: Restart after expansion
- **WHEN** the user expands navigation, quits Brief and starts it again
- **THEN** the rail shows even if an earlier version stored a wide layout

#### Scenario: Pointer on the rail
- **WHEN** the pointer rests on a rail control or moves over the rail
- **THEN** the rail keeps its width and the control can show its own tooltip

#### Scenario: Relaunch collapsed
- **WHEN** the user quits with the rail collapsed and starts Brief again
- **THEN** the rail shows at launch

#### Scenario: Relaunch with People closed
- **WHEN** the user closes the People list and relaunches Brief
- **THEN** the list remains closed when the user expands navigation

#### Scenario: State cannot be stored
- **WHEN** device storage is unavailable
- **THEN** Brief starts collapsed, and manual width changes work until the window closes

## REMOVED Requirements

### Requirement: The rail expands while the pointer is on it

**Reason**: The user requested explicit expansion only.
**Migration**: Use the Expand navigation button to open the wide sidebar.
