# microsoft-accounts Specification

## Purpose
Lets one person connect several Microsoft accounts, personal and work or school, and import Microsoft sources from each side by side. Each account has its own credential and Disconnect, and each source gets its own consent state. Where an organization requires an administrator to approve Brief, Brief says so truthfully and helps the user ask, without working around the policy.

## Requirements

### Requirement: Several Microsoft accounts, identified by address and tenant
Brief SHALL hold any number of Microsoft accounts at once, personal accounts (such as outlook.com, hotmail.com or live.com) and work or school accounts side by side.

**Identity:**
- A Microsoft account SHALL be identified by the sign-in address Microsoft verified at sign-in, trimmed and lowercased, together with the directory (tenant) Microsoft reported for that sign-in.
- The same address in two directories SHALL be two accounts.
- The same address and directory signed in again SHALL be the same account.
- Plus tags, dots and letter case variants beyond lowercasing SHALL NOT be collapsed.
- An account's identity SHALL stay the same across reconnects. Its records, settings and import window SHALL belong to that identity.
- Brief SHALL learn which Microsoft accounts it holds from its own database, never from credential file names.

#### Scenario: Personal and work accounts side by side
- **WHEN** the user adds `me@outlook.com` and then `me@contoso.com`
- **THEN** Brief holds two Microsoft accounts, one shown as Personal and one as Work with the tenant's domain, and each imports Outlook Mail on its own

#### Scenario: Same address, two directories
- **WHEN** an address exists both as a personal Microsoft account and as a work account and the user adds both
- **THEN** Brief holds two accounts with separate credentials and records, and Disconnect of one leaves the other unchanged

#### Scenario: Signing in again
- **WHEN** the user chooses "Add Microsoft account" and picks an account Brief already holds
- **THEN** Brief treats it as a reconnect of that account and does not create a second account

### Requirement: Microsoft sign-in runs on Microsoft's own page
"Add Microsoft account" SHALL open Microsoft's sign-in page in the system browser with Microsoft's account picker. Brief SHALL NOT show its own password field, read another application's tokens or reuse another application's identity.

**Completing sign-in:**
- Sign-in SHALL return to Brief through a one-time local address on this Mac.
- Sign-in SHALL be refused, with nothing stored, when the account Microsoft returns differs from the account Brief asked for (a reconnect names its account).
- One Microsoft sign-in SHALL run at a time; a second one started while one is in progress SHALL be refused with a message.

**Cancel, timeout, failure and decline** SHALL each leave every account, credential and source state unchanged.

**Without a configured client:** when Brief has no Microsoft client configured, the Microsoft page SHALL say that Microsoft sign-in is unavailable in this build and SHALL offer no add action.

#### Scenario: Cancel in the browser
- **WHEN** the user starts "Add Microsoft account" and closes the browser tab without signing in
- **THEN** after the timeout or Cancel, Brief holds the same accounts as before and shows no error on any other account

#### Scenario: Wrong account on reconnect
- **WHEN** the user reconnects `me@contoso.com` and signs in to `other@contoso.com` instead
- **THEN** Brief refuses the result, stores nothing for `other@contoso.com` and keeps `me@contoso.com` in its previous state

#### Scenario: Second sign-in while one is open
- **WHEN** a Microsoft sign-in is waiting in the browser and the user starts another
- **THEN** the second is refused with a message and the first continues

### Requirement: Each Microsoft account has its own protected credential
Each Microsoft account's credential SHALL be stored separately and only through the operating system's encrypted storage, never in plain text, logs, the database, process arguments or the renderer. A source operation SHALL use only the credential of the account it belongs to. A refreshed credential SHALL be stored only as its own account's credential.

#### Scenario: Two accounts refresh at once
- **WHEN** the personal and the work account both refresh their access during overlapping imports
- **THEN** each refreshed credential is stored only for its own account, and neither import ever uses the other's

#### Scenario: Encrypted storage unavailable
- **WHEN** the operating system's encrypted storage cannot encrypt a credential
- **THEN** sign-in fails with a message, no plaintext credential is written, and no source is enabled

