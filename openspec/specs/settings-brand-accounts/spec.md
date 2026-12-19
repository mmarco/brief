# settings-brand-accounts Specification

## Purpose
Organises Settings the way people hold their accounts: by brand, then by each account Brief knows for that brand, then by the apps Brief reads from that account. Every source state and action stays reachable and truthful.

## Requirements

### Requirement: Settings lists Brief pages and brands
Desktop Settings SHALL open Preferences beside the index. The first destinations SHALL be Preferences and Search and Assistant. **People and priorities** SHALL group People and Priority rules. **Accounts & sources** SHALL contain Apple (macOS only), Google, Microsoft, WhatsApp, Slack and Obsidian, in that order. A separate **Browse imported content** link SHALL sit at the bottom of the index, reachable by keyboard and touch. Each destination SHALL have visible selection and keyboard focus.

The index SHALL show one selectable row per supported brand, including empty brands. The count, status and accessible text SHALL summarize the same accounts and device facts as the detail pane. Distinguish active and retained accounts. Prioritize failure, permission, reconnect, approval, retention, importing, then connected or disconnected. Preserve unavailable and stale states and visible keyboard focus. Settings SHALL keep the individual sign-in actions. It SHALL omit the Repair sign-ins box, group count, instructions, progress and results throughout Settings.

A source detail page SHALL use the desktop navigation layout at 1040 CSS px and above. Below 1040 px it SHALL use the compact app navigation. Other Settings destinations SHALL retain the shared shell breakpoint.

The address SHALL identify a chosen section. Existing addresses, Back, Forward and reload SHALL retain their destinations. Unknown sections SHALL open Preferences. At 700 CSS px wide and below, bare `/settings` SHALL show the index alone and an explicit section SHALL show its own page with a return to the index.

#### Scenario: Open a brand and reload
- **WHEN** the user opens Settings, chooses Google and reloads the window
- **THEN** the Google page is shown again, and Back returns to the page shown before

#### Scenario: Most urgent state in the summary
- **WHEN** an iCloud account is connected and Messages needs Full Disk Access
- **THEN** the Apple entry shows a permission indicator and names the access needed for Messages

#### Scenario: Compact window
- **WHEN** the window is 700px wide and the user opens `/settings`
- **THEN** only the list is shown, and choosing WhatsApp shows the WhatsApp page with a link back to Settings

#### Scenario: Unknown section
- **WHEN** the user opens `/settings/unknown`
- **THEN** the Preferences page is shown and nothing is connected, changed or requested

#### Scenario: Microsoft page address
- **WHEN** the user opens `/settings/microsoft`
- **THEN** the Microsoft page is shown, between Google and WhatsApp in the list

#### Scenario: Windows source brands

- **WHEN** a fresh Windows profile opens Settings
- **THEN** the Apple brand is absent, all five non-Apple source brands remain reachable and an obsolete `/settings/apple` address opens Preferences without requesting a permission or connecting a source

#### Scenario: Content in the Sources group

- **WHEN** the user opens the Settings list at desktop or compact width
- **THEN** Browse imported content appears at the bottom of the index and can be opened with the keyboard

#### Scenario: Two accounts at first load

- **WHEN** one Google account is connected and Gmail on a second account needs access
- **THEN** Preferences stays open and the single Google row reports two accounts and one needing attention
- **AND** choosing Google shows both accounts, identifies the affected app, and starts no operation. An existing account link focuses its account

#### Scenario: Multiple accounts need sign-in

- **WHEN** two accounts need sign-in and the user opens Settings
- **THEN** each account keeps its existing status and action, and the index and upgrade notice show no group repair controls
- **AND** the upgrade notice keeps its information and Dismiss action
- **AND** Inbox Sources still offers Repair sign-ins for both accounts

