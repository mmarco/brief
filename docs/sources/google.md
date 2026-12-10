# Google sign-in, Google Calendar and Google Contacts — detail AGENTS.md points to

See also: [Google Contacts design](../designs/google-contacts-source-storage.md).

Google Contacts also acquires read-only native Contact Groups and card
memberships in bounded pages. Only a complete, validated account/generation
snapshot replaces membership; missing cards stay unresolved. The starred system
group supplies acquired Contact-favorite evidence without creating local favorites
or a visible user Group. Imported Group names/membership/deletion remain read-only;
their attention preference is local. Validation.

### Google sign-in, Google Calendar and Google Contacts

- **One browser session per Google account** (add-browser-session-sources D3,
  D13). The user signs in to Google in the visible window of the 1 Brief-owned
  Chrome profile ([browser-session sources](../designs/browser-session-sources.md)).
  Brief uses no OAuth client, no consent and no token file: the session stays
  in that profile. `src/main/sources/google/signIn.ts` runs the sign-in and
  `src/main/sources/google/browserGmail.ts` is main's port to the browser
  session. The set of Google accounts comes from the database
  (`src/db/google/googleAccounts.ts`). The account key is the verified,
  lower-case address. Each account's browser state is in `browser_accounts`
  (migration 107), and only a `connected` account gets a run.
- **Add Google account** (Connect with no `accountKey`) signs a new account in
  and enables its Gmail, Google Calendar, Google Contacts and Google Drive
  together (D13). The notice before the sign-in has the Drive disclosure. An
  account that Brief already holds with an enabled app is a sign-in again: only
  its enabled apps resume.
- **Reconnect** signs the named account in again and resumes every enabled app
  from its committed checkpoint. A sign-in as another account is refused
  (`wrong-account`). Connect on the row of an app of a connected account opens
  no window: it turns that app on.
- **Drive alone.** The user can disconnect Drive alone (Disconnect Drive). A
  Drive that is off by the user's choice stays off after Reconnect, Sign in
  again and Repair sign-ins, until the user selects Connect on its row
  (`src/main/sources/google/drive.ts`).
- **Several Google accounts** use Google's own multi-account sign-in. 2
  accounts are proven side by side, and each reads only its own data
  (record). If 2 or
  more signed-in Google sessions are not connected accounts, Settings lists
  them and the user chooses. Brief does not choose.
- **Settings.** One block per Google account, with one entry per app. Row
  actions are Cancel, Reimport and Connect, and Delete imported data for a
  disconnected account with records (`googleAccountStates.ts`). Disconnect of
  the whole account is on the account block. An account in `sign-in-needed`,
  `sign-in-again` or `needs-update` has no row action: the account's Reconnect,
  Repair sign-ins or Check again covers it.
- **Disconnect** stops the account's 4 sources. If no other Google account
  stays connected, Brief removes Google's site data from the profile (D11).
  Disconnect ends nothing at Google.
- **Upgrade:** the upgrade pass (`src/main/browser-session/upgrade.ts`) sets each
  Google account that was connected before the browser path to "Sign in again"
  and deletes the credential files of the earlier path. Records stay.
- **Google Calendar** (`src/connectors/google-calendar/`, migration 017,
  `src/main/googleCalendarSourceDriver.ts`) reads through the account's
  signed-in Calendar page (`browser/client.ts`). The client observes 1 request
  of the app to its own Calendar service with the session header that the page
  computed, and calls the Calendar API v3 from inside the page with the same
  headers. Each request is a GET, checked against `GOOGLE_CALENDAR_READ_CALLS`.
  Account key = the verified address;
  an occurrence is `["<calendarId>","<eventId>"]`. First walk
  `[now − 730 d, now + 365 d)` per calendar, then `updatedMin` catch-up inside the
  window (410 re-walks, no deletion) plus the slice the future edge reaches. An
  imported occurrence Google reports cancelled is kept and marked with the time
  Brief learned it; a cancelled occurrence never imported is not stored; no
  delete mutation is ever emitted. An all-day occurrence keeps Google's
  `start.date`/`end.date` and is ordered by the all-day date key; the
  calendar's time zone plays no part in it. The redacted shapes of an earlier
  probe stay in `src/connectors/google-calendar/__fixtures__/probe-shapes.json`.
  Check a change of the walk on a real account with the check runner
  (`npx tsx scripts/browser-session-check.ts --profile <dir> --source google-calendar`).
  - Set-aside items (make-source-imports-resilient group 5): Google Calendar sets aside an `event`, a `series` or a
    `calendar`. The container kind is `calendar`.
  - An event of another form, or an event that the mapper refuses (for example an impossible all-day date), is set
    aside as 1 event, and the page commits. A series master that gives no answer, answers 400 or has another form is
    set aside as 1 series. Its occurrences get no change in that run, so a held occurrence keeps its stored series.
  - A calendar that Google refuses (403 or 404), answers 400 for its first read, or does not answer is set aside as 1
    calendar. The store keeps its `unavailable` mark, the walk goes to the next calendar, and a set-aside calendar
    counts as visited, so the first walk completes.
  - Many bad events in 1 run still stop the account as a changed page. 5 dead series in a row end the run as
    `google-calendar-unavailable`.
  - Retry units: a series by its id, then its occurrences in its calendar's window; an event by a read of its day; a
    calendar by its next page. Each run first reads up to 20 due items again. A set-aside calendar that is not due is
    not read.
  - The Calendar row reads a failure from the sync status and the catalog of failure texts. It keeps no failure note in
    memory.
- **Google Contacts** (`src/connectors/google-contacts/`, migration 019): exact
  People resource names belong to the verified account. The client reads the
  saved contacts through the Contacts app's own list call (`batchexecute`, the
  list rpc only, `GOOGLE_CONTACTS_READ_CALLS`) in the account's page
  (`browser/client.ts`), and the labels from the app page's initial data. The
  app gives no sync token and no tombstone, so each run reads the full list and
  absence never deletes a card. Removals are not proven. The local cards page (`/google-contacts`) includes disconnected
  retained cards and hides pending deletions.
  - 1 contact of another form (for example an id of another form) is set aside, and the other contacts of its page
    are stored (make-source-imports-resilient 6.2). The next full read is its retry: the contact is stored when the
    read gives it in its normal form, and it leaves the list when a read of the whole list no longer gives it. Many
    contacts of another form in 1 run still stop the account as a changed page.
  - 1 label with an empty name is skipped; nothing is set aside, because no contact depends on the label's name.
  - A list page that fails for ever stays a failure of the source. The pages before it stay committed, and the next
    run goes on from the committed page.
  - The Contacts row reads a failure from the sync status and the catalog of failure texts (6.3).
- Unit tests use test-only doubles (`google-calendar/testing/fakeCalendarApi.ts`);
  guard tests keep them out of production.
- Google Keep is not implementable for a personal account (the Workspace-only
  Keep API returned `invalid_scope`). Do not add a Keep source, fixture, scope or
  UI entry.
