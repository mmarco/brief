# Calendar data, end to end

> **Task 17.10 of `add-browser-session-sources` (2026-12) removed the local EventKit path of Apple Calendar.** Apple Calendar reads iCloud Calendar in the Brief-owned Chrome now; see [Apple Calendar](../sources/apple-calendar.md). The EventKit findings below are history.

> **Apple Calendar now has its own source storage (master increment 6, 2026-09-19):** [apple-calendar-source-storage.md](apple-calendar-source-storage.md) supersedes D26 B (`dec-939049f4`), D27 A (`dec-9c9addd2`) and §5's blanket `context: 'ambiguous'`. Occurrences live in `apple_calendar_*` tables (migration 020), the window is fixed at the past 730 days and the next 365, a deleted or canceled meeting is kept and marked instead of vanishing, and rows are classified by their counterparts. `dec-5aa0e00a`, `dec-426dcecb`, `dec-e53ad792`, D42 and D50 are retained. The Content-row behavior described below is what the legacy path did, and what a profile still sees until it reimports.
>
> **Historical target decisions superseded (SQLite master M4, 2026-09-18):** [The source foundation](new-model-source-contract.md) replaces QMD-only storage/search and Markdown collection ownership as the target. Search R2/D14/D44/D60/D69/D73 and Calendar D26/D27 no longer prohibit SQLite source tables, reconciliation or the later shared watch driver. Existing runtime details remain valid until cutover; D42, D50, source/card identity and safety behavior remain unchanged. This pointer does not claim QMD removal has shipped.

> **Google Calendar (master increment 6, 2026-09-19):** Google Calendar does not follow this document. It is a new-model source with its own tables, per-calendar occurrence identity (so `dec-5aa0e00a` does not carry over), a keep-and-mark cancellation policy and no fixture. See the change. Apple Calendar keeps the design below until its own source-storage change.

**Status:** implemented 2026-09-13 on `claude/calendar-data-plan-eng-63ed00`;
T6 (the opt-in real-EventKit spec) was dropped at ship; reviewed the same day
(`/plan-eng-review`). The review rewrote the design: Calendar is an ordinary
Content source.

**Goal:** Brief reads the user's Apple Calendar events, lists today's meetings
on Today, and finds meetings in search, handled exactly like Apple Notes, Apple
Mail, Gmail and iMessage.

**Direction (user, 2026-09-13):** no calendar-specific machinery. Each
occurrence is one Content row with every EventKit field in its body. Rows go
through the same `upsertBatch`, the same markdown store
(`content-md/apple-calendar/`) and the same qmd collection (`briefContent`),
appear in the existing Content search group and open at `/content/:id`.
Connect, Disconnect, when changes arrive (at launch and on Connect), history and
deletions behave as they do for the mail sources. `calendar_events` and
`event_contacts` are dropped; Today and meeting Briefs read Calendar Content rows.

**Three phases, each gated by `npm run check`, `npm test` and `npm run test:e2e`:**

1. **Investigate.** Name the reason Calendar ingests nothing, with log evidence. The only code change is diagnostic logging that stays.
2. **Fix ingestion.** Events arrive, and a missing or partial grant is loud instead of "connected, 0 events".
3. **Calendar as Content.** The connector emits Content rows, the calendar tables go, and Today and meeting Briefs read Content.

---

## 1. What we observed (2026-09-13, real profile on Brief-Dev.app)

| Evidence | Value |
|---|---|
| `preferences.json` `permissions.calendars` | `granted` |
| `[backfill] done #N apple-calendar` at every launch | `0 content, 0 contacts` in 32–48 ms |
| `calendar_events` rows | 0 |
| `apple-contacts` backfill in the same worker, same launch | 558 contacts in ~840 ms |
| `TCC.db` `kTCCServiceCalendar` for `dev.briefapp.local` | `auth_value=2` (allowed), set 2026-05-12 |
| Calendar keys in the installed `Brief-Dev.app/Contents/Info.plist` | only `NSCalendarsUsageDescription` |
| Bundle the backfill worker runs as | `Electron Helper.app`, `com.github.Electron.helper`; none of the four helper bundles has an `NSCalendars*` or `NSContacts*` key |
| `node-mac-permissions` calendar status | maps only Authorized, Denied and Restricted; `EKAuthorizationStatusWriteOnly` reads as `not determined` (`permissions.mm:258-267`) |
| `EKTypes.h` (macOS SDK) | `FullAccess = 3`, `WriteOnly = 4`; `Authorized` is an alias of `FullAccess` |
| macOS | 26.6.2 |