### Requirement: Consent is asked one source at a time
Connecting a Microsoft source for an account SHALL ask Microsoft only for that source's read permissions, plus the basic sign-in permissions every source needs. Connecting one source SHALL NOT ask for, or depend on, another source's permissions. A permission Microsoft withholds for one source SHALL NOT change the consent state, credential use or imports of the account's other sources. Connecting for import SHALL ask only for read permissions. The explicit Enable sending action for Outlook Mail SHALL separately request delegated `Mail.ReadWrite` and `Mail.Send`, scoped to that same account and its own mailbox, and SHALL NOT add shared-mailbox or application permissions. For Outlook Mail that means reading the user's own mail, and not shared or delegated mailboxes.

#### Scenario: Outlook Mail asks only for mail
- **WHEN** the user connects Outlook Mail for a Microsoft account
- **THEN** Microsoft's consent screen lists reading the user's mail, their basic profile and keeping access, and nothing else

#### Scenario: One source blocked, another granted
- **WHEN** a later Microsoft source of the same account is refused by the tenant while Outlook Mail is already granted
- **THEN** Outlook Mail keeps its granted state and keeps importing, and only the refused source shows its state

### Requirement: Each Microsoft source reports one consent state
For each Microsoft account, each source SHALL report exactly one of these states, and Settings SHALL show it on that account's app row:
- **Granted**: Brief holds the source's permissions and may import.
- **Needs admin approval**: the account's organization requires an administrator to approve Brief for this source.
- **Reconnect needed**: Microsoft rejected the account's credential, or requires the user to sign in again.
- **Permission missing**: the user's last consent did not grant this source's permissions for another reason, for example the user declined.
A source not in the Granted state SHALL NOT be checked automatically, SHALL keep its imported records and SHALL offer only the actions its state allows.

Outlook draft-writing/sending SHALL have an independent capability consent state using the same Granted, Needs admin approval, Reconnect needed and Permission missing vocabulary. A write-specific refusal SHALL NOT downgrade a still-valid read grant or stop import. Account-wide credential revocation SHALL continue to fence every capability of that account. Enable sending, its approval link and Try again SHALL name only that capability's required permissions and account. No automatic consent retry SHALL run.

#### Scenario: Declined consent
- **WHEN** the user declines Microsoft's consent screen while connecting Outlook Mail
- **THEN** the Outlook Mail row reads "Permission missing" with Connect, nothing is imported, and no other source of the account changes

#### Scenario: States do not delete
- **WHEN** an account that imported mail moves to "Reconnect needed"
- **THEN** its Outlook Mail records stay in Content, Search and Contacts, marked as needing reconnect, until the user reconnects or disconnects

#### Scenario: Write consent refused while reads work
- **WHEN** an Outlook account has valid read access and its tenant refuses draft-writing or sending
- **THEN** its read consent remains Granted and import continues, writing reports its own refusal and no other account changes

#### Scenario: Write approval link
- **WHEN** the user copies the approval link for Outlook sending
- **THEN** it names the account's tenant, Brief's identity and the delegated draft-writing/sending permissions without tokens or record content

### Requirement: Admin approval is shown, never worked around or retried
When Microsoft reports that the account's organization requires administrator approval for a source, the app row SHALL read "Needs admin approval". This covers a tenant policy that blocks user consent, an app whose publisher is not verified, and a request held for review. The row SHALL then:
- explain in one line that the organization requires an administrator to approve Brief for that source;
- offer **Copy approval link**, which copies the organization's administrator-consent address for Brief and exactly that source's permissions. The address SHALL name only the directory, Brief's public client identity and the permissions, and SHALL contain no credential, token or record content;
- offer **Try again**, which reruns the consent for that source and that account only.

Brief SHALL NOT retry consent on its own, at launch, on a schedule or after a failure, and SHALL NOT attempt any other way to obtain the permission.

#### Scenario: Work tenant blocks user consent for mail
- **WHEN** the user connects Outlook Mail for `me@contoso.com` and the tenant requires administrator approval for mail
- **THEN** the Outlook Mail row reads "Needs admin approval" with Copy approval link and Try again, nothing is imported, and Brief makes no further consent request until the user chooses Try again