### Requirement: Every source belongs to exactly one brand
Each source kind SHALL belong to exactly one brand:
- **Apple:** Apple Mail, Apple Notes, Apple Calendar, iMessage (shown as Messages) and Apple Contacts.
- **Google:** Gmail, Google Calendar, Google Contacts and Google Drive.
- **Microsoft:** Outlook Mail.
- **WhatsApp:** WhatsApp.
- **Obsidian:** Obsidian.
- **Slack:** Slack.

A new source kind SHALL NOT ship without a brand. Moving a source between brands SHALL NOT change its records, accounts, states or actions.

#### Scenario: A source kind without a brand
- **WHEN** a source kind is added to the source registry with no brand
- **THEN** the source registry test fails until the kind is placed in a brand

### Requirement: Accounts and apps on a brand page
A brand page SHALL show:
- the brand name;
- access to the brand's read and write disclosures through its connection controls;
- one block per account Brief knows for the brand, each shown once;
- after the account blocks, the place where the user adds an account: the connect block for a brand that signs in through the browser, or one footer add action for a brand that does not;
- beside it, the import window for the next addition where the brand's sources take one, and the "What to know" action.

The page SHALL NOT print the disclosure of reads, writes and limits as a list of sentences. Each write that the provider supports SHALL be named in the brand's one line or in "What to know". A browser-session account needs no separate grant for a write: Gmail stars and Outlook flags are allowed for every held account.

An account block SHALL put Work / Personal / Both at the right edge of its desktop header. The identity SHALL appear at the left, immediately followed on the same line by any Sign-in needed warning and Sign in again button. At narrower widths, the controls SHALL remain readable, reachable and associated with that account. Its View imported data action SHALL open Content with that exact account active. These controls SHALL stay with the account on narrow screens. An account block SHALL name the account the way its brand does and SHALL combine a single offered service with its account in one unified row. Multiple services SHALL each have one compact line under the shared header. An app row SHALL show exactly one state of that source for that account, with its record count and last check where the source reports them, and SHALL offer only the actions that state allows.
- The app row SHALL show, below the state, its file-copy progress and Search or Contact projection progress, where the source has them.
- A failure SHALL be shown where it belongs: a failure of the account on the account's status line, a failure of the source on its app row, each with what failed and how to recover.
- A pending keep or delete operation SHALL be shown on the account or app row it applies to, with Retry when it has stalled.
- A source account whose deletion has completed SHALL NOT be shown.

Every action SHALL run the same operation the current Settings runs for that source and account. No action SHALL start without the user choosing it.

#### Scenario: One account, several apps
- **WHEN** a brand has an account that holds two connected sources
- **THEN** the account appears once on the brand page, with one app row per source, each with its own count and last check

#### Scenario: Pending deletion
- **WHEN** the user chose Delete for one account and the deletion has not finished
- **THEN** that account's block reports the pending deletion, offers Retry if it stalled, and offers no connect or reimport for it

#### Scenario: Status unavailable
- **WHEN** Settings cannot read current source status
- **THEN** the brand pages say the status is unavailable or stale, offer Retry status, and disable actions that depend on current status

#### Scenario: Google page states its one write
- **WHEN** the user opens the Google page with a connected Google account
- **THEN** the connection disclosure says that Brief writes only the Gmail drafts that the user writes, sends them when the user asks, and stars in Gmail the messages that the user stars
- **AND** the page shows no grant or opt-in row for sending or for star sync

#### Scenario: Provider writes stay explicit
- **WHEN** the user opens a brand
- **THEN** each write that the provider supports is named in the brand's one line or in "What to know", including Gmail sending and star sync, Outlook sending and flag sync, and supported WhatsApp and Slack messaging actions
- **AND** opening the page performs no provider write

#### Scenario: Add after accounts
- **WHEN** a brand has several accounts and source settings for the next connection
- **THEN** its connect block or its single add action follows the final account in DOM and visual order, including after scrolling on compact screens
- **AND** an empty brand with an available add flow keeps it reachable, and each account's repair actions remain with that account

### Requirement: The Apple page reflects this Mac
On macOS the Apple page SHALL show the following blocks in order.

