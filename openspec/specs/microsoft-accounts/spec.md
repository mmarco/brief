# microsoft-accounts Specification

## Purpose

Brief uses the Microsoft browser session to connect personal and work accounts. Each source keeps separate selections, progress and status.

## Requirements

### Requirement: Several Microsoft accounts, identified by address and tenant
Brief SHALL hold any number of Microsoft accounts at once, personal accounts (such as outlook.com, hotmail.com or live.com) and work or school accounts side by side. All Microsoft accounts SHALL share the one Brief-owned browser profile through Microsoft's own account switching.

**Identity:**
- A Microsoft account SHALL be identified by the sign-in address that the signed-in page shows, trimmed and lowercased, together with the directory (tenant) that the page reports for that sign-in.
- The same address in two directories SHALL be two accounts.
- The same address and directory signed in again through Reconnect SHALL be the same account.
- Plus tags, dots and letter case variants beyond lowercasing SHALL NOT be collapsed.
- An account's identity SHALL stay the same across reconnects. Its records, settings and import window SHALL belong to that identity.
- Brief SHALL learn which Microsoft accounts it holds from its own database, never from the sessions in the browser profile.

#### Scenario: Personal and work accounts side by side
- **WHEN** the user adds `me@outlook.com` and then `me@contoso.com`
- **THEN** Brief holds two Microsoft accounts, one shown as Personal and one as Work with the tenant's domain, and each imports Outlook Mail on its own

#### Scenario: Same address, two directories
- **WHEN** an address exists both as a personal Microsoft account and as a work account and the user adds both
- **THEN** Brief holds two accounts with separate sessions in Microsoft's account switching and separate records, and Disconnect of one leaves the other unchanged

#### Scenario: Signing in again
- **WHEN** the user selects Connect in the Microsoft connect block and signs in to an account Brief already holds
- **THEN** Brief refuses the sign-in, says that the account is already connected, and does not create a second account

### Requirement: Microsoft sign-in runs on Microsoft's own page
The Connect action in the "Connect a Microsoft account" block SHALL open Microsoft's own sign-in page in the visible browser window that browser-session-sources defines, in the one Brief-owned browser profile, through Microsoft's own add-account or account-switching page. Brief SHALL NOT show its own password field, read another application's tokens or reuse another application's identity.

**Completing sign-in:**
- One visible session SHALL run at a time, as browser-session-sources defines. A repair session can hold several Microsoft accounts, each in its own tab. A Microsoft sign-in started while a visible session is open SHALL be refused with a message.
- When Microsoft or the user's organization refuses the sign-in, Brief SHALL NOT try another way to sign in.

**Closing the window, a failure and a refused sign-in** SHALL each leave every account and source state unchanged.

#### Scenario: Cancel in the browser
- **WHEN** the user selects Connect in the Microsoft connect block and closes the sign-in window without signing in
- **THEN** Brief holds the same accounts as before and shows no error on any other account

#### Scenario: Wrong account on reconnect
- **WHEN** the user reconnects `me@contoso.com` and signs in to `other@contoso.com` instead
- **THEN** Brief refuses the result, does not use the `other@contoso.com` session, and keeps `me@contoso.com` in its previous state

#### Scenario: Organization refuses the sign-in
- **WHEN** a work organization does not allow the sign-in, and Microsoft shows that refusal in the window
- **THEN** no account is added, and Brief makes no other attempt to sign in

#### Scenario: Second sign-in while one is open
- **WHEN** a Microsoft sign-in window is open and the user starts another
- **THEN** the second is refused with a message and the first continues

### Requirement: Microsoft addresses are the user's own
The sign-in address of every Microsoft account Brief holds, connected or with data kept, SHALL count as the user's own address wherever a record is classified, under contact-consolidation's self rule. So SHALL the account's primary mail address and other addresses Microsoft reports for it at sign-in or check. As with Google accounts, a non-consumer domain of these addresses SHALL count as a work domain when Brief classifies a record's context. A consumer domain such as outlook.com SHALL NOT. Deleting the account's data SHALL stop them counting as own addresses.

#### Scenario: Work address is self
- **WHEN** Gmail holds a message from `me@contoso.com` and the user adds `me@contoso.com` as a Microsoft account
- **THEN** after re-derivation that party is the user on the Gmail message, and no Contact is created for it

#### Scenario: Work domain from a work account
- **WHEN** `me@contoso.com` is a Microsoft account Brief holds, and an Outlook message's only counterpart is `ana@contoso.com`
- **THEN** the message's context is work

