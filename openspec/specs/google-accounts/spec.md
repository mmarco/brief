# Google Accounts Specification

## Purpose

Lets one person connect several Google accounts, for example a personal and
a work account, and import Gmail, Google Calendar and Google Contacts from
each of them side by side. Each account has its own credential, state and
Disconnect, and every connected address is recognized as the user's own.

## Requirements

### Requirement: Google accounts import side by side
Brief SHALL hold any number of Google accounts at once. A Google account SHALL be identified by the address Google verified at sign-in, trimmed and lowercased, without collapsing dots or plus tags. It SHALL own its Gmail, Google Calendar, Google Contacts and optional Google Drive source accounts, which are keyed by that address. Signing in to, reconnecting or disconnecting one Google account MUST NOT enable, disable, fence, reset or change the generation of another Google account's sources. Each Google account's sources SHALL import, run scheduled checks, report progress and fail independently. A failure, cancel, scope gap or revoked credential in one account SHALL leave every other account's state and data unchanged.

#### Scenario: Second account keeps the first one running
- **WHEN** a user with Gmail, Google Calendar and Google Contacts connected for `me@gmail.com` adds `me@work.com` and grants all three scopes
- **THEN** both accounts' three default sources are enabled and each imports its own records, and `me@gmail.com` keeps its enabled state, generation, checkpoints and records throughout

#### Scenario: One account fails
- **WHEN** a scheduled Gmail check for `me@work.com` fails with a provider error while `me@gmail.com` is healthy
- **THEN** only the `me@work.com` Gmail account reports the failure and its retry state, and `me@gmail.com` keeps its schedule and freshness

#### Scenario: Same message ID in two accounts
- **WHEN** two Google accounts report the same Gmail message ID, calendar event ID or People resource name
- **THEN** each account holds its own record with its own identity, and neither update touches the other

### Requirement: Adding a Google account
The Google page in Settings SHALL offer "Add Google account", whether or not a Google account is already connected. The sign-in SHALL show Google's account chooser, so the user can choose an account other than the one the browser is signed in to. Every Google consent, for a new account or a held one, SHALL request the read-only Gmail, Calendar, Contacts and Drive scopes, Gmail's compose and star-sync (gmail.modify) scopes and the minimal identity scopes in one flow; the user MAY decline any of them on Google's screen. No consent SHALL request incremental inclusion of previously granted scopes. Brief SHALL verify the chosen account before storing anything.

- **A new account.** When the verified address is not a Google account Brief holds, Brief SHALL store a credential for it and enable each source whose scope was granted. Each enabled source SHALL start its own import. A source whose scope was not granted SHALL show, for that account, that access was not granted.
- **An account Brief already holds.** When the verified address is already held, Brief SHALL treat the sign-in as a reconnect of that account and never as a second account. It SHALL replace that account's stored credential only if the new grant keeps every protected read or compose permission the stored one had. A withheld star-sync permission SHALL remain a reported permission gap rather than rejecting an otherwise acceptable credential. Otherwise it SHALL keep the stored credential and report the lost access, naming each service Google did not grant. In both cases it SHALL enable that account's sources whose scope is granted.
- **One sign-in at a time.** While a Google sign-in is waiting for the browser, another sign-in request SHALL be refused with a message that a sign-in is in progress. Imports and checks of connected accounts SHALL continue.
- **Declined or cancelled.** Declining every scope, cancelling, or letting the sign-in time out SHALL store nothing, SHALL revoke any grant Google returned as far as it can, and SHALL leave every held account unchanged.

#### Scenario: Choosing a different account
- **WHEN** the browser is signed in to `me@gmail.com`, which Brief already holds, and the user chooses Add Google account and picks `me@work.com` in the chooser
- **THEN** Brief stores a second credential for `me@work.com` and enables its granted sources, and `me@gmail.com` is unchanged

#### Scenario: Picking an account Brief already holds
- **WHEN** the user chooses Add Google account and picks `me@gmail.com` again
- **THEN** no second account appears, `me@gmail.com` keeps its records, identities and checkpoints, and its granted sources are enabled