1. **This Mac** — Messages, the only source that Brief reads on this Mac: its account "Messages on this Mac" when Brief holds one, its state, its import window, Full Disk Access (the only macOS permission that Brief asks for) with its granted, needed or not-asked-yet state and the System Settings action, and the connect, reimport and disconnect actions that its state allows. iCloud Mail, Contacts, Calendar and Notes SHALL NOT ask for a macOS permission.
2. **The Apple Account** — the one Apple Account that Brief reads through the browser, as one account block with its kind selector, its View imported data action and one app row each for iCloud Mail, Contacts, Calendar and Notes. When no Apple Account is connected, the connect block SHALL be shown in its place.

Brief SHALL connect only 1 Apple Account. The connect block SHALL say so when one is connected. Apple accounts from different apps SHALL be shown in one block only when they share an exact stored identifier, never because their names are similar. The 4 iCloud apps share the Apple Account's address as their identifier.

#### Scenario: Full Disk Access denied
- **WHEN** Full Disk Access is not granted and Messages is not connected
- **THEN** the This Mac block says Full Disk Access is needed for Messages and offers to open its System Settings pane, and connecting Messages follows the existing Full Disk Access explanation instead of failing silently

#### Scenario: The Apple Account is not connected
- **WHEN** no Apple Account is connected
- **THEN** the page shows the connect block for the Apple Account and names iCloud Mail, Contacts, Calendar and Notes

#### Scenario: Calendars write-only access
- **WHEN** macOS grants Brief only write access to calendars
- **THEN** the Apple page shows no Calendars permission and no calendar as connected because of that grant, and the Calendar row of the Apple Account shows only what Brief read from iCloud

#### Scenario: Same account name in two apps
- **WHEN** two Apple apps report an account with the same name and Brief stores no shared identifier for them
- **THEN** each appears as its own account block
- **AND** iCloud Mail, Contacts, Calendar and Notes of the 1 Apple Account appear in 1 block, because they share its address

#### Scenario: No Apple acquisition page on Windows
- **WHEN** Brief runs on Windows
- **THEN** the Apple page, its connect block and its permission actions are absent, and direct unsupported source requests are refused by main before any native effect

### Requirement: WhatsApp and Obsidian pages
The WhatsApp page SHALL offer the connect block with the title "Link a WhatsApp number" and the import window for new links. It SHALL keep, in "What to know", that Brief links through WhatsApp Web and sends only through an explicit supported action. Brief SHALL link only 1 WhatsApp number. The page SHALL show one account block for that number, with chats, older-history coverage and available file download status in its unified row and the Link again, Check again, Disconnect or Delete imported messages actions its state allows. The Obsidian page SHALL offer "Add Obsidian vault" in the footer and SHALL show one account block per vault. Each vault block SHALL show the folder's name and path, the vault's Work, Personal or Both classification (Both maps to its stored Mixed context), its Notes import state in the same row, and the Reimport or Disconnect actions its state allows. Changing the context SHALL relabel the vault's notes as it does today.

#### Scenario: WhatsApp link revoked
- **WHEN** WhatsApp revoked the number's linked device
- **THEN** the number's block says it must be linked again and offers Link again

#### Scenario: Vault folder missing
- **WHEN** a connected vault's folder is missing or on an ejected disk
- **THEN** its block says the vault is unavailable, keeps its retained notes browsable in Content, and starts no import

### Requirement: Brief pages keep their settings
Preferences SHALL hold Appearance (Light, Dark or System), the guided setup entry and the running product version. Search and Assistant SHALL have two tabs in order: Search (default) and AI provider. People SHALL expose its existing group-suggestion consent, backend disclosure and instructions. Priority rules SHALL open the existing People editor. AI provider SHALL hold, in this order: the row of AI vendors, the selected vendor's data disclosure and its key control or, for Ollama, its local status; an Ask section with the Ask model, the reasoning effort when the vendor offers one and the editable Ask instructions; an Inbox priority matching section with the matching switch, the Shortlist model on OpenRouter only, the Matching model, its background data disclosure, the matching consent for a cloud vendor and the two Slack history choices. Search SHALL hold semantic search (the embedding model, its download and its state) and a link to the debug page. A link to the former Ask tab or Inbox priority matching tab SHALL open the AI provider tab. Moving these settings SHALL NOT change their saved values or when anything is downloaded or requested.