#### Scenario: Administrator approves later
- **WHEN** the administrator approves Brief for mail and the user then chooses Try again
- **THEN** consent completes for `me@contoso.com`, the row moves to importing, and other accounts are unaffected

#### Scenario: Copied link holds no secret
- **WHEN** the user chooses Copy approval link
- **THEN** the clipboard holds an address naming the tenant, Brief's client identity and the mail read permission, and no token, address book entry or message content

### Requirement: Signing in comes before asking for a source
Adding a Microsoft account SHALL first sign the user in asking only for the basic sign-in permissions (their profile and keeping access). Then, for the source being connected, it SHALL ask for that source's read permission as a separate step, for that account only. An account whose sign-in succeeded SHALL be held, and shown, even when the source's permission is then refused, so its state and the organization's approval link can be shown on its row.

When Microsoft refuses even the basic sign-in because the organization requires administrator approval:
- no account SHALL be added;
- the Microsoft page SHALL say that the organization requires an administrator to approve Brief before anyone can sign in;
- it SHALL offer Copy approval link with the organization-generic administrator-consent address for Brief, naming the sign-in and the source's permissions.

#### Scenario: Mail blocked, sign-in allowed
- **WHEN** a work tenant allows users to sign in to Brief but requires administrator approval for mail, and the user adds that work account
- **THEN** the account appears on the Microsoft page with its Outlook Mail row reading "Needs admin approval", and its approval link names that tenant

#### Scenario: Sign-in itself blocked
- **WHEN** a work tenant allows no user consent at all and the user tries to add an account there
- **THEN** no account is added, and the Microsoft page explains that an administrator must approve Brief first and offers Copy approval link

### Requirement: Reconnect is explicit and scoped to one account
When Microsoft rejects an account's refresh credential, or requires the user to sign in again (for example after a password change or a Conditional Access requirement), Brief SHALL:
- mark that account's Microsoft sources "Reconnect needed" and stop their automatic checks;
- keep their records;
- never retry sign-in in a loop.

Reconnect SHALL run the sign-in for that account only, naming the account to Microsoft. Other Microsoft accounts SHALL keep their credentials, states and imports.

#### Scenario: Password changed
- **WHEN** the user's work password changes and Microsoft rejects the stored credential during a check
- **THEN** only that account's Outlook Mail reads "Reconnect needed", its records remain, and the personal account keeps importing

### Requirement: Microsoft addresses are the user's own
The sign-in address of every Microsoft account Brief holds, connected or with data kept, SHALL count as the user's own address wherever a record is classified, under contact-consolidation's self rule. So SHALL the account's primary mail address and other addresses Microsoft reports for it at sign-in or check. As with Google accounts, a non-consumer domain of these addresses SHALL count as a work domain when Brief classifies a record's context. A consumer domain such as outlook.com SHALL NOT. Deleting the account's data SHALL stop them counting as own addresses.

#### Scenario: Work address is self
- **WHEN** Gmail holds a message from `me@contoso.com` and the user adds `me@contoso.com` as a Microsoft account
- **THEN** after re-derivation that party is the user on the Gmail message, and no Contact is created for it

#### Scenario: Work domain from a work account
- **WHEN** `me@contoso.com` is a Microsoft account Brief holds, and an Outlook message's only counterpart is `ana@contoso.com`
- **THEN** the message's context is work

### Requirement: Disconnect forgets Brief's credential without revoking at Microsoft
Disconnecting a Microsoft account's sources SHALL delete Brief's stored credential for that account once no enabled Microsoft source of that account still needs it. Brief SHALL NOT ask Microsoft to revoke the user's grant or end the user's sessions. The Disconnect dialog SHALL say where the user can remove Brief's access at Microsoft: the account's privacy page for a personal account, and the organization's My Apps page for a work account.

#### Scenario: Disconnect a personal account
- **WHEN** the user disconnects `me@outlook.com` with keep
- **THEN** its credential is deleted from this Mac, its records stay as retained data, no request is sent to Microsoft to revoke anything, and the dialog points to where access can be removed at Microsoft