#### Scenario: Add while a sign-in is pending
- **WHEN** the user starts Add Google account while another Google sign-in is still waiting for the browser
- **THEN** the second request is refused and says a sign-in is in progress, and running imports continue

#### Scenario: Partial grant for a new account
- **WHEN** the user adds `me@work.com` and grants Gmail and Calendar but not Contacts or Drive
- **THEN** its Gmail and Google Calendar import, the Google Contacts and Google Drive rows list `me@work.com` as access not granted, and the `me@work.com` block offers Grant access to all

#### Scenario: Reconnecting an account that holds Drive
- **WHEN** `me@gmail.com`'s stored credential holds Drive, and the user reconnects it
- **THEN** Google is asked for every service, Drive included, and a grant that keeps Drive replaces the credential

#### Scenario: Not configured or no encrypted storage
- **WHEN** the Google OAuth client is not configured, or the Mac's encrypted storage is unavailable
- **THEN** Add Google account reports that reason, opens no browser, and changes no held account

#### Scenario: Sign-in includes sending
- **WHEN** the user adds `me@work.com` and approves every permission
- **THEN** the stored credential holds Gmail read and Gmail compose, Gmail imports, and `me@work.com` is allowed to send

#### Scenario: Reconnect that withholds compose
- **WHEN** `me@gmail.com`'s stored credential holds compose and a reconnect returns a grant without it
- **THEN** the stored credential is kept and the lost access names Gmail sending, as for any other lost service

#### Scenario: Sign-in includes star sync
- **WHEN** the user adds a Google account and approves every requested permission
- **THEN** the account can sync explicitly chosen Gmail message stars without a separate Allow star sync step

#### Scenario: Star permission withheld
- **WHEN** a verified Google consent grants Gmail reading but withholds star sync
- **THEN** Gmail reading is available, stars requiring that permission stay local with Not synced, and the account offers Grant access to all

### Requirement: Per-account credentials
Each Google account's credential SHALL be stored separately, only through the operating system's encrypted storage. A source operation SHALL use only the credential of the Google account that owns it. It MUST NOT use another account's credential, including when its own is missing. A missing credential SHALL block that account with reconnect-needed.

- **Adding a scope.** Adding a missing scope for a held account SHALL ask Google for that same account. If the consent returns a different account, Brief SHALL reject it, revoke the new grant as far as it can, and leave every held credential unchanged.
- **Refreshes.** A token refreshed during an operation SHALL be stored only as the credential of the operation's own Google account. It SHALL be stored only while that source account is enabled at the operation's generation and that account's stored credential is still the one the refresh began from.
- **Removal.** Disconnecting or revoking one account SHALL remove only that account's credential.

#### Scenario: Adding Calendar for the second account
- **WHEN** `me@work.com` lacks the Calendar scope, and the user chooses Add Google Calendar on that account's row and grants it for `me@work.com`
- **THEN** only `me@work.com`'s credential gains the scope and its Google Calendar starts importing, while `me@gmail.com` is untouched

#### Scenario: Wrong account while adding a scope
- **WHEN** the consent for adding Calendar to `me@work.com` returns `me@gmail.com`
- **THEN** Brief says a different account was chosen, keeps both stored credentials as they were, and enables nothing

#### Scenario: Refresh after the other account disconnects
- **WHEN** `me@gmail.com` is disconnected while a `me@work.com` operation is refreshing its token
- **THEN** the refreshed token is stored for `me@work.com`, and nothing is written for `me@gmail.com`

#### Scenario: Late refresh after its own account disconnects
- **WHEN** an operation of `me@work.com` finishes a token refresh after `me@work.com` was disconnected
- **THEN** the refreshed token is discarded and cannot recreate that account's credential

### Requirement: Per-account revocation
When Google rejects a Google account's refresh credential as revoked or expired, Brief SHALL disable that account's Gmail, Google Calendar and Google Contacts accounts and remove that account's credential. It SHALL show reconnect-needed for that account on each of the three rows, and it MUST NOT retry. Committed records SHALL stay, and nothing SHALL be inferred deleted. Every other Google account SHALL keep its credential, enabled state and imports.

