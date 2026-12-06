# Mac packaged app Specification

## Purpose
Let the owner install Brief on another Mac from a packaged app that carries everything it needs to run, without a checkout, `.env` file, Terminal session or separately installed runtime.

## Requirements

### Requirement: An installable packaged Mac build
The project SHALL produce, from one documented command on an Apple Silicon Mac, a DMG containing `Brief.app` (bundle ID `com.briefapp.app`). The app SHALL open on another Apple Silicon Mac without Node, npm, a repository checkout or a `.env` file. It SHALL contain every helper the Mac sources and models use (imsg, gog, wacli, slacrawl, the reader-media tools, the Ollama runtime and the Bonsai `llama-server`), each at its pinned, sha256-verified version. It SHALL also contain the native SQLite, sqlite-vec and Apple Contacts bindings in a loadable form. Building the DMG SHALL NOT rebuild, re-sign or move the dev bundle at `$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app`.

#### Scenario: Fresh Mac
- **WHEN** the owner copies the DMG to a Mac that has never had Brief, Node, Ollama or llama.cpp, and opens `Brief.app` after approving it once in System Settings › Privacy & Security
- **THEN** Brief opens to the Setup page with an empty profile, and Settings shows every source's helper as available

#### Scenario: Apple Contacts binding
- **WHEN** the packaged app connects Apple Contacts after the user allows Contacts access
- **THEN** the native binding loads and the import runs, and Settings never says the native binding is unavailable

#### Scenario: Dev bundle untouched
- **WHEN** the DMG is built on the owner's main Mac
- **THEN** Brief-Dev.app's signature, bundle ID and path are unchanged, and its existing macOS grants still apply

### Requirement: Permissions and the Keychain survive reinstalling
The packaged app SHALL be signed with one stable signing identity, so that a newer build installed over an older one keeps the same code identity. The app SHALL declare the entitlements its hardened runtime needs to ask for Contacts and Calendars, and its helpers SHALL inherit them. Full Disk Access, Contacts, Calendars and Automation grants, and the `safeStorage` Keychain item that protects tokens and keys, SHALL keep working after the reinstall. Developer ID signing and notarization are not required. The first open of a downloaded copy MAY need the user's one-time approval in System Settings.

#### Scenario: Install a newer build
- **WHEN** the owner has granted Full Disk Access, Contacts and Calendars and connected Google, then replaces Brief.app with a newer DMG's build
- **THEN** Brief still reads Mail, Notes, Messages, Contacts and Calendars without a new prompt, and the Google account does not ask to Reconnect because of the reinstall

#### Scenario: Calendar and Contacts prompts
- **WHEN** a fresh install connects Apple Calendar and Apple Contacts
- **THEN** macOS shows its Calendars and Contacts prompts for Brief, rather than denying access before any prompt

### Requirement: OAuth clients are built into the package
A packaged build SHALL carry the Google OAuth client (ID and secret) and the Microsoft client ID that were configured on the Mac that built it, so that Google and Microsoft sign-in work on another Mac with no configuration. A value present in Brief's environment at run time SHALL take precedence over the built-in one. No user token, cloud API key or other user secret SHALL be built into a package.

#### Scenario: Sign in on the new Mac
- **WHEN** the DMG was built with both clients configured and the owner chooses Add Google account on the new Mac
- **THEN** Google's sign-in opens for Brief's own Google Cloud app, with no step asking for a client ID

#### Scenario: Package built without a client
- **WHEN** the DMG was built without a Microsoft client ID and the owner opens the Microsoft page
- **THEN** the page says this build of Brief has no Microsoft sign-in configured and that it must be rebuilt with one, offers no sign-in action, and does not mention `.env`

#### Scenario: Package contents
- **WHEN** the packaged app's files are inspected
- **THEN** they contain no Anthropic or LLM API key and no Google, Microsoft, Slack or WhatsApp token

### Requirement: Google sign-in stays a Testing-mode app
The packaged build SHALL use the same Google Cloud app as the dev build. That app stays in Google's Testing status. Brief SHALL keep showing "Reconnect needed" when Google ends a sign-in, and SHALL NOT work around the expiry. Setup's Google step SHALL tell the user that each Google address must first be listed as a test user of that app, and that Google signs it out about every 7 days.

#### Scenario: Address not listed as a test user
- **WHEN** the owner signs in with a Google address that is not a test user of the app
- **THEN** Google refuses the consent, Brief stores nothing for that address, and the Google step repeats the test-user guidance

#### Scenario: Weekly expiry
- **WHEN** seven days after sign-in Google rejects the account's refresh
- **THEN** the account shows Reconnect needed, its retained records stay readable, and Reconnect restores imports
