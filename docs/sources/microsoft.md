# Microsoft sign-in — detail AGENTS.md points to

See also: [Outlook Mail](outlook-mail.md), [browser-session sources](../designs/browser-session-sources.md), the change
`openspec/changes/add-microsoft-outlook-mail/` (design D133–D143; its sign-in, consent and Graph decisions describe the
earlier path).

### Microsoft sign-in

Every Microsoft source shares one sign-in. Outlook Mail is the only one today
(`MICROSOFT_SOURCES`, `src/shared/web/microsoft.ts`); Outlook Calendar, Outlook
Contacts, OneNote, OneDrive and Teams chats are absent until their own changes
ship (TODOS.md).

- **The browser session is the only path** (add-browser-session-sources, task
  17.3). The user signs in to Microsoft in the visible window of the 1
  Brief-owned Chrome profile. Brief uses no app registration, no consent and
  no token: the session stays in that profile.
  `src/main/sources/microsoft/outlookMail.ts` runs Add Microsoft account and
  Reconnect, and `src/main/sources/microsoft/browserOutlook.ts` binds the
  account. One sign-in runs at a time (the `microsoft:sign-in` run slot); a
  second is refused. A closed window or a refused sign-in changes nothing.
- **Account identity is address plus tenant** (D136).
  `microsoftAccountKey(tenantId, address)` (`src/source/accountKeys.ts`) is
  `"<tenantId>:<lowercased address>"`, because one address can exist as both a
  personal and a work account. Brief reads the address (`username`) and the
  tenant (`realm`) from the account list that Outlook's own sign-in library
  keeps in the Outlook page (`src/main/browser-session/identity.ts`). With
  several accounts, the library's active-account filter names the page's own
  account. When the page shows no tenant, the address alone identifies the
  account (owner decision), and the address's domain says whether it is
  personal. An account is `personal` when its tenant is Microsoft's consumer
  tenant (`MICROSOFT_CONSUMER_TENANT`), else `work`.
- **Tables** (migration 072, changed by 106): `microsoft_accounts` (key,
  address, tenant, type, tenant domain) and `microsoft_account_addresses`,
  through `src/db/microsoft/microsoftAccounts.ts`. The database says which
  accounts exist. Every address in `microsoft_account_addresses` is one of the
  user's own addresses (`ownMicrosoftAddresses`, `src/db/contacts/ownAddresses.ts`).
  A sign-in adds its address to the held set and removes none: the browser page
  gives no alias list, so the aliases that the earlier path stored stay, and an
  alias added at Microsoft after the upgrade is not learned (TODOS.md).
- **No consent states.** The browser path has no grants, no consent states and
  no admin-approval state. Migration 106 removed the consent tables. A Microsoft
  account has its browser state (`browser_accounts`), and only a `connected`
  account gets a run, a compose write or a flag write.
- **Several Microsoft accounts** use Microsoft's own account switching. The
  account's page opens the plain `/mail/` page, and opens the `login_hint`
  page only when the plain page shows another account. Only 1 account is proven
  on the real app; a second account side by side is not proven (task 15.5).
- **Settings** (`/settings/microsoft`, `MicrosoftBody` in
  `components/settings/BrandPage.tsx`, states and actions in
  `lib/microsoftAccountStates.ts`, handlers in
  `lib/settingsActions/useMicrosoftActions.ts`). The page offers "Add Microsoft
  account" and one block per account, marked Personal or Work (with the
  tenant's domain), with one app row per source the account offers. Row
  states and actions:
  - Importing: Cancel (the account is paused, its browser session kept) and
    Reimport;
  - Connected or Interrupted: Reimport;
  - Reconnect needed, Sign-in needed or Sign in again: Reconnect;
  - Signed in, not imported, or Paused: Connect;
  - Disconnected with data kept: Connect, plus Delete imported mail when
    records remain;
  - Deleting imported data: the pending operation's Retry.
- **Disconnect** names one account: a Microsoft source's Disconnect without an
  account is refused with `account-required` (`src/main/sourceControl.ts`). A
  pending delete shows on that account's own row as cleanup-pending, even after
  the Microsoft account row is gone. A pending operation fences only its own
  account: `retentionConflict` (`src/db/source/sourceRetentionOperations.ts`)
  fences every non-Google source, Apple's included, by its own account (by id
  or key), so one account's pending Disconnect never blocks a sibling. If no
  other Microsoft account stays connected, Brief removes Microsoft's site data
  from the profile (D11). A delete also forgets the account's window, and its
  Microsoft account row goes with its last source
  (`microsoftSiblingSourceHeld`).
- **Nothing ends at Microsoft.** Disconnect ends no session and revokes nothing
  at Microsoft. The Disconnect dialog says that Microsoft can still list Brief's
  Chrome session and links to Microsoft's own sign-in list
  (`BROWSER_DISCONNECT_NOTE.microsoft` in `src/shared/web/browserSession.ts`:
  `https://mysignins.microsoft.com/`). The Settings row shows no link after the
  Disconnect.
- **Upgrade.** The upgrade pass (`src/main/browser-session/upgrade.ts`) sets
  each Microsoft account that was connected before the browser path to "Sign in
  again" and deletes the credential files of the earlier path. Records stay.
