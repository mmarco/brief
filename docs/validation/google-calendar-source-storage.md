# Google Calendar source storage implementation evidence

In progress for `openspec/changes/archive/2026-09-19-google-calendar-source-storage` (master
increment 6, Google Calendar portion). This report holds aggregates only:
counts, key names, statuses and booleans. It contains no event text, calendar
names, identifiers, addresses or tokens.

Google Calendar has no dev or e2e fixture, by the user's decision (design
decision 9). Live evidence comes from the authorized development account,
the test user on the Brief Dev consent screen.

## Read-only API probe (task 1.1), 2026-09-19

Run with `npm run probe:google-calendar`, after the user's go-ahead. The user
enabled the Google Calendar API, added `calendar.readonly` to the consent
screen, and cancelled one occurrence of a test series by hand. Every call was a
GET. Raw captures stay in the gitignored `seeds/google-calendar-fixture/probe/`.

### Runs

1. **21:12 UTC:** every Calendar call returned `403` with reason
   `SERVICE_DISABLED` (`accessNotConfigured`). The API was not yet enabled for
   the OAuth client's project. That run also showed that `include_granted_scopes=true`
   merged a scope the client had been granted earlier (`https://mail.google.com/`,
   full Gmail access) into the new credential. The user decided to drop
   `include_granted_scopes` from Brief's sign-in and the probe.
2. **21:21 UTC:** the first clean run. It covered the primary calendar only, and
   the test series was not on it.
3. **21:22 UTC:** the probe walked every calendar. The results below are from this run.

### Findings

| Question (design decision 5) | Observed |
| --- | --- |
| Granted scopes without `include_granted_scopes` | Exactly `gmail.readonly` and `calendar.readonly` |
| Primary calendar id equals the Gmail profile address | Yes |
| Calendar list | 5 calendars on one page; access roles: 4 owner, 1 reader; 1 primary. Entry keys include `accessRole`, `primary`, `selected`, `summary`, `timeZone` |
| `events.list` with `singleEvents`, `showDeleted`, `timeMin`/`timeMax` | `200`. Across all calendars: 103 confirmed, 1 cancelled; 41 all-day; 54 recurring occurrences; event types `default` and `fromGmail` |
| Endless series expanded inside the window | The test series (no `UNTIL`, one RRULE line) expanded into 54 occurrences, ending at the future edge |
| `nextSyncToken` on a bounded walk's last page | Returned (not used by the design) |
| `Date` response header, used for server time | Present |
| `updatedMin` combined with `timeMin`/`timeMax` | Works: `200` at 7 and 25 days |
| A too-old `updatedMin` | `410 updatedMinTooLongAgo` at 40 and 400 days. The limit lies between 25 and 40 days |
| A cancelled occurrence in the change query | Reported with `status: cancelled` in both the walk and the 7-day change query |
| Shape of a cancelled series occurrence | Carries its full details: summary, start, end, attendees, organizer, `originalStartTime`, `recurringEventId`, `updated`. The design had assumed it might carry only its id |
| A rejected page token | `400` with reason `invalid` |
| Series master through `events.get` | `200`, one recurrence line, no `UNTIL` |
| A "this and following" split | **Not observed**: no split was made. It stays a recorded risk (design Risks) |
| A deleted single event, rather than a cancelled occurrence | **Not observed** |

### Consequences for the design

- Decision 5 holds. `updatedMin` catch-up runs inside the window, and a `410`
  re-walks the window. A launch after more than about 25–40 days away therefore
  re-walks. That is expected and deletes nothing.
- The cancellation policy is unchanged. A cancelled occurrence that Brief never
  imported is still not stored, even though Google reports its details: the
  first walk sees such occurrences (`showDeleted`) and skips them.
- `fromGmail` events are ordinary Content with that event type.

## Recovery, fencing and safety evidence