#### Scenario: One account's consent expires
- **WHEN** `me@work.com`'s refresh token expires during a scheduled Google Calendar check
- **THEN** `me@work.com` shows reconnect needed on the Gmail, Google Calendar and Google Contacts rows, and its records stay browsable
- **AND** `me@gmail.com` keeps importing, and its next scheduled checks run normally

#### Scenario: Reconnecting the revoked account
- **WHEN** the user reconnects `me@work.com` after its revocation
- **THEN** consent asks for `me@work.com`, and its existing records keep their identities and update idempotently

### Requirement: Per-account rows and actions in Settings
Each Google account's block SHALL list the Gmail, Google Calendar, Google Contacts and Google Drive apps of that account, for every Google account Brief holds except accounts whose deletion has completed. Each entry SHALL name its record count and show one state: connected, importing, interrupted, access granted not imported, access not granted, reconnect needed, sync paused, disconnected with data kept, or cleanup pending. Each entry SHALL offer only the actions that its state allows:

| State | Actions |
| --- | --- |
| connected, importing, interrupted | Cancel (while a run is in flight), Reimport |
| access not granted, reconnect needed | none on the entry; the account's Grant access to all |
| access granted not imported, sync paused | Connect (starts or resumes that app for that account) |
| disconnected with data kept | Reimport, delete imported data |
| cleanup pending | Retry |

While any app of an account is in access not granted or reconnect needed, Gmail star sync is not granted, or the account requires the one-time bundled permission review, the account's block SHALL offer one Grant access to all action. It SHALL open one Google consent for that account (with that account as the login hint) asking for every service and Gmail star sync. A review-pending account SHALL open consent even when it already holds every requested scope. After that consent, Brief SHALL enable every service Google granted for that account, including one a revoked credential or the user stopped, and SHALL report on its entry the service the action was sent through when Google withheld it. A connected account's block SHALL also offer Disconnect account.

An account whose Gmail is connected SHALL show on its Gmail entry whether sending is allowed. When the credential lacks the compose grant, the entry SHALL say sending is not enabled and offer Enable sending, which opens one Google consent for that account asking for every service; the entry's state and its other actions SHALL be unchanged.

Freshness and indexing state SHALL be shown per account, so one account being current does not hide that another is still indexing, stale, or unavailable. Content and Inbox SHALL list each Google account as its own source account. Today SHALL include every connected Google Calendar account, labeled by account. Search and Ask SHALL cover every Google account's eligible records. A record SHALL never be shown under another account.

The Gmail entry SHALL keep showing whether star sync is allowed. Google account blocks SHALL NOT offer a separate Allow star sync action. An account with retained data but no credential SHALL continue using its existing disconnected/reconnect actions; permission review SHALL NOT reconnect it automatically.

#### Scenario: Two accounts on the Gmail row
- **WHEN** `me@gmail.com` is connected and `me@work.com` is still on its first import
- **THEN** Gmail lists `me@gmail.com` as connected with its count and `me@work.com` as importing with a Cancel action, each with its own freshness

#### Scenario: Cancel one account's import
- **WHEN** the user cancels `me@work.com`'s Gmail import
- **THEN** only that Gmail account stops and shows sync paused, its committed messages stay browsable, it does not resume at the next launch until the user connects it, and `me@gmail.com` keeps importing

#### Scenario: One grant for every service
- **WHEN** `me@work.com` has Gmail connected, Google Calendar stopped, and Contacts and Drive not granted, and the user chooses Grant access to all and approves every service
- **THEN** one Google consent opens for `me@work.com`, its Google Calendar, Contacts and Drive start importing, and Gmail keeps running

#### Scenario: Content and Today with two accounts
- **WHEN** both accounts have imported mail and calendar events
- **THEN** Content and Inbox offer each Gmail and Google Calendar account separately, and Today shows events from both calendars, each labeled with its account

