# left-navigation-layout Specification

## Purpose
Controls how much room the left navigation takes: the People expander that holds Favorites and Recent, the collapsed icon rail, and how Brief remembers both states on this device.

## Requirements

### Requirement: People is an expander that holds Favorites and Recent

The People entry SHALL have 2 controls on one row: the People link and an expander button. The link SHALL open the People page and SHALL NOT change the expander state. The expander button SHALL open and close the People list and SHALL NOT change the page. The button SHALL have the accessible name "Show favorites and recent" when the list is closed and "Hide favorites and recent" when it is open, and SHALL report its expanded state to assistive technology.

The open People list SHALL show Favorites, then Recent, indented below the People label. Manage sources, Show all, Show recent, Show more, Show less and the loading, empty, unavailable and retry states SHALL appear in the list with their existing rules. The list SHALL include channels, group conversations and saved Search favorites, as it does today. The count of People decisions that wait SHALL stay on the People row in both states.

The People list SHALL be open on a profile with no remembered state. The same expander SHALL appear in the compact navigation sheet.

#### Scenario: Open and close the list
- **WHEN** the user selects the expander button on the People row while the Inbox is open
- **THEN** Favorites and Recent hide and the Inbox stays open
- **AND** the button's accessible name reads "Show favorites and recent"

#### Scenario: People link
- **WHEN** the user selects the People label while the list is closed
- **THEN** the People page opens and the list stays closed

#### Scenario: Channels stay in Recent
- **WHEN** Recent holds a Slack channel and a direct conversation
- **THEN** the open People list shows both rows with their kind icons

#### Scenario: Favorites read fails
- **WHEN** the Favorites read fails while the People list is open
- **THEN** the list shows "Favorites unavailable." with Retry favorites
- **AND** the list does not show an empty Favorites section as a successful result

#### Scenario: Count while closed
- **WHEN** 1 People decision waits and the People list is closed
- **THEN** the People row shows 1

### Requirement: The left navigation collapses to an icon rail

At desktop width the sidebar footer row SHALL show a collapse button with the accessible name "Collapse navigation" as its first control, before the accounts mode menu, which takes the width that the button and Settings leave. The sidebar header SHALL show the Brief wordmark as a link that opens Priorities, and no button. Selecting it SHALL replace the sidebar with a rail 60 CSS pixels wide. The rail SHALL show, from the top: the B wordmark as a link that opens Priorities, New message, Priorities, Inbox, Assistant, Knowledge and People. The accounts mode menu and Settings SHALL be at the bottom, below a rule. Directly above that rule the rail SHALL show an icon button with the accessible name "Expand navigation". Each rail control SHALL be a 40 CSS pixel square with an icon and no visible label. Each control SHALL retain its accessible name. Except for the navigation toggle, each rail control SHALL show its name on hover and keyboard focus. The expand and collapse buttons SHALL show no tooltip, including after focus transfer.

The rail SHALL mark the current destination. Inbox SHALL show its unread count as text below the icon, centered, in Mono at 10 CSS pixels (below the Mono role) and in Rubric Red Text, with no fill and no border. The count SHALL stay inside the 40 CSS pixel control. The People icon SHALL show no count; the People menu SHALL show the waiting count on All people. A count of 0, a pending count and an unavailable count SHALL show no count. The rail SHALL show a count above 999 as its whole thousands followed by K, without rounding up, and the Inbox control's accessible name SHALL keep the full number. The wide navigation and the People menu SHALL show the full number. Every rail destination SHALL open the same address as its wide entry. The accounts mode menu SHALL offer the same modes as its wide form.

Selecting "Expand navigation" SHALL restore the wide sidebar. The page content SHALL use the width that the rail frees. Collapse and expand SHALL NOT change the open page, the selected record, a draft or the navigation history. After a collapse, keyboard focus SHALL be on "Expand navigation". After an expand, keyboard focus SHALL be on "Collapse navigation". The compact navigation sheet SHALL show no collapse button, and a collapsed desktop state SHALL NOT change the sheet.

