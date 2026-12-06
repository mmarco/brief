# Obsidian Vaults Specification

## Purpose
Lets the user connect one or more Obsidian vaults (folders of Markdown notes on the Mac) as a Brief source, see each vault's state, and disconnect it with keep or delete. Brief never writes to a vault or depends on the Obsidian app.

## Requirements

### Requirement: Connect a vault by choosing its folder
Settings SHALL offer "Add Obsidian vault". Choosing it SHALL show the native operating-system folder picker. Brief SHALL accept the chosen folder only when it is an Obsidian vault, meaning it directly contains a `.obsidian` folder. Brief SHALL refuse:
- any other folder, with a message saying it is not an Obsidian vault;
- a folder inside or containing an already connected vault.

Choosing a vault that is already connected SHALL reconnect that account rather than add a second one. The vault's name in Brief SHALL be its folder name. Connecting SHALL be the only way an Obsidian account becomes enabled. A retained account, a saved folder or an operating-system permission alone SHALL NOT enable one. The renderer SHALL never name a file-system path in a request: main shows the picker and keeps the path.

#### Scenario: Valid vault
- **WHEN** the user picks a folder that contains `.obsidian/`
- **THEN** a new Obsidian account named after the folder is enabled and its first import starts in the background, and Connect returns before the import finishes

#### Scenario: Not a vault
- **WHEN** the user picks a folder without `.obsidian/`
- **THEN** nothing is connected and Settings says the folder is not an Obsidian vault

#### Scenario: Overlapping vaults
- **WHEN** the user picks a folder inside, or containing, a vault that is already connected
- **THEN** nothing is connected and Settings names the vault it overlaps

#### Scenario: Picker cancelled
- **WHEN** the user dismisses the folder picker
- **THEN** no account is created or changed

#### Scenario: Windows path casing and overlap

- **WHEN** a Windows folder selection differs only by filesystem-equivalent casing from a connected vault, or overlaps it
- **THEN** the existing vault is reconnected or the overlap is refused under the same rules, without creating a duplicate account

### Requirement: Each vault has a privacy context the user chooses
Connecting a vault SHALL ask what the vault holds: Work, Personal or Mixed, with Mixed preselected. Every note in the vault SHALL carry the matching context: `work`, `personal` or `ambiguous`. Settings SHALL show and let the user change the choice at any time. After a change, every stored note of that vault, removed notes included, SHALL report the new context in Content and in every Ask tool result, without re-reading the vault or re-indexing unchanged text. Nothing SHALL route on the context: Search, Ask and every tool treat all three alike, as they do for every source.

#### Scenario: Default
- **WHEN** the user connects a vault without changing the preselected choice
- **THEN** its notes are labelled `ambiguous`

#### Scenario: Work vault
- **WHEN** the user connects a vault as Work
- **THEN** its notes are labelled `work` in Content and in `get_record`, `search` and `list_records` results

#### Scenario: Personal vault
- **WHEN** the user connects a vault as Personal
- **THEN** its notes are labelled `personal`, and they are returned by the same searches and Ask backend as work and ambiguous records

#### Scenario: Changing the choice
- **WHEN** the user changes a vault from Mixed to Work in Settings
- **THEN** all its notes report `work` once the relabel completes, no vault file is read, and search results are unchanged apart from the label

### Requirement: Several vaults side by side
Each connected vault SHALL be its own Obsidian account, with its own enabled state, check history, coverage and Disconnect. Connecting, checking, failing or disconnecting one vault SHALL NOT change another.

#### Scenario: Two vaults
- **WHEN** the user connects a work vault and a personal vault
- **THEN** Settings and Content show two Obsidian accounts, and disconnecting one leaves the other importing

### Requirement: Vault access states are explicit
Each Obsidian account SHALL report one state:
- **connected**;
- **permission needed**: the operating system refused to let Brief read the folder;
- **vault unavailable**: the folder is missing, moved, unmounted or on an ejected disk;
- **vault replaced**: the same path now holds a different folder, a different verified directory identity from the one connected (device/inode on macOS; volume/file identity on Windows);
- **disconnected** with data kept.

On macOS, Permission needed SHALL explain that Brief needs Full Disk Access, or macOS access to that folder, and link to the matching System Settings pane. On Windows, Permission needed SHALL explain the actual folder access denial with applicable Windows recovery; it SHALL NOT offer macOS Full Disk Access or System Settings instructions. It SHALL NOT be reported as an empty vault. A replaced vault SHALL require an explicit Reimport before Brief reads it. While a vault is unavailable, permission-blocked or replaced, Brief SHALL keep its imported notes readable and SHALL NOT mark any note removed.

#### Scenario: Permission denied
- **WHEN** a connected vault in `~/Documents` cannot be read because macOS denies access
- **THEN** its row shows permission needed with the System Settings link, its notes stay readable in Content, and no note is marked removed

#### Scenario: Vault folder moved away
- **WHEN** the vault folder no longer exists at its path
- **THEN** the account shows vault unavailable, checks change nothing, and the account recovers on its own when the folder returns

#### Scenario: Different folder at the same path
- **WHEN** the path now holds a different folder than the one connected
- **THEN** the account shows vault replaced and reads nothing until the user chooses Reimport

#### Scenario: Windows unavailable or replaced vault

- **WHEN** Windows access is denied, the folder is unavailable or its verified directory identity changes
- **THEN** imported notes remain readable, no missing-note deletion is inferred and a replaced vault is not read until explicit Reimport

#### Scenario: Unhydrated Windows cloud placeholder

- **WHEN** an Obsidian walk encounters an unhydrated cloud placeholder
- **THEN** it does not hydrate the file as a side effect or treat the unavailable bytes as an empty note

### Requirement: Obsidian Disconnect keeps or deletes Brief's copy only
Disconnecting an Obsidian account SHALL require the explicit keep-or-delete choice every source uses. Keep SHALL retain the imported notes as readable Content. Delete SHALL remove Brief's records, file list and link data for that vault page by page, resumably, and replay after a crash. Neither mode SHALL modify, move or delete any file in the vault or in `.obsidian/`. Saved Ask questions and answers SHALL survive either mode. Keep SHALL retain saved Ask source evidence; Delete from Brief and account Delete SHALL purge the affected source evidence (source-record-lifecycle), while generated questions and answers remain and their citations show Deleted from Brief.

#### Scenario: Delete keeps the vault intact
- **WHEN** the user disconnects a vault and chooses Delete
- **THEN** Brief removes its own copy of that vault's notes, and every file in the vault folder has the same bytes, times and names as before

### Requirement: Obsidian development fixture
In a development build only, a fixture setting SHALL connect a synthetic vault without the folder picker. The vault SHALL be a checked-in folder of notes that covers properties, tags, links (resolved, unresolved and ambiguous), embeds (notes, a displayable image and video, and a non-displayable file), comments, plugin syntax, notes dated by property, inline field, file name and modification day, an Excluded files setting, a hidden folder and a large note, or a copy of that folder at a path the fixture names. The setting SHALL be ignored in any other build, and production code SHALL NOT import the fixture corpus.

#### Scenario: Fixture in a packaged build
- **WHEN** the fixture setting is present in a non-development build
- **THEN** Brief ignores it and Obsidian shows "Add Obsidian vault"
