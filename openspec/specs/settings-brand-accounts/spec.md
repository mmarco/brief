# settings-brand-accounts Specification

## Purpose
Organises Settings the way people hold their accounts: by brand, then by each account Brief knows for that brand, then by the apps Brief reads from that account. Every source state and action stays reachable and truthful.

## Requirements

### Requirement: Settings lists Brief pages and brands
Desktop Settings SHALL open Preferences beside the index. The first destinations SHALL be Preferences and Search and Assistant. **People and priorities** SHALL group People and Priority rules. **Accounts & sources** SHALL contain Apple (macOS only), Google, Microsoft, WhatsApp, Obsidian and Slack, in that order. A separate **Browse imported content** link SHALL sit at the bottom of the index, reachable by keyboard and touch. Each destination SHALL have visible selection and keyboard focus.

The index SHALL show the connection state for every known account while Preferences is open, without a hover, brand selection or disclosure to reveal the indicators. Each source without an account SHALL retain a source-level indicator. The most urgent condition of each account or device grouping SHALL win in this order: failure, macOS permission, reconnect, admin approval, retention, importing, then connected or disconnected. The detailed state and count SHALL remain available on the source page. Failed reads SHALL NOT appear connected. Shape SHALL distinguish states independently of color. A short actionable error SHALL appear beside its affected account. Routine state wording SHALL be available on hover, keyboard focus and touch.

The address SHALL identify a chosen section. Existing addresses, Back, Forward and reload SHALL retain their destinations. Unknown sections SHALL open Preferences. At 700 CSS px wide and below, bare `/settings` SHALL show the index alone and an explicit section SHALL show its own page with a return to the index.

#### Scenario: Open a brand and reload
- **WHEN** the user opens Settings, chooses Google and reloads the window
- **THEN** the Google page is shown again, and Back returns to the page shown before

#### Scenario: Most urgent state in the summary
- **WHEN** Apple has three connected accounts and Calendars access is not granted
- **THEN** the Apple entry shows a permission indicator and names the calendar access needed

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
- **THEN** Preferences stays open and the index shows a distinct status for each account, with error text on the second account alone
- **AND** focusing its indicator identifies the account and affected app, and choosing the account opens its block without starting an operation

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
- a compact, accurate disclosure of supported reads, writes and their grants, including each provider's explicit user actions;
- one footer add action, when supported, after all account rows, per-source settings and the import window for the next addition;
- one block per account Brief knows for the brand, each shown once.

An account block SHALL put Work / Personal / Both directly beneath its identity with a 4 CSS px gap and no intervening row. Its View imported data action SHALL open Content with that exact account active. These controls SHALL stay with the account on narrow screens. An account block SHALL name the account the way its brand does and SHALL list one app row per source that account offers. An app row SHALL show exactly one state of that source for that account, with its record count and last check where the source reports them, and SHALL offer only the actions that state allows.
- The app row SHALL show, below the state, its file-copy progress and Search or Contact projection progress, where the source has them. A brand whose sources take an import window SHALL offer it for the next account it adds.
- A failure SHALL be shown on its app row with what failed and how to recover.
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

- **WHEN** a Google account permits sending Gmail drafts and has no permission for star sync
- **THEN** the page identifies the granted draft/send operation and presents star sync as a separate opt-in

#### Scenario: Provider writes stay explicit

- **WHEN** the user opens a brand
- **THEN** its disclosure matches the grants and operations that provider supports, including Gmail sending and star sync, Outlook sending and flag sync, and supported WhatsApp and Slack messaging actions
- **AND** opening the page performs no provider write

#### Scenario: Add after accounts

- **WHEN** a brand has several accounts and source settings for the next connection
- **THEN** its single add action follows those settings and the final account in DOM and visual order, including after scrolling on compact screens
- **AND** an empty brand with an available add flow keeps the footer reachable and each account's repair actions remain with that account

### Requirement: The Apple page reflects this Mac
On macOS the Apple page SHALL show the following blocks in order.

1. **Accounts** — each known Mail, Notes or Calendar identity and each actual device-scoped Messages or Contacts account with stored identity. Each account SHALL have its own kind selector and View imported data action. Its offered actions SHALL remain source-specific: connect or disconnect a calendar account, disconnect a Mail or Notes account, or delete retained data when permitted.
2. **macOS permissions** — Full Disk Access (Mail, Notes and Messages), Contacts and Calendars with current granted, denied, not-yet-asked or calendar write-only state and the corresponding System Settings action.
3. **This Mac** — Mail, Notes, Calendar, Messages and Contacts, with the app's state and allowed connect, reimport and disconnect actions. Connecting an app with an import window SHALL offer it.
4. A footer SHALL direct the user to System Settings › Internet Accounts. Apple SHALL NOT offer an in-app add-account action.

Apple accounts from different apps SHALL be shown in one block only when they share an exact stored identifier, never because their names are similar.

#### Scenario: Full Disk Access denied
- **WHEN** Full Disk Access is not granted and Mail, Notes and Messages are not connected
- **THEN** the macOS access block says Full Disk Access is needed and offers to open its System Settings pane, and connecting Mail follows the existing Full Disk Access explanation instead of failing silently