#### Scenario: Ask settings after the move
- **WHEN** a profile with LLM API and a saved model opens Search and Assistant › AI provider
- **THEN** LLM API, the saved model and its effort are shown with the llmapi.ai disclosure, and no model list is requested for a provider that is not selected

#### Scenario: An old tab link
- **WHEN** the user opens `/settings/search-and-assistant?tab=inbox-priority-matching`
- **THEN** the AI provider tab opens with the Inbox priority matching section in view

#### Scenario: Opening Search settings downloads nothing
- **WHEN** the user opens Search and Assistant › Search without having chosen Download and use
- **THEN** no embedding model is downloaded or activated

### Requirement: The Microsoft page
The Microsoft page SHALL offer:
- the connect block with the title "Connect a Microsoft account";
- the import window (3, 6, 12 or 24 months) for the next Outlook Mail it connects;
- a connection disclosure saying that Brief reads Outlook Mail and sends and flags only when the user asks.

**Account blocks:**
- Each Microsoft account Brief holds, connected or with data kept, SHALL have one block naming its sign-in address.
- The block SHALL show "Personal" for a personal Microsoft account, or "Work" with the organization's domain for a work or school account. This tenant detail SHALL remain separate from the editable account classification.
- An account block SHALL combine Outlook Mail and the account controls in one row while Outlook Mail is its only service. In this release that is Outlook Mail only; sources Brief does not support SHALL be absent, not shown as placeholders.

**Status:** the account's status line SHALL show its connection state, and the Outlook Mail row SHALL show its import state and what Brief holds:

| Connection state | Action on the status line |
|---|---|
| Connected | none |
| Sign-in needed | Sign in again |
| Stopped, Brief needs an update | Check again |
| Disconnected, data kept | Connect |

#### Scenario: Two accounts, one needing approval
- **WHEN** `me@outlook.com` imports Outlook Mail and Microsoft signed the browser session of `me@contoso.com` out
- **THEN** the Microsoft page shows two blocks, Personal and Work · contoso.com; the first row shows its count and last check, and the second block's status line says that a sign-in is needed and offers Sign in again

#### Scenario: Brand summary
- **WHEN** one Microsoft account needs a sign-in and another is importing
- **THEN** the Microsoft item in the Settings list shows the sign-in indicator and the number of accounts needing sign-in

### Requirement: All Settings flows use the reviewed component treatments

Settings and the linked setup, source, model, diagnostic, rule-editing, Content and retention states SHALL follow the frozen design references. The connect block, the account block and the sign-in phases SHALL follow the reference pages of the canvas "Settings · Connection flow and status", which replace the earlier frames of the same surfaces. Each frame that is still in force, and each of the new reference pages, SHALL score at least 95 out of 100 under the per-frame acceptance procedure in design.md. For the six brand compositions, the Compact accounts canvas supersedes earlier frames. Each brand SHALL pass at 1440 and 1040 CSS px with at least 95% similarity for the composition and each critical crop under this change's design procedure. Existing permissions, status details, native handoffs, real progress and recovery actions SHALL remain usable at desktop and compact widths. Icon-only controls SHALL have accessible names, keyboard focus and a touch equivalent.

#### Scenario: Source disclosure and recovery
- **WHEN** the user opens a source, starts a sign-in, encounters a permission error, or chooses to disconnect
- **THEN** the matching reviewed surface shows the actual account, state and allowed actions and the existing flow handles cancel, retry, keep or delete

#### Scenario: Keyboard and touch
- **WHEN** the user inspects an icon with the keyboard or a touch pointer
- **THEN** the same information available on hover is reachable, and dismissal returns focus to the trigger without changing an account

