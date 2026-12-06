# Google sign-in, Google Calendar and Google Contacts — detail AGENTS.md points to

See also: [Google Contacts design](../designs/google-contacts-source-storage.md).

Google Contacts also acquires read-only native Contact Groups and card
memberships in bounded pages. Only a complete, validated account/generation
snapshot replaces membership; missing cards stay unresolved. The starred system
group supplies acquired Contact-favorite evidence without creating local favorites
or a visible user Group. Imported Group names/membership/deletion remain read-only;
their attention preference is local. Validation.

### Google sign-in, Google Calendar and Google Contacts

- **One credential per Google account** (add-multiple-google-accounts),
  `connector-state/google-accounts/<sha256(key)>.bin` (a v2 payload that names
  its account), owned by `src/main/google/googleConnection.ts`: consent, scope checks,
  account verification and the refresh fence, all keyed by the account key (a
  refreshed token is stored only as its own account's credential, for the
  current operation of the credential it began from). The set of Google
  accounts comes from the database (`src/db/google/googleAccounts.ts`), never from
  the hashed file names. Scopes (`src/connectors/gmail/auth.ts`):
  **every consent asks for all four** (`GOOGLE_SIGN_IN_SCOPES`:
  `gmail.readonly`, `calendar.readonly`, `contacts.readonly`, `drive.readonly`,
  plus `gmail.compose` for Gmail compose, `gmail.modify` for stars, `openid` and `email`); the user may
  untick any on Google's screen. A missing `gmail.compose` leaves the account
  reading: its Gmail row says "Sending not enabled" and offers **Enable
  sending** (`ensureScope(key, 'gmailCompose')`; [gmail.md](gmail.md)), a fact
  beside the row's state (`gmailSending`), never `scope-missing`. Star sync's
  `gmail.modify` is requested with every ordinary consent (`googleConsentScopes`).
  The row says "Star sync allowed" or "Star sync not allowed" (`gmailStarSync`),
  and the scope-loss guard does not keep it. Google has no separate Allow star sync
  button: the account's **Grant access to all** covers missing star permission too.
  Existing encrypted credentials without the bundled consent revision need one
  interactive review, even when they already hold every scope. Review state is
  separate from connection state (`googleConsentReview`); existing authorized reads
  continue and no browser opens at boot. The explicit `googlePermissions` Connect
  intent reaches `ensurePermissions`, which opens consent even with all scopes held.
  Accepted verified consent saves the revision; cancellation, wrong identity or
  scope loss leaves it pending. Refresh and legacy adoption never complete review.
  **Never set `include_granted_scopes`**: it merged every scope the client was
  ever granted (full `mail.google.com`) into the credential. Without it a
  consent grants exactly what it asked for, so a consent that left out a held
  scope always failed the scope-loss guard (google-grant-access-to-all: a
  Drive-holding account could never reconnect through Gmail). Never narrow the
  request again. **Add Google account** (`addAccount`, Connect with no
  `accountKey`) asks with `prompt=select_account consent` so Google shows its
  account chooser; an account Brief already holds is a reconnect, never a
  second account. Connect with an `accountKey` (`ensureScope`) asks for that
  account with `login_hint` and rejects another; it opens no consent when the
  credential already holds the source's scope. A grant that drops a held
  scope never replaces the credential (`GoogleScopeLossError`, naming what
  Google withheld); one that keeps every held scope is saved even when the
  requested source was withheld. **Never revoke a grant whose verified
  account Brief holds**: Google revocation ends the app's whole grant for that
  user and would kill its stored credential too. Add Google account, a fresh
  credential and any consent for a held account (`SignInResult.asked`) enable
  every granted source of that account, a disabled one included (a revoked
  credential disables every source, so a disabled row cannot tell a source
  the user paused from one the revocation stopped); a missing
  scope shows on that account's row (`ConnectorState.accounts`, state
  `scope-missing`). Settings offers one **Grant access to all** per account
  block while any app is `scope-missing` or `reconnect-needed`, star permission is
  missing, or bundled permission review is pending
  (`googleGrantSource`); app rows have no per-service grant or reconnect. A
  revoked credential stops that account's four sources only.
- **Upgrade:** boot files the older builds' single `gmail-tokens.bin` under the
  one enabled Google account (`src/main/google/googleCredentialAdoption.ts`); with
  none enabled it stays unassigned until the next sign-in verifies it with
  Google (`gstack-shortcut(dec-f986cc79)`).
- **Google Calendar** (`src/connectors/google-calendar/`, migration 017,
  `src/main/googleCalendarSourceDriver.ts`) uses plain `fetch` (`api-client.ts`,
  four GET operations with fixed paths and query keys), not gog: gog cannot ask
  for deleted events or changes since a time. Account key = the verified address;
  an occurrence is `["<calendarId>","<eventId>"]`. First walk
  `[now − 730 d, now + 365 d)` per calendar, then `updatedMin` catch-up inside the
  window (410 re-walks, no deletion) plus the slice the future edge reaches. An
  imported occurrence Google reports cancelled is kept and marked with the time
  Brief learned it; a cancelled occurrence never imported is not stored; no
  delete mutation is ever emitted. An all-day occurrence keeps Google's
  `start.date`/`end.date` and is ordered by the all-day date key; the
  calendar's time zone plays no part in it. Probe before changing the walk:
  `npm run probe:google-calendar` (redacted shapes in
  `src/connectors/google-calendar/__fixtures__/probe-shapes.json`).
- **Google Contacts** (`src/connectors/google-contacts/`, migration 019): exact
  People resource names belong to the verified account. Only explicit provider
  tombstones mark a card Deleted at source (kept as a historical card,
  withdrawn from current recognition; retain-deleted-source-records); empty/full
  walks and sync-token expiry preserve missing cards. The local cards page (`/google-contacts`) includes disconnected
  retained cards and hides pending deletions.
- Unit tests use test-only doubles (`google-calendar/testing/fakeCalendarApi.ts`);
  guard tests keep them out of production.
- Google Keep is not implementable for a personal account (the Workspace-only
  Keep API returned `invalid_scope`). Do not add a Keep source, fixture, scope or
  UI entry.