- **Real process termination** (`src/main/googleCalendarCrash.test.ts`, task 5.7):
  the production driver was killed with SIGKILL in a plain OS process and in an
  Electron `utilityProcess` owned by `UtilityClient`. It was killed before a page
  committed (0 occurrences stored) and after one committed (2 stored). A rerun
  finished with all 6 occurrences, every record at revision 1, and no legacy
  `content` rows.
- **Disable race from a second SQLite connection:** after the first page
  committed, the parent disabled the account from its own connection. The child's
  next delivery was rejected, and the stored rows were byte-identical before and
  after.
- **Migration 017** (`src/db/googleCalendarMigration.test.ts`): a populated v15
  profile upgrades with every row, identity, `enabled` flag and generation kept,
  and `foreign_key_check` is empty. A failure injected late in the migration
  leaves the v15 schema and data intact, with foreign keys back on. A violation
  already in a profile does not block the upgrade; one the migration introduces
  does.
- **Read-only boundary** (`api-client.test.ts`): only GET is sent, on four fixed
  paths with fixed query keys. Tokens and addresses never appear in log lines.
- **No fixture** (`no-fixture.test.ts`): no production module imports the fake
  Calendar API; `BRIEF_GOOGLE_CALENDAR_FIXTURE` exists nowhere in `src`, `scripts`
  or `e2e`; and the Gmail fixture's sign-in never grants Calendar.
- **Shared dev bundle:** its CDHash was `7f3892f46fff82d8454807853cd62e63ea44a5fe`
  before and after every run. It was neither rebuilt nor re-signed: E2E ran
  through Playwright directly, skipping the `pretest:e2e` hook.

## Verification runs (2026-09-19)

- **`npm run check`:** passed.
- **`npm test`:** **195 files, 2,327 tests passed** (baseline before this change:
  180 files, 2,195 tests).
- **Full E2E** (`npm run build`, then `npx playwright test`; no Anthropic key, so
  real-model specs skipped): **81 passed, 45 skipped, 6 failed**. Every Google
  Calendar and Disconnect check passed:
  - `e2e/gmail-source-content.spec.ts`: a Gmail-only sign-in leaves Google
    Calendar at "Calendar access not granted" with Add Google Calendar, and
    Gmail keeps working.
  - `e2e/migrated-source-disconnect.spec.ts`: the Gmail Disconnect dialog names
    the Google account and both sources, and Google Calendar ends disconnected.
  - `e2e/qa-real-google-calendar.spec.ts`: skipped without its flag (task 9.4).

### Failures, all known before this change

None is new. Each was accepted by an earlier source change, and each expects
legacy Content or search behavior that the storage cutovers retired.

| Test | Cause | Owner |
| --- | --- | --- |
| `contact-docs.spec.ts:182` | Expects the legacy iMessage writer at boot | 7, 8–10 (accepted in v1.9.0.0) |
| `increment-11.spec.ts:152` | Expects new Apple Mail in legacy search | 8–10, 16 (accepted in v1.8.0.0) |
| `increment-12.spec.ts:126`, `:140`, `:147` | Expect Gmail in legacy Content and search | 8–10 (accepted in v1.7.0.0) |
| `increment-3.spec.ts:306` | Expects Gmail participants in legacy contact search | 8–10 (accepted in v1.7.0.0) |

## Spec-to-test coverage (task 9.5)

- **`source-storage`:**
  - registry and upgrade: `googleCalendarMigration.test.ts`;
  - identity (edits, two calendars, another account): `googleCalendar.test.ts`,
    `googleCalendarAccounts.test.ts`, `source-connector.test.ts`;
  - fidelity (zones, all-day, series, roles, descriptions, omitted attendees,
    context): `source-mapper.test.ts`, `probe-shapes.test.ts`;
  - repository (atomicity, replay, Contacts untouched, the shared acceptance
    suite for both scopes): `googleCalendar.test.ts`.
- **`source-sync`:**
  - shared sign-in: `googleConnection.test.ts`, `auth.test.ts`;
  - read-only boundary: `api-client.test.ts`;
  - walk, window, paging, calendar list, catch-up, cancellation and fencing:
    `source-connector.test.ts`, `googleCalendarCrash.test.ts`;
  - activation: `bootConnectors.test.ts`, `src/main/sources/google/status.test.ts`;
  - the Google group's keep/delete Disconnect: `sourceRetention.test.ts` (db and
    main), plus the two E2E specs above.
