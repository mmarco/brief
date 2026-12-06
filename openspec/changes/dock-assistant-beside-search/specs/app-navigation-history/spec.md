## MODIFIED Requirements

### Requirement: Drill-downs form one logical trail
The renderer SHALL maintain one window-local logical trail. Opening a record, person, saved source, citation or contextual conversation/discussion destination SHALL extend that trail, including across route families. Explicit main-section navigation, routed New conversation, New message and conversation rail shortcuts, and opening full-screen main Search SHALL start a new trail. Opening a saved session from the Brief list SHALL be a drill-down. Opening or closing the dock or moving between dock History, New chat and a resumed chat SHALL preserve the host visit and its Back/Forward trail. A source drill-down from a citation SHALL preserve its originating session, reading position and follow-up draft on return. The navigation intent SHALL be explicit; incidental URL changes SHALL NOT determine it.

#### Scenario: Ask to source to person
- **WHEN** the user opens a citation from an Ask question and then opens Eduardo Milagre from the reader
- **THEN** Back returns to that reader and another Back returns to the Ask question, with Forward available in reverse order

#### Scenario: Search and contextual Chat drill-downs
- **WHEN** the user opens a Search result, an Inbox record or Open record/Reply from a Chat message where that action changes screens
- **THEN** the destination retains the initiating screen as its predecessor

#### Scenario: Sections and rail shortcuts reset
- **WHEN** the user explicitly selects People, Content, Inbox, Today, Settings, a message shortcut or full-screen Search
- **THEN** the selected destination is a new trail root with no predecessor, even if its address matches the active visit

#### Scenario: Settings detail stays a drill-down
- **WHEN** the user opens a brand or section detail from within Settings
- **THEN** the detail has a distinct screen identity, Back returns to the prior Settings screen, and Forward reopens the detail

#### Scenario: Unrecognized external navigation
- **WHEN** a deep link, unclassified hash change or unknown native POP entry opens a screen
- **THEN** it starts a fresh trail and cannot reconnect an earlier discarded section trail

### Requirement: A launch opens the last saved location
Brief SHALL save the main window's current location (its route and query) in the profile whenever the window shows a new location, and SHALL use the last saved location as the launch destination when it opens the main window: at an ordinary app launch and when macOS reopens a closed window in the same run. The updating window, PDF windows, sign-in windows and the address-only Debug page SHALL NOT be saved. Before the window loads, Brief SHALL confirm that every object the location names still exists and is not being deleted: a saved Ask chat or saved source, a Contact (following its redirect when merged), a Content record that Content detail can still show (including one retained Deleted at source or marked Access lost), a source account, a Chat conversation, a Chat or email draft, and an Inbox conversation, record or account choice. A location whose objects exist SHALL open as a new trail root with Back disabled. Brief SHALL open Today instead when there is no saved location (first launch, or the first launch after the upgrade that adds it), when a named object is gone, when the route is not one Brief has, or when the saved location cannot be read within 1.5 seconds; a late answer SHALL NOT move the window afterwards. A destination that is explicit SHALL win over the saved location: the route a crash reload keeps, the Settings page the Full Disk Access banner opens, and any navigation the user makes. Restoring SHALL reuse the destination page's ordinary reads, including Search's local results and, where REV-16 applies (Drive connected, All or Drive tab), its ordinary automatic online Drive match.

#### Scenario: Relaunch from a Chat conversation
- **WHEN** the user quits normally while a held iMessage conversation is open and then launches Brief
- **THEN** the same account's conversation opens at its newest messages with Back disabled

#### Scenario: Relaunch from a saved Ask chat
- **WHEN** the user quits on a saved Ask chat and launches Brief
- **THEN** that chat opens with its displayed branch, the routed Ask workspace shows the requested chat, and no question is sent

#### Scenario: The saved target was removed
- **WHEN** the saved location names a Contact, Ask chat, Content record, draft or account that was deleted before the launch
- **THEN** Brief opens Today, the log says the saved location was unavailable without naming it, and nothing else changes

#### Scenario: First launch and upgrade
- **WHEN** a new profile, or a profile upgraded from a build without a saved location, launches
- **THEN** Brief opens Today with the message conversation rail available

#### Scenario: The saved location cannot be read
- **WHEN** reading or checking the saved location fails or takes longer than 1.5 seconds
- **THEN** Brief opens Today and does not move to the saved location when a late answer arrives

#### Scenario: Full Disk Access banner
- **WHEN** the launch has a Full Disk Access banner to show and a saved Inbox location
- **THEN** Settings opens with the banner, as today

#### Scenario: Restored Search
- **WHEN** Brief relaunches at a Search address with a query on the All tab and Google Drive connected
- **THEN** the query, tab and local results return, and the online Drive match starts after its ordinary 300 ms pause, labelled as Google Drive results

#### Scenario: Restored composer
- **WHEN** Brief relaunches at a Gmail Edit draft page or a Chat draft page
- **THEN** the composer reopens with its private preparation, makes no provider save until the user edits, and sends nothing

#### Scenario: macOS reopens the window
- **WHEN** the user closes the main window on macOS after opening People and then clicks the Dock icon
- **THEN** the new window opens People with a fresh trail