A 12-month EventKit query that finishes in under 50 ms, while Contacts in the
same worker takes most of a second, looks like an early exit or an empty store,
not a slow read. The worker got past `initialize()`, which throws on `denied`
(and `calendar.mm` maps write-only to `denied`), so the worker saw full access or
not determined.

## 2. Data flow

Today:

```
EventKit ─▶ calendar.mm FetchEventsInRange     new EKEventStore per call, no auth check
   ▼
AppleCalendarConnector                         now ± 6 months, one row per occurrence
   ▼  backfill utilityProcess (Electron Helper.app)
upsert.ts upsertCalendarEvent                  calendar_events + event_contacts, reconcileWindowedSource
   ▼
db/calendar.ts listTodayEvents ─▶ TodayPage    briefs.ts getMeetingBrief ─▶ meeting BriefCard
Not wired: watch(), search, qmd.
```

After this plan:

```
EventKit ─▶ calendar.mm            five-state status, every EventKit field, access error
   ▼
AppleCalendarConnector ─▶ ConnectorContent per occurrence (+ a stub contact for the organizer)
   │   id         apple-calendar:<externalId>:<occurrence>   (start ms; the date for all-day events; local date and time for floating ones)
   │   threadId   apple-calendar:<externalId>                (a series groups like a mail thread)
   │   timestamp  start          title, preview, body (every field as text, then notes)
   │   participantIdentifiers    organizer + attendee emails, self excluded
   │   metadata   { endMs, location, allDay, url, timeZone, organizer, attendees, calendar, ... }
   ▼  backfill worker (or main, if Phase 1 shows the helper cannot read Calendar)
upsertBatch ─▶ content (+ metadata_json) + content_contacts ─▶ content-md/apple-calendar/<slug>-<hash16>.md
   ▼                                                                ▼
listTodayEvents / getMeetingBrief (source = 'apple-calendar')     qmd briefContent ─▶ Content group ─▶ /content/:id
```

---

## 3. Phase 1: investigate

### Hypotheses

| # | Hypothesis | Check | Confirms it |
|---|---|---|---|
| H1 | The missing `NSCalendarsFullAccessUsageDescription` leaves Brief-Dev without readable events on macOS 14+ | `[calendar] fetch` line in main: raw status, calendars count, raw events | status reads full access, calendars exist, events 0 |
| H2 | The worker runs as `Electron Helper.app`, whose plist has no Calendar keys and whose bundle ID differs, so EventKit refuses it | compare the worker's `[calendar] fetch` line with main's (`BRIEF_BACKFILL_IN_PROCESS=1`) | events in main, none in the worker |
| H3 | A fresh `EKEventStore` has no calendars loaded when the query runs | calendars and sources counts; retry once after `refreshSourcesIfNecessary` | 0 calendars on the first call, more after a refresh |
| H4 | The data really is empty | compare with Calendar.app | Calendar.app is empty too |
| H5 | `granted` in `preferences.json` is stale | raw status against the stored value | they disagree |

### Instrumentation (stays after the fix)

- **Native diagnostics.** `calendar.mm` exposes the raw `EKAuthorizationStatus` integer and the calendars and sources counts of the store the fetch uses.
- **A `[calendar] fetch` line on every fetch:** process (`main` or `worker`), raw status integer and name, calendars, sources, window, raw events, mapped rows, distinct ids and detached occurrences. Titles, attendees, locations and notes never reach the log; a unit test pins that.
- **The event count in the `[backfill] done` line,** until Phase 3 makes calendar rows plain content.

### Procedure

1. Add the instrumentation, `npm run rebuild:electron`, `npm run dev`, and read `~/Library/Logs/Brief-Dev/main.log`.
2. Relaunch with `BRIEF_BACKFILL_IN_PROCESS=1` (forwarded by `scripts/dev-launch.cjs`) and compare (H2).
3. If H1, add the key locally, rebuild the bundle and Connect again. A TCC reset changes the user's privacy settings, so ask before any `tccutil reset Calendar dev.briefapp.local`.