#### Scenario: Calendars write-only access
- **WHEN** macOS grants Brief only write access to calendars
- **THEN** the Calendars row says full access is needed, and calendar accounts are not shown as connected with zero events

#### Scenario: Same account name in two apps
- **WHEN** Apple Mail and Apple Calendar each report an account named "iCloud" and Brief stores no shared identifier for them
- **THEN** each appears as its own account block

#### Scenario: No Apple acquisition page on Windows

- **WHEN** Brief runs on Windows
- **THEN** the Apple acquisition page and its permission actions are absent, and direct unsupported source requests are refused by main before any native effect

### Requirement: WhatsApp and Obsidian pages
The WhatsApp page SHALL offer "Link a number" in the footer and the import window for new links. It SHALL state that Brief links through an unofficial client and sends only through an explicit supported action. It SHALL show one account block per linked number, each with its Messages app row (history coverage and media download state) and the Link again or Disconnect actions its state allows. The Obsidian page SHALL offer "Add vault" in the footer and SHALL show one account block per vault. Each vault block SHALL show the folder's name and path, the vault's Work, Personal or Both classification (Both maps to its stored Mixed context), its Notes app row, and the Reimport or Disconnect actions its state allows. Changing the context SHALL relabel the vault's notes as it does today.

#### Scenario: WhatsApp link revoked
- **WHEN** WhatsApp revoked one number's linked device
- **THEN** that number's block says it must be linked again and offers Link again, and the other numbers keep importing

#### Scenario: Vault folder missing
- **WHEN** a connected vault's folder is missing or on an ejected disk
- **THEN** its block says the vault is unavailable, keeps its retained notes browsable in Content, and starts no import

### Requirement: Brief pages keep their settings
Preferences SHALL hold Appearance (Light, Dark or System), the guided setup entry and the running product version. Search and Assistant SHALL have two tabs in order: Search (default) and AI provider. People SHALL expose its existing group-suggestion consent, backend disclosure and instructions. Priority rules SHALL open the existing People editor. AI provider SHALL hold, in this order: the provider, its key control and its data disclosure; an Ask section with the Ask model, the reasoning effort when the provider offers one, the local model status for Bonsai and the editable Ask instructions; an Inbox priority matching section with the matching switch, the decision model and its background data disclosure. Search SHALL hold semantic search (the embedding model, its download and its state) and a link to the debug page. A link to the former Ask tab or Inbox priority matching tab SHALL open the AI provider tab. Moving these settings SHALL NOT change their saved values, their defaults or when anything is downloaded or requested.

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
- "Add Microsoft account" in the footer when sign-in is available;
- the import window (3, 6, 12 or 24 months) for the next Outlook Mail it connects;
- one line saying that Brief reads Outlook Mail and identifies its separately authorized sending and flag actions.

**Account blocks:**
- Each Microsoft account Brief holds, connected or with data kept, SHALL have one block naming its sign-in address.
- The block SHALL show "Personal" for a personal Microsoft account, or "Work" with the organization's domain for a work or school account. This tenant detail SHALL remain separate from the editable account classification.
- An account block SHALL list one app row per Microsoft source Brief supports. In this release that is Outlook Mail only; sources Brief does not support SHALL be absent, not shown as placeholders.

**App row:** the Outlook Mail row SHALL show the source's consent state (microsoft-accounts) together with its import state, and only the actions that state allows:

| State | Actions |
|---|---|
| Granted | the usual import, file and projection progress, Reimport and Disconnect |
| Needs admin approval | the one-line explanation, Copy approval link, Try again, and Disconnect when the account holds data |
| Reconnect needed | Reconnect and Disconnect |
| Permission missing | Connect |

**Without a configured Microsoft client** the page SHALL say that Microsoft sign-in is unavailable in this build and offer no add action, while still showing retained accounts with Disconnect and Delete.

#### Scenario: Two accounts, one needing approval
- **WHEN** `me@outlook.com` imports Outlook Mail and `me@contoso.com` needs admin approval for mail
- **THEN** the Microsoft page shows two blocks, Personal and Work · contoso.com; the first row shows its count and last check, and the second shows the approval explanation with Copy approval link and Try again

#### Scenario: Brand summary
- **WHEN** one Microsoft account needs reconnect and another is importing
- **THEN** the Microsoft item in the Settings list shows the reconnect indicator and the affected account

### Requirement: All Settings flows use the reviewed component treatments

Settings and the linked setup, source, model, diagnostic, rule-editing, Content and retention states SHALL follow the frozen design references. Each of the 45 frames SHALL score at least 95 out of 100 under the per-frame acceptance procedure in design.md. Existing permissions, status details, native handoffs, real progress and recovery actions SHALL remain usable at desktop and compact widths. Icon-only controls SHALL have accessible names, keyboard focus and a touch equivalent.

#### Scenario: Source disclosure and recovery

- **WHEN** the user opens a source, starts an authorized setup flow, encounters a permission error, or chooses to disconnect
- **THEN** the matching reviewed surface shows the actual account, state and allowed actions and the existing flow handles cancel, retry, keep or delete

#### Scenario: Keyboard and touch

- **WHEN** the user inspects an icon with the keyboard or a touch pointer
- **THEN** the same information available on hover is reachable, and dismissal returns focus to the trigger without changing an account