#### Scenario: Collapse from the Inbox
- **WHEN** the user selects "Collapse navigation" with a message open in the Inbox reader and 8 unread conversations
- **THEN** the rail shows the Inbox icon as the current destination with the count 8 below it
- **AND** the same message stays open in a wider reader
- **AND** keyboard focus is on "Expand navigation"

#### Scenario: Destination from the rail
- **WHEN** the user selects the Assistant icon in the rail
- **THEN** Ask opens and the rail stays collapsed

#### Scenario: Names without labels
- **WHEN** the user moves keyboard focus to the Priorities icon in the rail
- **THEN** a tooltip reads "Priorities" and the control's accessible name is "Priorities"

#### Scenario: Count above 999
- **WHEN** the left navigation is collapsed with 1,999 unread conversations
- **THEN** the Inbox count shows 1K
- **AND** the accessible name of the Inbox control states the full number

#### Scenario: No People count in the rail
- **WHEN** the left navigation is collapsed with 12,500 People decisions that wait
- **THEN** the People icon shows no count
- **AND** the All people row of the People menu shows 12,500

#### Scenario: Count unavailable
- **WHEN** the Inbox unread count read fails
- **THEN** the Inbox icon shows no count and no 0

#### Scenario: Compact width while collapsed
- **WHEN** the window narrows to compact width while the navigation is collapsed
- **THEN** the top bar shows "Open navigation" and no rail shows
- **AND** the sheet opens with the wide navigation and no collapse button

#### Scenario: Return to desktop width
- **WHEN** the window returns to desktop width after it was collapsed and then compact
- **THEN** the rail shows again

#### Scenario: Count is text below the icon
- **WHEN** the left navigation is collapsed with 8 unread conversations
- **THEN** the count 8 shows below the Inbox icon in Rubric Red Text at 10 CSS pixels, with a transparent background, and it does not overlap the icon

#### Scenario: Expand from the rail
- **WHEN** the user activates Expand navigation
- **THEN** focus moves to Collapse navigation without a tooltip
- **AND** the current page and draft remain unchanged

### Requirement: The rail expands while the pointer is on it

While the left navigation is collapsed, a pointer that rests on the rail for 150 milliseconds SHALL show the wide navigation over the page. The page content SHALL keep the position and width that it has beside the rail. Each control SHALL keep the position that it has on the rail, with its label beside it, so a press at a rail icon's place reaches the same destination. The wide navigation SHALL return to the rail 250 milliseconds after the pointer leaves it. While a menu that the user opened from the wide navigation is open, the wide navigation SHALL stay.

The hover SHALL NOT change the remembered state. During the hover the button beside the wordmark SHALL have the accessible name "Expand navigation"; selecting it SHALL keep the navigation wide and SHALL remember that choice. A pointer that crosses the rail in less than 150 milliseconds SHALL NOT expand it. A press on a rail control before the wide navigation shows SHALL operate that control and SHALL keep the rail. The hover SHALL NOT replace an open People menu. Keyboard focus SHALL NOT expand the rail. The wide navigation and the compact sheet SHALL NOT react to the hover.

#### Scenario: Hover and leave
- **WHEN** the pointer rests on the rail with the Inbox open, and then moves to the page
- **THEN** the wide navigation shows over the page and the Inbox list keeps its position
- **AND** the rail shows again after the pointer leaves

#### Scenario: Icons keep their place
- **WHEN** the hover shows the wide navigation
- **THEN** the Priorities, Inbox, Assistant, Knowledge, People, accounts and Settings icons are at the same positions as on the rail

#### Scenario: Keep it wide
- **WHEN** the user selects "Expand navigation" while the hover shows the wide navigation, and then moves the pointer to the page
- **THEN** the navigation stays wide and the page moves beside it
- **AND** the next launch opens the wide navigation