#### Scenario: Enable sending on an older account
- **WHEN** `me@gmail.com` holds read-only Gmail and the user chooses Enable sending on its Gmail entry and approves every service
- **THEN** one Google consent opens for `me@gmail.com`, its credential gains compose, the entry shows sending allowed, and its import keeps running



#### Scenario: Only star permission is missing
- **WHEN** all four Google sources are connected and only Gmail star sync is missing
- **THEN** the account offers one Grant access to all action, its Gmail entry shows Star sync not allowed, and no separate Allow star sync button appears

#### Scenario: All permissions held but review is pending
- **WHEN** an existing Google account holds every requested scope but has not completed the new bundled permission review
- **THEN** Grant access to all opens the Google consent screen for that account rather than returning without asking

### Requirement: Existing single-account profiles upgrade in place
On the first launch of this version, the Google credential an existing profile holds SHALL become the credential of the Google account it belongs to, without asking Google for consent again. That account's enabled sources SHALL resume as before, with the same identities, checkpoints and Gmail import window. When the owning account cannot be determined without asking Google, because no Google source account is enabled, Brief SHALL keep the credential unassigned and resume nothing. At the next Google sign-in or Connect, Brief SHALL verify the credential's account with Google and assign it before asking for consent. If Google reports it revoked, Brief SHALL remove it. An older build MUST NOT open the upgraded profile.

#### Scenario: Connected Gmail user upgrades
- **WHEN** a profile with `me@gmail.com` connected for Gmail and Google Calendar launches this version
- **THEN** both resume without a sign-in, keep every record and checkpoint, and Settings lists `me@gmail.com` on each row with Add Google account available

#### Scenario: Paused profile upgrades
- **WHEN** a profile whose Gmail import was cancelled, with its credential still stored, launches this version
- **THEN** nothing resumes, and the next Connect or Add Google account assigns the stored credential to its verified account before deciding whether consent is needed

#### Scenario: Older build after upgrade
- **WHEN** a build older than this version is launched on the upgraded profile
- **THEN** a build that checks the profile version refuses to open it before any write

### Requirement: Gmail import window per account
The Gmail import window chosen at Connect (3, 6, 12 or 24 months) SHALL apply to the Google account being connected. That account SHALL keep using the window for its first import and later checks. Choosing a different window when connecting another account MUST NOT change an existing account's window. An upgraded profile's account SHALL keep the window it already had.

#### Scenario: Different windows per account
- **WHEN** `me@gmail.com` was connected with 24 months and the user adds `me@work.com` with 3 months
- **THEN** `me@work.com` imports 3 months of mail, and `me@gmail.com`'s later checks still cover 24 months

### Requirement: The user's own Google addresses are not counterparts
The address of every Google account Brief holds, connected or with data kept, SHALL count as the user's own address wherever a record is classified. It SHALL count for Gmail, Google Calendar, Apple Calendar and Apple Mail, whichever account imported the record. An own address SHALL be left out of the counterparts that decide a record's context. The own address of an Apple Mail account Brief holds (see `source-storage`), connected or with data kept, SHALL also count as the user's own address and SHALL be left out of the counterparts in the same way; its domain SHALL NOT count as a work domain, because an iCloud custom domain is the user's own personal domain. The domain of any own Google address that is not a consumer mail domain SHALL count as a work domain. The declared `BRIEF_WORK_DOMAINS` SHALL continue to apply. Classification SHALL stay local and deterministic, with no LLM call or network request. Brief SHALL NOT fetch or rewrite stored records only to reclassify them. A record keeps its stored context until its source delivers it again. A record delivered after the set of own addresses changed SHALL be stored with its new context, and a changed context counts as a change. Nothing SHALL route on context.

#### Scenario: Mail between the user's own accounts
- **WHEN** Gmail for `me@gmail.com` imports a message from `me@work.com` to `me@gmail.com` with no other party, while both accounts are held
- **THEN** it is classified ambiguous, because it has no counterparts