### Requirement: Each Microsoft source reports one connection state
For each Microsoft account, each source SHALL report exactly one of these states, and Settings SHALL show it on that account's app row:
- **Connected**: the account's session is usable and Brief can import.
- **Sign-in needed**: Microsoft signed the account out, refused a call for authentication or showed a challenge that needs a person.
- **Sign in again**: the account was connected before browser sign-in and has not signed in since the upgrade.
- **Brief needs an update**: the Outlook page no longer has the form that Brief expects.

A source that is not Connected SHALL NOT be checked automatically, SHALL keep its imported records and SHALL offer only the actions its state allows. "Sign-in needed" and "Sign in again" SHALL offer Reconnect for that account only. "Brief needs an update" SHALL offer no import action. Outlook Mail reading and writing SHALL use the same state.

#### Scenario: States do not delete
- **WHEN** an account that imported mail moves to "Sign-in needed"
- **THEN** its Outlook Mail records stay in Content, Search and Contacts until the user reconnects or disconnects

#### Scenario: One account needs an update
- **WHEN** the Outlook page of `me@contoso.com` no longer has the expected form
- **THEN** its Outlook Mail row reads "Brief needs an update" with no import action, and `me@outlook.com` keeps importing

### Requirement: Outlook Mail and Teams share one Microsoft account

Brief SHALL offer separate Outlook Mail and Teams controls under one Microsoft account. Each source SHALL require explicit selection. Brief SHALL reuse the Microsoft browser session and verify the active account before each operation. Teams SHALL require matching work tenant evidence. Brief SHALL isolate source-specific failures and preserve the session while another Microsoft source needs it.

#### Scenario: Existing Outlook user connects Teams
- **WHEN** the user selects Connect for Teams and the page proves the same identity and tenant
- **THEN** Brief starts Teams under the existing account and preserves the Outlook import window and status

#### Scenario: Teams opens another organization
- **WHEN** the address matches but the organization differs or cannot be verified
- **THEN** Brief refuses Teams reads and writes and leaves Outlook available

#### Scenario: Teams is unavailable
- **WHEN** Teams requires another sign-in, denies access, uses an unsupported account surface or changes its page structure
- **THEN** Brief identifies the Teams condition separately and does not retry a denied action

#### Scenario: Disconnect one source
- **WHEN** the user disconnects either app and keeps the other connected
- **THEN** Brief fences late results for the disconnected source and preserves the other source's session and records

### Requirement: Teams selection and storage are independent

Setup and Microsoft settings SHALL let the user choose Teams and Outlook Mail separately, set the Teams history window and select discovered conversations. Brief SHALL show separate progress, incomplete coverage, sign-in and storage actions. Existing mail accounts SHALL start with Teams off.

#### Scenario: Limit import
- **WHEN** the user selects only one channel and one chat under a verified work account
- **THEN** Brief imports message history only for those selections within the window and preserves required reply identifiers
- **AND** a change to the People visibility filter does not change import selection or purge history

#### Scenario: Stop Teams
- **WHEN** Teams loses access or cannot safely read history
- **THEN** Brief pauses the affected reads and shows the reason while Outlook can continue

#### Scenario: Remove stored content
- **WHEN** the user disconnects Teams and chooses Keep or Delete
- **THEN** Keep retains permitted local history without writes and Delete removes scoped history, search entries, stored files and grants
- **AND** neither choice removes Outlook records or its active session

### Requirement: The Teams row reports history coverage from evidence

The Teams row of a Microsoft work account SHALL report history coverage from the saved position of each selected conversation that Brief can still read. It SHALL use the same selection rule as the history import. It SHALL show the complete state only when each such conversation reached the start of the selected window or its first message. In every other case it SHALL show partial history with the number of selected conversations that are not complete. It SHALL name the reason when Brief sends no request for older history.

#### Scenario: Every selected conversation is complete
- **WHEN** an import ends and each selected conversation reached the start of the window or its first message
- **THEN** the Teams row shows Connected with the count of saved messages and no partial-history notice

#### Scenario: Some conversations are not complete
- **WHEN** an import ends or stops and 12 of 40 selected conversations have not reached the start of the window
- **THEN** the Teams row shows Partial history and states that 12 of 40 conversations are not complete

#### Scenario: Older history is not requested
- **WHEN** the unread-position check for the account has not passed, or another Microsoft account in the same browser profile has Teams turned on
- **THEN** the Teams row shows Partial history and states that Brief reads only the messages that Teams has already loaded

#### Scenario: Access to a selected conversation is gone
- **WHEN** Teams denied access to 1 of 40 selected conversations and the other 39 are complete
- **THEN** the Teams row does not count that conversation and shows Connected
