# Microsoft sign-in — detail AGENTS.md points to

See also: [Outlook Mail](outlook-mail.md), the change
`openspec/changes/add-microsoft-outlook-mail/` (design D133–D143).

### Microsoft sign-in

Every Microsoft source shares one sign-in. Outlook Mail is the only one today
(`MICROSOFT_SOURCES`, `src/shared/web/microsoft.ts`); Outlook Calendar, Outlook
Contacts, OneNote, OneDrive and Teams chats are absent until their own changes
ship (TODOS.md).

- **MSAL in main only** (D133). `src/main/microsoft/msalAuth.ts` is the only
  module that imports `@azure/msal-node` (exact pin). It is a public client
  with no client secret: interactive loopback with PKCE on the `common`
  authority, the page opened in the system browser (`shell.openExternal`).
  Everything else goes through the port `MicrosoftAuthPort`
  (`src/main/microsoft/authPort.ts`). `tests/microsoftImports.test.ts` pins the
  containment over the AST import graph. A sign-in waits up to 5 minutes for
  the browser (`SIGN_IN_TIMEOUT_MS`, `src/main/sources/microsoft/connection.ts`),
  and the user can Cancel sooner. MSAL's interactive call takes no
  `AbortSignal`, so Cancel and the timeout race it and a late result is
  discarded.
- **Configuration.** `BRIEF_MICROSOFT_CLIENT_ID` in `.env` is the public
  client's ID: config, not a secret. Main reads it through
  `process.loadEnvFile()`, so it needs no `FORWARD` entry. Without it the
  Microsoft page says "Microsoft sign-in is unavailable in this build."
  (`MICROSOFT_UNAVAILABLE`) and nothing resumes at boot. Brief's Entra app
  registration does not exist yet (TODOS.md).
- **Account identity is address plus tenant** (D136).
  `microsoftAccountKey(tenantId, address)` (`src/source/accountKeys.ts`) is
  `"<tenantId>:<lowercased address>"`, because one address can exist as both a
  personal and a work account. The address is `/me`'s `mail` for a personal
  account and its `userPrincipalName` for a work account, checked against the
  token's `preferred_username` and `tid`. An account is `personal` when its
  tenant is Microsoft's consumer tenant (`MICROSOFT_CONSUMER_TENANT`), else
  `work`. Any number of each import side by side.
- **Tables** (migration 072): `microsoft_accounts` (key, address, tenant,
  type, tenant domain, MSAL `home_account_id`), `microsoft_account_addresses`
  (`mail`, `userPrincipalName` and every `smtp:` proxy address) and
  `microsoft_source_consent` (one consent state per account and source),
  through `src/db/microsoft/microsoftAccounts.ts`. The database, not the
  credential files, says which accounts exist. Every address in
  `microsoft_account_addresses` is one of the user's own addresses
  (`ownMicrosoftAddresses`, `src/db/contacts/ownAddresses.ts`).
- **Credentials.** One MSAL token cache per account,
  `connector-state/microsoft-accounts/<sha256(key)>.bin`, encrypted through
  `safeStorage` (the async API), mode `0o600`, with the key inside the payload
  (`src/main/microsoft/credentialStore.ts`). Each MSAL call runs on a fresh
  `PublicClientApplication` loaded from that account's string, so accounts
  never share a cache. A new sign-in starts from an empty cache. After `/me`
  verifies the account, `MicrosoftConnection` calls its caller's commit
  (`upsertMicrosoftAccount`, `src/main/sources/microsoft/outlookMail.ts`) and
  only then queues the cache's write. A row that does not commit saves
  nothing: a new account keeps no credential, and a held account's scope
  upgrade keeps its previous cache.
  The dev fixture uses a plain cipher, so fixture and e2e runs never prompt
  for the Keychain. Only main holds a refresh token: the worker gets an
  access token per dispatch (D141, see [Outlook Mail](outlook-mail.md)).