#### Scenario: Colleague writes to the personal account
- **WHEN** `me@work.com` (a non-consumer domain) is held, and `me@gmail.com` receives mail from `colleague@work.com` only
- **THEN** it is classified work

#### Scenario: Friend writes to the personal account
- **WHEN** `me@gmail.com` receives mail from `friend@gmail.com` only
- **THEN** it is classified personal, exactly as before this change

#### Scenario: Mixed recipients
- **WHEN** a message's counterparts are `friend@gmail.com` and `vendor@example.org`, and neither domain is declared or owned
- **THEN** it is classified ambiguous, exactly as before this change

#### Scenario: Stored records are not refetched
- **WHEN** a second Google account is added after messages from it were already stored in the first account
- **THEN** Brief makes no provider request to reclassify them, and those messages keep their stored context until the source delivers them again

#### Scenario: Re-delivered record picks up the new context
- **WHEN** Apple Calendar's next scheduled walk delivers an unchanged occurrence whose only counterpart is the newly added own address
- **THEN** the occurrence is stored as a new revision classified ambiguous, and a later identical delivery creates no further revision

#### Scenario: Apple Mail own address on a custom domain
- **WHEN** an Apple Mail account's own address is `me@own-domain.example`, and Gmail receives mail from `me@own-domain.example` and `friend@gmail.com` only
- **THEN** `me@own-domain.example` is not a counterpart and the message is classified personal; mail from `someone@own-domain.example` alone is not classified work by that domain

### Requirement: Drive grant stays account-scoped
A Drive grant SHALL come from the one Google consent of a verified Google account and SHALL be tied to that account; a different account returned by consent SHALL be rejected without replacing credentials or changing sources. Existing grants SHALL survive a credential replacement only when the new grant retains every prior scope. Drive access failure SHALL not affect sibling sources or another Google account.

#### Scenario: Wrong account in Drive consent
- **WHEN** a user grants access for one Google address but Google returns a different verified address
- **THEN** Brief rejects that grant and leaves both accounts and credentials unchanged

#### Scenario: Existing Gmail user upgrades
- **WHEN** an existing Google account profile upgrades without a Drive grant
- **THEN** its existing sources continue, Drive shows access not granted, and Drive stays unconnected until the user grants access to all and approves Drive

### Requirement: Existing accounts review bundled permissions once
Every existing saved Google credential SHALL require one interactive review of the bundled permissions after this change. Brief SHALL preserve accounts, credentials, source state, records and checkpoints while review is pending. It SHALL open consent only from a user action, remember an accepted review per account across refreshes and restarts, and keep the review pending after a failed or cancelled attempt.

#### Scenario: First launch with older credentials
- **WHEN** Brief launches with existing saved Google credentials, including one that already has star sync
- **THEN** each such account requires review and offers Grant access to all, no browser opens automatically, and its previously authorized reads continue with existing data and checkpoints

#### Scenario: Review persists after completion
- **WHEN** an account completes verified bundled consent, keeps its previously held protected permissions, and Brief refreshes its token and relaunches
- **THEN** that account no longer requires the one-time review, while any other account that has not completed it still does

#### Scenario: Cancelled, unavailable or wrong-account review
- **WHEN** consent is cancelled, times out, is unavailable, returns a different account, or cannot be accepted under credential protection rules
- **THEN** the original account's review stays pending, its stored credential and data are preserved, and the account can try Grant access to all again

#### Scenario: Partial consent completes review but not every grant
- **WHEN** the user completes verified bundled consent that preserves protected existing permissions but withholds star sync
- **THEN** the one-time review is complete, the account still offers Grant access to all for the missing permission, and Gmail stars without permission remain Not synced

#### Scenario: Legacy credential adoption and refresh
- **WHEN** Brief adopts a legacy credential or refreshes one without a completed bundled permission review
- **THEN** neither operation completes the review or removes the account's Grant access to all action

#### Scenario: Disconnected account stays disconnected
- **WHEN** an account with retained records and no credential is present during upgrade
- **THEN** it stays disconnected, its records remain available, and its next explicit reconnect requests the full bundled permissions