- **`content-inspection`:** `googleCalendarInspection.test.ts`,
  `CalendarDetail.test.ts`, `calendarTime.test.ts`,
  `ContentBrowserPage.test.ts`, and the Gmail E2E for the access-not-granted
  state.
- **Live:** "Today unchanged", and the live connect, Content, catch-up,
  cancellation and keep/delete flow, come from the real-account run below.

## Real-account run (task 9.4), 2026-09-19

`BRIEF_GOOGLE_CALENDAR_QA=1 npx playwright test e2e/qa-real-google-calendar.spec.ts`,
run after the user's go-ahead against the authorized development account. The profile was
isolated and launched through the shared bundle's LaunchServices wrapper; the
user consented twice and cancelled one occurrence by hand mid-run.
**Result: 1 passed (1.4 min).** The bundle CDHash was unchanged
(`7f3892f46fff82d8454807853cd62e63ea44a5fe`).

Two earlier attempts failed on the spec, not on Brief:
- **First attempt:** a test helper lost a closure variable. It now passes the
  value as an argument.
- **Second attempt:** the spec expected the occurrence cancelled before the run
  to be stored. The cancellation policy correctly skips a cancellation Brief
  never imported: Google reported it and Brief stored nothing for it. The spec
  now checks that, then asks the user to cancel another occurrence while it runs.

Aggregates only:

| Check | Observed |
| --- | --- |
| One sign-in from the Gmail row | Granted `gmail.readonly` and `calendar.readonly`; both sources enabled |
| First import | 103 occurrences from 5 calendars, all listed, in 2.1 s; 53 recurring occurrences with fetched series rules; 41 all-day |
| Cancelled before the first import | Not stored (0), as the policy requires |
| Cancelled after import (live) | Connect's catch-up kept the occurrence, marked cancelled with the time Brief learned it and its title and series intact. The count stayed at 103 |
| Catch-up volume | Cancelling one occurrence made Google report all 53 series occurrences as updated, so 53 records were revised |
| Content | Coverage and the cancelled count shown; a row opened to its detail with the time |
| Today | No Google Calendar rows |
| Relaunch | Boot resumed the enabled account; no duplicate `(calendar, event)` rows |
| Keep-Disconnect from the Calendar row | Both Gmail and Google Calendar stopped; after a relaunch, still disabled with all 103 occurrences retained |
| Reconnect from the Calendar row | A second consent re-enabled the same account; identities kept, no duplicates |
| Deleting Calendar's retained data alone | All occurrences removed; Gmail's retained messages kept |

## After merging `main` (Apple Notes source storage), 2026-09-19

`main` landed Apple Notes source storage as migration **016**, so it does not
collide with this change's **017**, whose `source_kinds` seed already lists
`apple-notes`. Re-verified on the merge:

- **`npm run check`:** passed.
- **`npm test`:** **205 files, 2,367 tests passed.**
- **Full E2E** (`npm run build`, then `npx playwright test`): **82 passed,
  46 skipped, 6 failed** — the same six accepted legacy failures listed above,
  none new. The bundle CDHash was unchanged
  (`7f3892f46fff82d8454807853cd62e63ea44a5fe`).

One test expectation changed: `googleCalendarMigration.test.ts` now expects both
016 and 017 to apply to its populated v15 profile.

Observation, not a defect: main's generic "rescan the search index after
Connect" also runs for Google Calendar, which qmd does not index. It is harmless
and goes away with qmd (increment 10).

For a live QA run, set `BRIEF_GOOGLE_CALENDAR_QA_ACCOUNT` to the authorized mailbox. If you enable the second-account check, set `BRIEF_GOOGLE_CALENDAR_QA_SECOND_ACCOUNT` to its distinct mailbox. Brief verifies each identity before import.