- **Consent is asked per source, incrementally** (D134). Every consent asks
  `MICROSOFT_SIGN_IN_SCOPES` (`openid`, `profile`, `offline_access`,
  `User.Read`) plus the source's own scopes (`MICROSOFT_SOURCE_SCOPES`,
  `src/main/microsoft/scopes.ts`; Outlook Mail asks `Mail.Read` only). This
  differs from Google's single grant on purpose: a work tenant can block
  `Mail.Read` while allowing another permission, and one blocked permission
  must not cost the others. Microsoft's consent screen has no per-permission
  opt-out, so there is no scope-loss check.
- **Sending consent is independent.** Outlook acquisition keeps its
  `Mail.Read` scope. Explicit email compose asks separately for
  `Mail.ReadWrite` and `Mail.Send` on the selected account
  (`MICROSOFT_MAIL_WRITE_SCOPES`); denial or tenant admin approval need
  leaves reading intact and blocks provider draft writes/Send. Main checks
  the account, generation and grant again before a write. See
  [email compose validation](../validation/email-compose.md).
- **Star sync consent is independent too** (complete-uat-ws03-chat-threads-stars
  D7). Allow star sync, from a Not synced Outlook star or the account's
  Settings row, asks for `Mail.ReadWrite` alone on that account
  (`MICROSOFT_STAR_WRITE_SCOPES`, `ensureStarWrite` with `login_hint`,
  holding the `microsoft:sign-in` slot; `src/main/microsoft/starWriteConsent.ts`).
  Its answer is kept per account (`microsoft_star_write_consent`, migration
  084: `granted`, `permission-missing` or `admin-approval-needed`; it goes with
  the Microsoft account). A compose grant already holds `Mail.ReadWrite`, so it
  allows star sync without asking. A refusal, admin approval or a cancel leaves
  the star Not synced with "Allow star sync in Outlook" and changes no read or
  compose consent; the grant also needs the account's held credential, so a
  Disconnect that forgets it turns star sync off.
- **The two-step add.** "Add Microsoft account" (Connect with no account key)
  first signs in with `MICROSOFT_SIGN_IN_SCOPES` only (`addAccount`,
  `src/main/microsoft/microsoftConnection.ts`). That step is on none of
  Microsoft's blocked lists, so it yields the account and its tenant even where
  mail is blocked. The source then tries a silent token and, if that fails,
  asks for its scope interactively (`ensureScope`, with `login_hint`; a consent
  that names another account is refused, `MicrosoftAccountMismatchError`). A
  refusal there is recorded on that account's row. One sign-in runs at a time
  (the `microsoft:sign-in` run slot); a second is refused.
- **Consent states** (D135). `consentStateOf(error)`
  (`src/main/microsoft/consentState.ts`, a table test) maps Microsoft's answer
  to one of four states per account and source:
  - `granted`;
  - `admin-approval-needed`: `AADSTS90094`, `AADSTS90095` or `AADSTS900941`;
  - `reconnect-needed`: `invalid_grant`, `AADSTS700082`, `AADSTS50173`,
    `AADSTS50076`, `AADSTS50079`, `AADSTS53003`, an MSAL error that means the
    held sign-in no longer works (`interaction_required`,
    `refresh_token_expired`, `no_tokens_found`, `no_account_in_silent_flow`),
    or any answer with claims;
  - `permission-missing`: `access_denied`, `AADSTS65004` or any other code
    (logged as a code only).

  A token renewal that fails with a known refusal (`isKnownRefusal`) moves the
  account to that state, and a decline reads as `reconnect-needed` there. Any
  other failure (a server or network error) is transient and leaves the state
  as it was. The interactive consent of Connect, Reconnect or Try again
  (`grant`, `src/main/sources/microsoft/outlookMail.ts`) follows the same rule:
  only a known refusal is stored, so a `server_error`, `temporarily_unavailable`
  or network failure leaves a granted account granted and the sign-in reads
  "Microsoft sign-in failed. Try again." A token Graph rejects before its
  expiry (a 401) is renewed once with a forced refresh; rejected again, the
  account is `reconnect-needed` (`outlook-mail-credential-rejected`) and never
  retried automatically ([Outlook Mail](outlook-mail.md)). Settings shows
  `permission-missing` as "Permission missing".
