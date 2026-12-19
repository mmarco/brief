# First-run setup Specification

## Purpose
Guide a person setting Brief up on a Mac through choosing sources, granting macOS access, connecting accounts and choosing models in one place. Every connection stays an explicit choice.

## Requirements

### Requirement: Setup opens on a new profile and stays reachable
Brief SHALL open the Setup page instead of the Inbox on launch when the profile has never started, finished or dismissed Setup and no source account has ever been enabled, and again on each launch while a Setup started that way is still in progress. A profile that already has an enabled or retained source account SHALL otherwise open as before. Setup SHALL be reachable at any time from Settings; a Setup opened from Settings SHALL NOT reopen on launch. Finishing Setup or choosing "Skip setup" SHALL record that choice, and later launches SHALL open the Inbox. Setup SHALL keep each step's state across a window reload or relaunch until it is finished. Setup SHALL NOT be offered on Windows.

#### Scenario: First launch on a new Mac
- **WHEN** the packaged app opens with an empty profile
- **THEN** the Setup page is shown

#### Scenario: Upgraded profile
- **WHEN** the owner's existing profile, with connected accounts, opens a build that has Setup
- **THEN** the Inbox opens as before and Settings offers Setup

#### Scenario: Run setup from Settings
- **WHEN** the owner's upgraded profile opens Setup from Settings, checks a source, and relaunches Brief without finishing
- **THEN** the Inbox opens as before, and Settings still offers Setup

#### Scenario: Skip
- **WHEN** the user chooses Skip setup on a new profile and relaunches Brief
- **THEN** the Inbox opens, no source is connected, and Settings still offers Setup

#### Scenario: Relaunch mid-setup
- **WHEN** the user has chosen sources and connected two of them, then quits and reopens Brief
- **THEN** Setup reopens showing the two connected and the remaining choices unchanged

### Requirement: The user chooses sources from one checklist
Setup SHALL list every source this Mac can read, grouped by brand as Settings groups them, each with a one-line description of what it imports and what it needs (macOS access, a sign-in, a phone scan or a folder). Nothing SHALL be checked by default. Checking a source SHALL NOT connect it, request a permission or contact a provider. Sources already connected SHALL show as connected and SHALL NOT be offered again.

#### Scenario: Checklist only records intent
- **WHEN** the user checks Gmail, Messages and WhatsApp
- **THEN** no sign-in window, permission prompt, QR code or network request occurs until the user continues to connecting

### Requirement: One import window for the first imports
Setup SHALL ask once how far back first imports reach, offering the shared import-window choices, and SHALL apply that choice to every source started from Setup that takes an import window. Sources without an import window SHALL import as they do from Settings. Each source's window SHALL remain changeable afterwards wherever Settings offers it today.

#### Scenario: Shared window
- **WHEN** the user picks 6 months in Setup and connects Gmail, Apple Mail and Slack from Setup
- **THEN** each of those first imports reaches back 6 months, and each source's own Settings shows 6 months

### Requirement: Full Disk Access is guided and detected
When a checked source needs Full Disk Access (Mail, Notes, Messages), Setup SHALL explain why. It SHALL offer a button that opens System Settings at Privacy & Security › Full Disk Access, and say that Brief must be switched on there. When Brief's window regains focus, Setup SHALL check access again using the same read-only checks Settings uses, and SHALL mark the step done when access is granted, without the user restarting Brief. If macOS requires Brief to be relaunched before the grant applies, Setup SHALL say so and offer to relaunch. Setup SHALL NOT claim access that the check did not observe.

#### Scenario: Grant detected on return
- **WHEN** the user opens Full Disk Access from Setup, switches Brief on and returns to Brief
- **THEN** the step shows access granted and Mail, Notes and Messages can be connected

#### Scenario: Not granted
- **WHEN** the user returns to Brief without switching it on
- **THEN** the step still says access is needed, the Full Disk Access sources stay unconnected, and the other checked sources can still be connected

### Requirement: Checked sources connect one at a time
After the checklist, Setup SHALL walk the checked sources one at a time in a fixed order. Each step SHALL show the source and a Connect action that starts that source's existing Connect flow (macOS prompt, browser sign-in, Slack sign-in window, WhatsApp QR code or folder choice) with the shared import window. Each step SHALL show the flow's outcome: connected, declined, failed with its existing message and Retry, or skipped by the user. A failed or declined source SHALL NOT stop the walk. Connecting from Setup SHALL be the same explicit activation as Connect in Settings, with the same consent, credential and import behavior.

#### Scenario: One declined
- **WHEN** the user declines the Calendars prompt during the Apple Calendar step
- **THEN** the step shows access was declined, with the way to change it in System Settings, and the user can continue to the next source

#### Scenario: Google step
- **WHEN** the walk reaches Gmail
- **THEN** the step says the Google address must be a test user of Brief's Google Cloud app and that Google signs it out about every 7 days, then offers Add Google account

#### Scenario: Imports run in the background
- **WHEN** the user connects Gmail and moves to the next step
- **THEN** Gmail's import continues in the background with its usual progress, and the walk does not wait for it

### Requirement: Setup covers Ask and models
Setup SHALL end with an Ask step and a search step. The Ask step SHALL offer the same vendor row as Settings, in the same order and with the same default. For a cloud vendor, it SHALL offer a field to save that vendor's key. For Ollama, it SHALL show the Ollama status with "Open Ollama" or "Get Ollama" and "Check again", as Settings does. The search step SHALL offer Download and use for the search embedding model. Both steps SHALL use the same owners and states as Settings, SHALL say what is downloaded and its size before starting, and SHALL allow continuing without them. Lexical search SHALL work whether or not the search model is downloaded.

#### Scenario: Cloud key in Setup
- **WHEN** the user keeps OpenRouter in Setup and saves a key
- **THEN** Ask can answer immediately, and Settings shows OpenRouter selected with its key present

#### Scenario: Ollama in Setup
- **WHEN** the user selects Ollama in Setup while Ollama runs with a model that can use tools
- **THEN** Setup shows Ollama as running, Ask can answer with that model, and Brief downloads nothing

#### Scenario: Ollama not running in Setup
- **WHEN** the user selects Ollama in Setup and nothing answers at the standard address
- **THEN** Setup shows that Ollama is not running with "Open Ollama" or "Get Ollama" and "Check again", and the user can continue without it

#### Scenario: Finishing without models
- **WHEN** the user finishes Setup without a key or any model
- **THEN** Search works lexically, Ask shows its missing-vendor guidance, and Setup is recorded as finished

### Requirement: Setup shows the same sign-in phases as Settings

When Setup requests a visible browser sign-in, it SHALL show the browser sign-in takeover defined in `settings-brand-accounts`. Setup SHALL keep the current source step until the request ends. After the takeover closes, Setup SHALL show the existing result beside the source that started the sign-in. A result that connects no account SHALL leave the source unconnected, offer **Try again** when available, and let the user continue without that source.

#### Scenario: A sign-in in Setup that connects nothing

- **WHEN** the user closes Chrome without signing in
- **THEN** Setup returns to the connection screen, shows the reason beside the source that did not connect, offers **Try again**, and lets the user continue to the next source

#### Scenario: A sign-in blocks Setup navigation

- **WHEN** the browser sign-in takeover is present in Setup
- **THEN** the user can follow the takeover instructions or cancel the sign-in while cancellation is available
- **AND** the user cannot move to another Setup step until the request ends