### Requirement: One connect block for every source that signs in through the browser

The Google, Microsoft, Slack, WhatsApp and Apple pages SHALL each show one connect block where the user starts a sign-in. The block SHALL show what a sign-in connects, the connection state and the available action. Before a sign-in, the block SHALL show **Not connected**. For Google and Apple, the block SHALL also name the apps the sign-in connects. The block SHALL offer **What to know** for sign-in alerts, passkeys, terms, limits and the import pause. The action SHALL be reachable by keyboard. The Drive disclosure SHALL remain visible in the Google block before a sign-in starts. The first import window SHALL appear in one row beside the block. iMessage and Obsidian SHALL keep their own connect steps.

#### Scenario: Before connecting

- **WHEN** the user opens the Microsoft page before a sign-in starts
- **THEN** the connect block shows **Not connected**, offers **Connect**, and shows the first import window and **What to know**

#### Scenario: The facts

- **WHEN** the user selects **What to know** on the Apple page
- **THEN** Brief shows the facts about sign-in alerts, passkeys, terms and its source limits in the disclosure

#### Scenario: Google and Drive

- **WHEN** the user opens the Google page before a sign-in starts
- **THEN** the connect block names Gmail, Calendar, Contacts and Drive, and shows the Drive disclosure

### Requirement: The connect block shows each phase of a sign-in

When the user requests a visible browser sign-in, Brief SHALL show the active phase in a takeover that covers the whole Brief window. Brief SHALL use it for **Connect**, **Reconnect**, **Sign in again**, **Try again**, and **Repair sign-ins**. Brief SHALL use the same takeover in Setup and when Teams opens a Microsoft sign-in. The phase SHALL follow the request and browser session. A timer SHALL NOT set the phase.

The takeover SHALL block all other Brief controls and navigation, including keyboard shortcuts. Brief SHALL keep keyboard focus inside the takeover and announce phase changes. Chrome SHALL remain available for the user's sign-in. The takeover SHALL offer **Cancel** while Chrome opens or stays open. After the request ends, Brief SHALL return to the originating screen and show the existing result. It SHALL restore focus to the initiating control if that control is still available. Otherwise, it SHALL move focus to the result or its heading.

#### Scenario: The browser is opening

- **WHEN** the user asks Brief to open Chrome for sign-in
- **THEN** Brief immediately shows **Browser is loading…** and tells the user to sign in in Chrome and then close the Chrome window
- **AND** only the takeover is interactive in Brief

#### Scenario: Reconnect for one account

- **WHEN** the user selects **Sign in again** for a browser account
- **THEN** the same takeover identifies the provider and prevents a second request while the first is active

#### Scenario: Retry a sign-in

- **WHEN** the user selects **Try again** after a failed browser sign-in
- **THEN** the takeover shows **Browser is loading…** while Chrome opens, and Brief shows the new result when the request ends

#### Scenario: The browser is open

- **WHEN** Chrome opens
- **THEN** Brief shows **Finish signing in**, tells the user to sign in to the provider in Chrome, and tells them to close the Chrome window to return to Brief
- **AND** for WhatsApp, Brief tells the user to scan the QR code in Chrome with WhatsApp on their phone

#### Scenario: Repair covers several accounts

- **WHEN** **Repair sign-ins** opens one Chrome window for several accounts
- **THEN** one takeover tells the user to sign in to the accounts they want to repair, follow the instructions in Chrome, and close the Chrome window when finished

#### Scenario: The window closed

- **WHEN** the user closes Chrome and Brief is still checking the sign-in
- **THEN** Brief keeps the takeover in place and shows **Checking your sign-in…**
- **AND** when the check ends, Brief restores the originating screen with the result

#### Scenario: Cancel

- **WHEN** the user selects **Cancel** while Chrome opens or stays open
- **THEN** Brief ends that session without connecting an account and restores the originating screen after cancellation settles