**Exit criteria:** the cause is named with log lines as evidence, recorded in a
"Findings" section appended to this document.

### Findings (2026-09-13)

**Cause: the Calendar TCC grant is bound to an old ad-hoc code signature (H6).**

- In Brief-Dev's own main process (`BRIEF_BACKFILL_IN_PROCESS=1`):
  `[calendar] fetch process=main status=0 (notDetermined) calendars=0 sources=0 window=2026-03-18..2027-03-13 raw=0 mapped=0 distinct=0 detached=0`.
  The worker run on the launch before logged `done #5 apple-calendar: 0 content, 0 contacts, 0 events`, so main and worker agree and H2 is ruled out. (The worker's own `[calendar] fetch` line never reaches `main.log`; utilityProcess output is lost under `open`, TODOS P1.)
- `TCC.db` `kTCCServiceCalendar` for `dev.briefapp.local`: `auth_value=2`, modified 2026-05-12, code requirement `cdhash H"c310e5826498558f7ef22ad386d59ff81791fe5c"`.
- The installed Brief-Dev.app, rebuilt 2026-09-12 21:16 for Electron 44.3.0: designated requirement `cdhash H"6e15bf606e3bffde2c1b99327783b0a87f34e476"`.
- `kTCCServiceAddressBook` was re-granted 2026-09-13 01:48 against `cdhash H"6e15bf60…"`, which is why Contacts reads 558 contacts from the same worker while Calendar reads nothing.
- `preferences.json` still says `calendars: granted` (H5 confirmed): boot runs the Calendar backfill, `initialize()` lets `notDetermined` through, and EventKit answers with an empty list.

**What it means.** An ad-hoc signature has no identity except its cdhash, so macOS binds each TCC grant to one exact build of Brief-Dev.app. Any rebuild of the bundle (an Electron bump, a new Info.plist key) silently orphans the grants made against the old build. CLAUDE.md core rule #6 says grants persist across rebuilds; they persist only while the bundle itself is not rebuilt.

**The other hypotheses.** H1 still matters for recovery: `askForCalendarAccess('full')` needs `NSCalendarsFullAccessUsageDescription` on macOS 14 and newer (node-mac-permissions README), so the key goes in before the re-grant. H3 was not observed separately: zero calendars follows from having no access. H4 was not needed.

**Recovery (2026-09-13, Phase 2 exit met).** `scripts/build-dev-app.sh` and `electron-builder.yml` gained `NSCalendarsFullAccessUsageDescription`; the rebuild re-signed Brief-Dev.app (cdhash `7f3892f4…`) and, as predicted, orphaned the Contacts and Full Disk Access grants, which were re-approved. In Settings, Apple Calendar still read "Connected" with no grant (the T4 bug), so it took Disconnect then Connect to reach the prompt:
`[calendar] requestCalendarAccess: rawStatus=not determined mapped=unprompted` → `prompt outcome: raw=authorized mapped=granted` → `[backfill] done #12 apple-calendar: 0 content, 0 contacts, 52 events, 132ms`.
The fetch ran in the backfill worker (Electron Helper.app), so a helper process reads Calendar under the app's grant: H2 is ruled out for good, and Calendar keeps backfilling in the worker like every other source.

**Second defect, found on the first real Phase 3 run (2026-09-13).** After migration 008, `done #5 apple-calendar: 52 content` looked right, but every row had an empty calendar title, no account, no participants and an id of the form `apple-calendar::<externalId>:<startMs>`. `FetchEventsInRange` created its `EKEventStore` inside the GCD block and handed only the event array to the `ThreadSafeFunction`; `BlockingCall` queues the conversion, the block returned, and ARC released the store. An EKEvent holds its store weakly and reads calendar, attendees and organizer through it, while title and dates are cached on the event. The store now travels to the conversion with the events, and `mapRawEvent` skips an event with no `calendarIdentifier`. Relaunched: 52 rows with full ids across Birthdays (6, Other), Home (1, iCloud) and US Holidays (45, Subscribed Calendars). None of them has attendees or an organizer, and that is the data: no calendar on this profile holds an invitation. The 52 rows with broken ids stay until Calendar is disconnected, like any row whose id changed.

---

## 4. Phase 2: fix ingestion

### Per cause

- **H1:** add `NSCalendarsFullAccessUsageDescription` to `scripts/build-dev-app.sh` (`SET_OR_ADD` and `REQUIRED_PLIST_KEYS`) and `electron-builder.yml` `mac.extendInfo`; keep `NSCalendarsUsageDescription`. Document the re-grant recipe in `docs/BUILD.md`.
- **H2:** run the calendar backfill in main (the path fixtures already take through `fixtureActiveFor`), or add the Calendar keys to the helper plists in `build-dev-app.sh`, whichever the Phase 1 logs support.
- **H3:** call `refreshSourcesIfNecessary` and retry once when the store reports zero calendars.

### In every case

- **One status source (4A).** `calendar.mm` `getAuthStatus` returns `fullAccess`, `writeOnly`, `denied`, `restricted` or `notDetermined`. `permission.ts` reads status from the binding; `node-mac-permissions` only shows the prompt. Write-only maps to `denied` with its own Settings copy: "Brief can add events but not read them. Allow Full Access in System Settings."
- **Loud failures.** The connector throws `CalendarAccessError` unless status is `fullAccess`, in `initialize()` and before every fetch (EventKit itself answers with an empty list), and logs a `[calendar] refused` line with the raw status. Boot and Connect map it to `permission-denied`, so a stale `granted` in prefs never reads as "Connected".
- **Stable ids (19C, superseded by `dec-5aa0e00a`).** Row ids are `apple-calendar:<externalId>:<occurrence>`: the start in ms for a timed event with a zone, the event's date for an all-day event, and the local date and time for a timed floating event. The calendar stays out of the id because a full calendar sync loses `calendarIdentifier`, so one invite on two calendars is one row.
- **No watch driver.** Like every other source, changes arrive at launch and on Connect.

### Tests

- `permission.test.ts`: the five states, the write-only copy, the prompt only on `notDetermined`.
- `connector.test.ts`: `initialize()` and the fetch refuse `writeOnly`, `denied`, `restricted` and `notDetermined` with `CalendarAccessError` (**regression:** the existing "does NOT auto-prompt on notDetermined" test flips).
- `connectorCopy.test.ts`: the write-only copy.
- Boot and Connect map `CalendarAccessError` to `permission-denied` (**regression:** stale `granted` prefs never show Connected).
- ~~`e2e/qa-real-calendar.spec.ts`, opt-in with `BRIEF_CALENDAR_QA=1`, on Brief-Dev.app: Connect, Calendar rows above zero, Today lists today's meetings. A CLAUDE.md Testing line documents it.~~ Dropped at ship (T6).

**Exit criteria:** on the real profile the log shows events above zero and Today
lists today's meetings.

---

## 5. Phase 3: Calendar as Content

### The row

- **The native binding reads every EventKit field:** `URL`, `timeZone`, `structuredLocation.title`, the organizer and each attendee (`name`, email, `participantStatus`, `participantRole`, `participantType`, `isCurrentUser`), the calendar title and its `source.title`, `availability`, `status`, `isAllDay`, `isDetached`, `hasRecurrenceRules`, `creationDate`, `lastModifiedDate` and `notes`. EventKit has no public read API for an event's video-conference details, so links come from `URL` and `location`.
- **`event-mapper.ts` returns `{ content, contacts }`,** the Apple Mail mapper's shape:
  - `id` and `threadId` as in §2; `timestamp` is the start; `title` (or `(untitled)`); `preview` is when and where.
  - `body` (`bodyFormat: 'text'`): one labelled line per field (When, Where, Link, Organizer, Attendees with their responses, Calendar, Status, Availability, Repeats), then the notes.
  - `participantIdentifiers`: organizer and attendee emails, self excluded. A stub `ConnectorContact` for the organizer when it has a name, the way Apple Mail stubs a sender; attendees link only to contacts Brief already knows (ship review, `dec-426dcecb`).
  - `metadata`: the structured fields Today and meeting Briefs read (D27).
  - `context: 'ambiguous'`; canceled occurrences are skipped, as today.
- **`ConnectorContent` gains optional `metadata`;** `upsertContent` writes `metadata_json` and updates it on conflict.

### Removed

- `ConnectorCalendarEvent`, `ConnectorBatch.calendarEvents`, `CalendarBatch.calendarWindow`, `upsertCalendarEvent`, `reconcileWindowedSource` and their tests. This retires `dec-3c8478f1`.
- `getEvent`, `listEventAttendees`, `brief:getEvent` and its preload method, which nothing calls.
- A meeting cancelled or deleted after import stays, the way a deleted email does.

### Migration 008

```sql
ALTER TABLE content ADD COLUMN metadata_json TEXT;
DROP TABLE event_contacts;
DROP TABLE calendar_events;
DELETE FROM briefs WHERE entity_type = 'meeting';
DELETE FROM brief_jobs WHERE entity_type = 'meeting';
```

Meeting Briefs keyed on the old event ids are orphaned by the id change, and the
next backfill re-imports every occurrence as content.

### Readers moved onto Content

- `db/calendar.ts` `listTodayEvents(db, nowMs)`: `content` rows with `source = 'apple-calendar'` in the local-day window, `end` and `location` from `json_extract(metadata_json, …)`, attendees through `content_contacts`. `TodayEvent` is unchanged.
- `briefs.ts` `getMeetingBrief` and the meeting branch of `getBriefInputs`: title and start from the content row, attendees from `content_contacts`, the meeting's own row excluded from the shared rows.
- `orchestrator.ts` meeting jobs: `SELECT id FROM content WHERE source = 'apple-calendar' AND timestamp >= ?`. The `dec-21ad3022` marker moves with the query.
- `db/index.ts` `getStats().calendarEvents` counts Calendar content rows; the DebugPage label follows.

### What comes for free

- **Disconnect:** `wipeAppleCalendarData` becomes `wipeContentSourceData(db, 'apple-calendar', bodies)`, followed by the existing contact-document refresh and `forget()`.
- **Unchanged:** Clear index, the boot `pruneOrphans`, the corpus converter, contact documents, the embed loop and the Content search leg.
- **Renderer:** `'apple-calendar'` joins `RowContentSource`, and `SOURCE_STYLES` gets a Calendar entry.

### Tests

- `event-mapper.test.ts`: every field in body and metadata, the id and `threadId`, stub contacts, self excluded, canceled skipped, all-day events.
- `connector.test.ts`: batches carry content and contacts and no `calendarEvents`.
- `upsert.test.ts`: `metadata_json` written and updated on conflict, NULL for other sources.
- `calendar.test.ts`: every existing `listTodayEvents` case ported to content rows (**regression**), plus end and location from metadata and other sources ignored.
- `briefs.test.ts`: the meeting Brief and its inputs from a calendar content row (**regression**, ported).
- `orchestrator.test.ts`: meeting jobs come from calendar content.
- `migration.test.ts`: 008 on a fresh database and on a populated v7 database.
- `disconnect.test.ts`: the Calendar wipe removes content rows, identifiers, orphan stub contacts and markdown files; other sources survive.
- `qmd-fixture-integration.test.ts`: a calendar row is found through `search()` by title and by attendee name.
- `e2e/increment-8.spec.ts`, with a fixture that gains a recurring series, notes and the new fields: Connect, Today lists the 1:1, a fixture meeting title returns a Content row with source `apple-calendar`, then Disconnect leaves a count of 0 and no search hit (checked after `contentStatus === 'ok'`).

**Exit criteria:** on the real profile, Today lists today's meetings, and
searching a meeting title or an attendee's name returns the meeting in Content.

---

## 6. What already exists

| Need | Existing code | Plan |
|---|---|---|
| Markdown file per item, per-source directory, sidecar | `src/main/contentBodyStore.ts` | reused unchanged |
| Indexing, search, Disconnect purge | qmd `briefContent`, `search.ts` content leg, `QmdClient.forget()` | reused unchanged |
| Attendees linked to people | `participantIdentifiers` → `content_contacts` in `upsertContent` | replaces `event_contacts` |
| People not in Contacts | stub contacts in the Apple Mail mapper | mirrored |
| Occurrences of one series | `threadId`, as mail threads use it | reused |
| Per-source wipe | `wipeContentSourceData` in `src/db/disconnect.ts` | reused |
| Structured per-source extras | `contacts.metadata_json` | mirrored as `content.metadata_json` |
| In-process fixture backfill | `fixtureActiveFor` in `src/main/index.ts` | reused |
| Today and meeting Briefs | `listTodayEvents`, `getMeetingBrief` | re-pointed at content rows |

## 7. Failure modes

| Path | Realistic failure | Test | Handled | User sees |
|---|---|---|---|---|
| grant | Add Events Only, or no full-access key | permission and connector units | `CalendarAccessError` | "Allow Full Access" or permission denied, never "Connected" |
| worker bundle | the helper cannot read Calendar | Phase 1 comparison | fetch in main or helper keys (Phase 2) | events arrive |
| store | calendars not loaded on the first query | diagnostics counts | refresh and retry if H3 | events arrive |
| store lifetime | the store is released before events are converted: empty calendar, no participants | mapper unit (skip); real run only for the binding | store kept alive through conversion; mapper skips events with no `calendarIdentifier` | raw > mapped in the fetch line, never rows with a broken id |
| stale prefs | `granted` in prefs, not determined in macOS | regression unit | `initialize()` refuses | error pill |
| one invite on two calendars, or a full calendar resync | duplicate rows, since nothing deletes a row whose id changed | mapper unit | the calendar is left out of the id (review, `dec-5aa0e00a`) | one row |
| a trip across time zones | every all-day event gets a new start instant | mapper unit | all-day and floating events key on their local date | one row |
| a recurring series in search | every occurrence fills the result slots | search unit | one hit per series, the occurrence nearest now | one hit |
| an ambiguous meeting in a Brief | its title reaches a cloud tier | briefs unit | the meeting row's context routes the Brief | Tier 0 |
| cancelled after import | the old row stays | none (accepted, same as deleted mail) | edits re-import on the next backfill | the meeting until Disconnect or Clear index |
| upgraded profile | old meeting Briefs orphaned | migration test | deleted by 008 | Briefs regenerate |
| notes with dial-in codes | indexed locally | none new | `ambiguous` → Tier 0 only | nothing leaves the Mac |
| upcoming meetings | future timestamps sort first in contact timelines and "Recent conversations" | contact-doc unit | accepted | upcoming meetings on top |

No critical gaps: every silent case above is behavior the user chose to match the other sources.

## 8. NOT in scope

- **Watching Calendar for live changes.** No source is watched today; changes arrive at launch and on Connect.
- **The calendar-specific search design.** No Meetings group, `/event/:id` screen, `briefEvents` collection, per-series documents or multi-collection unified search; the review retired all of them.
- **Removing meetings cancelled or deleted after import.** Other sources keep deleted items too.
- **A per-connector event count in Settings.** No other source shows one.
- **Hardened-runtime entitlements for signed builds.** Accepted shortcut `dec-39ee7f18`, marked in `electron-builder.yml`.
- **Everything beyond reading events.** No creating, editing or deleting events, no Reminders, no non-EventKit calendars, no free/busy.

## 9. Review decisions

| Decision | Status | Id |
|---|---|---|
| All three phases on this branch | kept | — |
| Calendar status only from Brief's native binding (4A) | kept | `dec-a93e7536` |
| Collision-proof event ids (19C) | superseded by the pre-landing review: calendar left out of the id, all-day events keyed on their date | `dec-5aa0e00a` |
| Meeting Briefs count the meeting row's context (review) | kept | `dec-e5d40963` |
| Who may rename a contact: Apple Contacts always, a sender's own name unless in the Address Book, an invite never (ship review) | kept, supersedes `dec-430ebc95` | `dec-e53ad792` |
| Only the organizer becomes a stub contact (ship review) | kept | `dec-426dcecb` |
| A collapsed series fills from one 2x search ask (ship review) | accepted shortcut | `dec-1a3a1039` |
| Attendee links are add-only on re-import (ship review) | accepted shortcut | `dec-c1278fb4` |
| One search hit per recurring series (review) | kept | `dec-eb4153df` |
| Brief windows and contact documents without an upper time bound (review) | accepted shortcut | `dec-320080c7` |
| One Content row per occurrence (D1) | kept | `dec-4c5f6973` |
| Calendar is an ordinary Content source; calendar tables dropped (D26 B) | kept | `dec-939049f4` |
| Structured fields in `content.metadata_json` (D27 A) | kept | `dec-9c9addd2` |
| No hardened-runtime entitlements (3C) | accepted shortcut | `dec-39ee7f18` |
| First-slice reconcile (6C) | retired: the reconcile was deleted with `calendar_events` | `dec-3c8478f1` |
| A meeting Brief job for every upcoming occurrence (10B) | accepted shortcut, moves to the content query | `dec-21ad3022` |
| Unified search (1A), watch driver (2A, 13A), coalescer (5A), shared doc store (7A), series parsing (8B), watch tests (9B), scoped rescan (11A), watch Brief enqueue (12B), calendar history (14B), Disconnect race (15C), `/event` screen (D4), `briefEvents` (D3) | retired by D26 B | superseded in the decision ledger |

## 10. Test coverage

The coverage map from the review (2026-09-13), before implementation. The /ship coverage audit in the pull request reports what was delivered.

```
CODE PATHS                                                     USER FLOWS
[+] native calendar.mm                                         [+] Connect Calendar
  ├── [GAP] [→E2E opt-in] five-state status, diagnostics         ├── [★★  TESTED] fixture → Today — increment-8.spec.ts
  └── [GAP] [→E2E opt-in] every EventKit field                   └── [GAP] [→E2E opt-in] real EventKit → rows > 0
[+] permission.ts                                              [+] Search a meeting
  ├── [GAP] status from the binding; prompt only when unset       └── [GAP] [→E2E] title → Content row → /content/:id
  └── [GAP] write-only → denied + copy                         [+] Disconnect Calendar
[+] connector.ts                                                 └── [★★  TESTED] rows gone; [GAP] files + search [→E2E]
  ├── [REGRESSION] initialize refuses notDetermined            [+] Error states
  ├── [GAP] CalendarAccessError from the fetch                    ├── [GAP] write-only → Settings copy
  └── [GAP] fetch log line carries no titles or notes             └── [REGRESSION] stale granted prefs → never Connected
[+] event-mapper.ts
  ├── [★★★ TESTED] canceled, resources, self, dedupe (ported to the content shape)
  └── [GAP] body lines, metadata, threadId, stub contacts, occurrence ids
[+] upsert.ts                 [GAP] metadata_json insert and update, NULL for other sources
[+] migration 008             [GAP] fresh + populated v7 upgrade
[+] db/calendar.ts            [REGRESSION] listTodayEvents cases ported to content rows
[+] briefs.ts meeting         [REGRESSION] meeting Brief and inputs ported
[+] orchestrator.ts           [GAP] meeting jobs from calendar content
[+] disconnect.ts             [GAP] calendar content, identifiers and files wiped
[+] contentSourceStyles.ts    [GAP] Calendar style

COVERAGE: 4/25 paths tested today  |  REGRESSIONS: 4  |  GAPS: 21 (3 E2E)
```

## 11. Parallelization

Sequential implementation, no parallelization opportunity: Phase 1 needs the real
app, and Phases 2 and 3 both rewrite the native binding, the connector, the
mapper and the upsert path.

## 12. Implementation tasks

- [x] **T1 (P1, human: ~2 h / CC: ~20 min)**: native diagnostics, the `[calendar] fetch` line, the event count in `[backfill] done`.
  - Files: `src/connectors/apple-calendar/native/src/calendar.mm`, `native/index.ts`, `connector.ts`, `src/main/index.ts`, tests
  - Verify: `npm test`; the log line on Brief-Dev.app
- [x] **T2 (P1, human: ~2 h / CC: ~30 min)**: run H1–H5 on the real profile and append "Findings".
  - Verify: evidence recorded; ask before any `tccutil reset`
- [x] **T3 (P1, human: ~2 h / CC: ~20 min)**: the ingestion fix for the confirmed cause.
  - Files: `scripts/build-dev-app.sh`, `electron-builder.yml`, `src/main/index.ts`, `docs/BUILD.md`
  - Verify: events above zero on the real profile
- [x] **T4 (P1, human: ~3 h / CC: ~30 min)**: five-state status from the binding, `CalendarAccessError`, Settings copy, boot and Connect mapping.
  - Files: `calendar.mm`, `native/index.ts`, `permission.ts`, `connector.ts`, `src/main/index.ts`, `src/renderer/src/lib/connectorCopy.ts`, tests
  - Verify: `npm test`
- [x] **T5 (P1, human: ~1 h / CC: ~10 min)**: collision-proof ids.
  - Files: `event-mapper.ts`, tests, `e2e/increment-8.spec.ts`
- ~~**T6 (P2, human: ~2 h / CC: ~20 min)**: `e2e/qa-real-calendar.spec.ts` behind `BRIEF_CALENDAR_QA=1`, plus the CLAUDE.md Testing line.~~ Dropped at ship (2026-09-14): the real EventKit path was checked by hand on the real profile.
- [x] **T7 (P1, human: ~1 day / CC: ~1 h)**: every EventKit field in the binding; the mapper emits `ConnectorContent`, stub contacts and metadata; the connector yields content batches.
  - Files: `calendar.mm`, `native/index.ts`, `event-mapper.ts`, `connector.ts`, `src/shared/types.ts`, tests
- [x] **T8 (P1, human: ~4 h / CC: ~40 min)**: migration 008 and `metadata_json` in `upsertContent`; remove the calendar-event contract, upsert and reconcile.
  - Files: `src/db/migrations/008_calendar_as_content.sql`, `src/index/upsert.ts`, `src/shared/types.ts`, `src/main/backfill-protocol.ts`, `src/index/orchestrator.ts`, tests
- [x] **T9 (P1, human: ~4 h / CC: ~40 min)**: Today, meeting Briefs, meeting jobs and stats on content rows; remove `brief:getEvent`.
  - Files: `src/db/calendar.ts`, `src/db/briefs.ts`, `src/index/orchestrator.ts`, `src/db/index.ts`, `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/src/pages/DebugPage.tsx`, tests
- [x] **T10 (P1, human: ~1 h / CC: ~15 min)**: Disconnect and Clear index through the content path.
  - Files: `src/db/disconnect.ts`, `src/main/index.ts`, tests
- [x] **T11 (P2, human: ~1 h / CC: ~10 min)**: the Calendar source style.
  - Files: `src/shared/types.ts`, `src/renderer/src/components/contentSourceStyles.ts`
- [x] **T12 (P1, human: ~4 h / CC: ~40 min)**: fixture series and fields; e2e search and Disconnect; qmd integration case.
  - Files: `src/main/index.ts` (`createCalendarFixture`), `e2e/increment-8.spec.ts`, `src/main/qmd-fixture-integration.test.ts`
- [x] **T13 (P2, human: ~2 h / CC: ~20 min)**: docs.
  - Files: `CLAUDE.md` (key files, carry-overs), `docs/ARCHITECTURE.md`, `docs/CONNECTORS.md`, `docs/VOCABULARY.md`, `TODOS.md`

## GSTACK REVIEW REPORT

| Review | Trigger | Why | Runs | Status | Findings |
|--------|---------|-----|------|--------|----------|
| CEO Review | `/plan-ceo-review` | Scope & strategy | 0 | — | — |
| Codex Review | `/codex review` | Independent 2nd opinion | 1 | issues_found (Claude subagent; Codex not installed) | 10 findings; 4 raised as tensions and resolved, 1 built now (event ids), 3 already decided |
| Eng Review | `/plan-eng-review` | Architecture & tests (required) | 1 | CLEAR (PLAN) | 15 issues, 0 critical gaps; mode SCOPE_REDUCED (Calendar redesigned as an ordinary Content source) |
| Design Review | `/plan-design-review` | UI/UX gaps | 0 | — | — |
| DX Review | `/plan-devex-review` | Developer experience gaps | 0 | — | — |

**Suppressed findings (confidence below 7, kept for calibration):**
- Whether EventKit checks the usage key in a helper process's own bundle at read time (5/10). Phase 1 H2 measures it.
- Whether a utilityProcess drains `NSOperationQueue mainQueue` for change notifications (5/10). Moot: no watch driver.

**VERDICT:** ENG CLEARED — ready to implement.

NO UNRESOLVED DECISIONS