- **Admin approval is a state, never a retry.** The scheduler and boot never
  dispatch an account whose state is not `granted`; only Connect or Try again
  starts a consent. The row says `MICROSOFT_ADMIN_APPROVAL_TEXT` and offers
  **Copy approval link** and **Try again**. The link is built in main
  (`approvalLink`, `src/main/microsoft/approvalLink.ts`): the tenant's
  admin-consent address for exactly the permissions the source needs. The one
  new IPC request, `microsoftApprovalLink(accountKey, source)`
  (`src/main/ipc/microsoft.ts`), returns it and the renderer copies it with
  `navigator.clipboard.writeText`. When the sign-in step itself is blocked, no
  account is added: the Microsoft page shows `MICROSOFT_SIGN_IN_ADMIN_TEXT` and
  the generic link for `organizations`. After approving, the administrator
  lands on `http://localhost` and sees a connection error; the approval is
  already recorded (`gstack-shortcut(dec-admin-consent-localhost)`). Brief
  never works around a tenant's consent policy: no borrowed first-party client
  IDs, no other app's tokens.
- **Settings** (`/settings/microsoft`, `MicrosoftBody` in
  `components/settings/BrandPage.tsx`, states and actions in
  `lib/microsoftAccountStates.ts`, handlers in
  `lib/settingsActions/useMicrosoftActions.ts`). The page offers "Add Microsoft
  account" and one block per account, marked Personal or Work (with the
  tenant's domain), with one app row per source the account offers. Row
  states and actions:
  - Importing: Cancel (the account is paused, its credential kept) and
    Reimport;
  - Connected or Interrupted: Reimport;
  - Needs admin approval: Copy approval link and Try again;
  - Reconnect needed: Reconnect;
  - Permission missing or Paused: Connect (a paused account offers Connect,
    not Disconnect, as Google's do);
  - Disconnected with data kept: Connect, plus Delete imported mail when
    records remain;
  - Deleting imported data: the pending operation's Retry.

  Disconnect is offered on an account Brief holds a source account for when
  it is Connected, Importing, Interrupted or Reconnect needed, and when it
  Needs admin approval only if it has records (`MICROSOFT_DISCONNECTABLE`,
  `BrandPage.tsx`). A paused account offers Connect, as Google's do.
- **Disconnect** names one account: a Microsoft source's Disconnect without an
  account is refused with `account-required` (`src/main/sourceControl.ts`). It
  mirrors the Google group per account. A pending delete shows on that
  account's own row as cleanup-pending, even after the Microsoft account row is
  gone. A pending operation fences only its own account: `retentionConflict`
  (`src/db/source/sourceRetentionOperations.ts`) fences every non-Google
  source, Apple's included, by its own account (by id or key), so one
  account's pending Disconnect never blocks a sibling.
- **No revocation** (D138). A read-only public client has no per-app
  revocation it can call. Release forgets Brief's own token cache
  (`microsoftConnection().forget`) only when
  `microsoftSiblingCredentialNeeded` finds no other enabled Microsoft source
  of that account. A delete also forgets the account's window, and its
  Microsoft account row goes with its last source
  (`microsoftSiblingSourceHeld`); otherwise only that source's consent row
  goes. The Disconnect dialog's "Remove Brief's access" link opens the
  Microsoft account consent page for a personal account
  (`https://account.live.com/consent/Manage`) and My Apps for a work account
  (`https://myapps.microsoft.com`) (`MICROSOFT_REVOKE_URL`). Brief never
  revokes anything itself.
- **Publisher verification.** Users can consent to a multi-tenant app only from
  a verified publisher. Until Brief's registration is verified (TODOS.md), only
  personal accounts and tenants that allow unverified apps can consent.