#### Scenario: The browser cannot open

- **WHEN** Brief refuses the sign-in, Chrome is unavailable, or the request settles before a window opens
- **THEN** Brief removes the takeover and shows the existing result on the originating screen

#### Scenario: The session times out or fails

- **WHEN** the browser session times out or the sign-in fails
- **THEN** Brief removes the takeover, shows the existing result, and permits a retry when the result offers one

#### Scenario: An action uses a signed-in account without opening Chrome

- **WHEN** the user selects a signed-in identity from Brief’s existing account list and the action uses that session without opening Chrome
- **THEN** Brief leaves the existing account selection flow available

### Requirement: The connect block states the result of a sign-in
When a sign-in ends, the block SHALL state the result. When an account was connected, the page SHALL show that account's block as connected, and the connect block SHALL return to its first state. When no account was connected, the block SHALL say that the source is not connected and SHALL name the reason in plain words: no account was signed in when the window closed, another account was signed in than the one asked for, the limit of accounts of the provider is reached, the account is connected already, the browser is not installed, another sign-in is in progress, the user cancelled, or the window stayed open past its time limit. The step that failed SHALL be marked as failed. The block SHALL offer "Try again" after a failure that the user can repair. The result SHALL stay until the user starts another sign-in or leaves the page. When several signed-in accounts are found and none is new, the block SHALL offer the list to choose from, as it does today.

#### Scenario: Nobody signed in
- **WHEN** the user closes the browser window without a sign-in
- **THEN** the block says that the source is not connected because no account was signed in when the window closed, marks "You sign in" as failed, and offers "Try again"

#### Scenario: Another account
- **WHEN** the user selected Sign in again for one account and signed in to another
- **THEN** the block says that another account was signed in, and the first account keeps its state

#### Scenario: It worked
- **WHEN** a sign-in connects an account
- **THEN** the account's block shows "Connected" and its apps show their import state

### Requirement: Each account shows its connection and what Brief holds
Each connected or kept account of every source SHALL show 1 block in the same form: the account's name, 1 connection status line, the account's actions, and a unified entry for a single service or one compact line per service for multiple services. The connection status line SHALL say 1 of: checking connection, temporarily unavailable, connected with the time of the last check, confirmed sign-in needed, stopped because Brief needs an update, disconnected with data kept. It SHALL be separate from the import state of the apps. Each app row SHALL say what Brief holds: the count of records in the app's own noun, how far back they reach where the source has a window, and the import state when an import runs. A row whose count is not known yet SHALL say so and SHALL NOT show zero. The action for the status SHALL be on the status line: Sign in again for a needed sign-in, Check again for a stopped account. The borderless account menu SHALL precede the kind selector and contain View imported data and any eligible disconnect or retained-data action. For supported accounts the menu SHALL include a checked item for images and PDFs in Search and Ask. Google Drive SHALL disconnect with its account.

#### Scenario: A connected Google account
- **WHEN** a Google account is connected and Gmail is importing
- **THEN** the block shows "Connected" with the last check, and 4 rows: Gmail with its count so far and its reach, Calendar, Contacts and Drive each with their count

#### Scenario: Sign-in needed
- **WHEN** Microsoft signed the browser session out
- **THEN** the account's status line says that a sign-in is needed and offers "Sign in again", and the Outlook Mail row says how many messages Brief keeps

#### Scenario: A stopped account
- **WHEN** a Slack workspace shows "Brief needs an update"
- **THEN** its status line says that it is stopped and offers "Check again", and its rows say what Brief keeps

#### Scenario: An old warning is being verified
- **WHEN** an enabled account previously marked connected has an older sync authentication warning and awaits its launch check
- **THEN** the account shows Checking connection, stays out of Repair sign-ins and returns to Connected after newer exact-identity confirmation

#### Scenario: Exclude account files from the account menu
- **WHEN** a user clears the file choice in Account actions
- **THEN** Brief excludes that account’s files and preserves the choices of other accounts