#### Scenario: Quick press on a rail icon
- **WHEN** the user moves the pointer to the Assistant icon and presses it at once
- **THEN** Ask opens and the rail stays collapsed

#### Scenario: Relaunch after a hover
- **WHEN** the user hovers the rail, does not select "Expand navigation", quits Brief and starts it again
- **THEN** the rail shows at launch

#### Scenario: Menu from the hovered navigation
- **WHEN** the user opens the accounts mode menu from the hovered wide navigation and moves the pointer onto the menu
- **THEN** the wide navigation stays until the menu closes and the pointer is outside it

### Requirement: People opens a menu in the rail

In the rail, selecting People SHALL open a menu beside the rail and SHALL NOT change the page. The menu SHALL show All people first, then Favorites and Recent with the same rows, controls and states as the open People list. All people SHALL open the People page and SHALL show the waiting count. Selecting a row SHALL open its destination and close the menu. Escape and a pointer press outside the menu SHALL close it. Escape SHALL return keyboard focus to the People icon. A press outside SHALL return keyboard focus to the People icon unless the press moved focus to another control, which SHALL keep it. The menu SHALL keep its rows inside the window and SHALL scroll when the rows do not fit.

#### Scenario: Open a favorite from the rail
- **WHEN** the user selects People in the rail and then a favorite conversation
- **THEN** that conversation opens, the menu closes and the rail stays collapsed

#### Scenario: Dismiss the menu
- **WHEN** the user presses Escape with the People menu open
- **THEN** the menu closes, the page is the same and keyboard focus is on the People icon

#### Scenario: Press outside the menu
- **WHEN** the user presses empty page content with the People menu open
- **THEN** the menu closes, the page is the same and keyboard focus is on the People icon

#### Scenario: Press another control
- **WHEN** the user presses the search field with the People menu open
- **THEN** the menu closes and keyboard focus is in the search field

#### Scenario: All people
- **WHEN** the user selects All people in the menu while 1 People decision waits
- **THEN** the row showed 1 and the People page opens

#### Scenario: Unavailable favorite
- **WHEN** a favorite's destination is unavailable
- **THEN** the menu shows the row as unavailable and selecting it opens nothing

### Requirement: Brief remembers the navigation layout on this device

Brief SHALL remember the collapsed state and the People list state on this device and SHALL restore both at the next launch. The states SHALL NOT be part of the profile's saved preferences, a saved location or a sync. If Brief cannot read or write the remembered state, the navigation SHALL open wide with the People list open and SHALL keep the user's choice until the window closes.

#### Scenario: Relaunch collapsed
- **WHEN** the user collapses the navigation, quits Brief and starts it again at desktop width
- **THEN** the rail shows at launch

#### Scenario: Relaunch with People closed
- **WHEN** the user closes the People list, quits Brief and starts it again
- **THEN** the People list is closed at launch

#### Scenario: State cannot be stored
- **WHEN** local storage for the window is unavailable and the user collapses the navigation
- **THEN** the rail shows until the window closes
- **AND** the next launch opens the wide navigation with the People list open

### Requirement: Expand navigation from the rail icon

The collapsed rail SHALL use the icon button above the footer rule as its expansion button. The B SHALL open Priorities and SHALL NOT expand the rail. The closed Assistant launcher SHALL omit the expansion icon. The open sidebar SHALL retain its collapse control.

#### Scenario: Expand the rail

- **WHEN** the user activates "Expand navigation"
- **THEN** the rail expands and the current page remains open

### Requirement: Preserve navigation during account changes

Brief SHALL preserve the current rail state across mode changes. The collapsed People popup SHALL keep Manage sources visible and operable.

#### Scenario: Switch accounts

- **WHEN** the user switches between All accounts, Work and Personal in the same window
- **THEN** navigation retains its expanded or collapsed state

#### Scenario: Choose sources from the rail

- **WHEN** the user opens Manage sources from the People popup
- **THEN** the source choices appear above the popup and accept pointer and keyboard input