### Requirement: Set-aside parts are shown on their app's row
When parts of an app are set aside (source-item-resilience), the app's row SHALL say that the app is connected, how many records Brief holds and how many parts are set aside, and SHALL offer an action that shows them. The list SHALL give for each part its kind, the reason in plain words, when it first failed and when Brief tries it again. It SHALL NOT show a provider identifier or an error code. The connection status line of the account SHALL stay "Connected".

#### Scenario: Two conversations are set aside
- **WHEN** Outlook Mail holds 5,424 messages and 2 conversations are set aside
- **THEN** the Outlook Mail row says "5,424 messages imported. 2 conversations set aside." and offers to show the 2, and the account stays "Connected"

### Requirement: Present manageable accounts

Settings SHALL omit confirmed retired connections. The existing deletion lifecycle SHALL govern their deleted records and evidence. Settings SHALL preserve ambiguous accounts, Messages on this Mac, and Obsidian. Manageable accounts SHALL appear directly as stacked entries. An account-specific link SHALL reach its entry without an expander.

#### Scenario: Deleted local Apple imports

- **WHEN** an account has a confirmed retired local Apple identity
- **THEN** Settings omits it and the deletion markers do not create a manageable account

### Requirement: Describe the current state once

Settings SHALL use friendly account names, source-specific counts, a single connection condition and actionable import progress. A blocked account SHALL NOT offer cancellation of an import. Additional account prompts SHALL identify their purpose.

#### Scenario: A sign-in blocks an import

- **WHEN** an account needs sign-in and has stale running progress
- **THEN** Settings shows the sign-in action and suppresses the running state and Cancel

#### Scenario: Read a retained account

- **WHEN** a stopped account retains imported records
- **THEN** each app row identifies the retained quantity with its source noun and “kept”

#### Scenario: Read source controls and coverage

- **WHEN** a person inspects the source Settings
- **THEN** the import-window controls show abbreviated months, minute ages use “min”, and a coverage detail starts with “Back to”
- **AND** the applicable rows use “iCloud Mail”, “Chats” and “cards”, the iCloud Mail More menu offers Disconnect, and “What to know” uses the ink color

### Requirement: Show connection progress separately from service sync

Settings SHALL show a shared progress summary, a status for each enabled account and separate access and sync details for each service. Settings SHALL distinguish current evidence from earlier successful checks. Settings SHALL offer **Check all connections** and **Check now** for an eligible unresolved account.

#### Scenario: Compact connection summary
- **WHEN** the user views the connection count in Settings or Inbox
- **THEN** Brief shows a refresh icon beside the count without a permanent explanation or a separate text button
- **AND** pointer hover or keyboard focus shows what Check all connections does and the applicable retry timing

#### Scenario: The first snapshot contains a retryable import error
- **WHEN** Brief starts verification with an older transient import error
- **THEN** the navigation and account show “Checking connection” and the summary counts each enabled identity once
- **AND** the service retains the last successful sync and any delay without an “Import stopped” alarm

#### Scenario: The connection check is inconclusive
- **WHEN** Brief schedules a silent retry
- **THEN** Settings shows the remaining time, explains automatic retry and offers “Check now” when allowed
- **AND** the account stays out of Repair sign-ins until Brief confirms sign-out

#### Scenario: A confirmed problem needs action
- **WHEN** Brief confirms a sign-out, denied permission or adapter stop during a batch
- **THEN** Settings immediately shows the affected account or service and its existing recovery action even while others check
- **AND** other accounts continue and imported records remain available

#### Scenario: The user checks all accounts
- **WHEN** the user selects “Check all connections”
- **THEN** Settings shows progress, joins current checks and keeps existing confirmed blockers visible
- **AND** it shows “All accounts connected” only after all enabled connections have current evidence and separately names any pending or delayed services

#### Scenario: The status read fails
- **WHEN** Settings cannot get a fresh snapshot
- **THEN** it labels previous results as stale or shows status unavailable and does not claim current success or sign-out
