# Apple Calendar source storage (master increment 6, Apple portion)

> **Task 17.10 of `add-browser-session-sources` (2026-12) removed the local EventKit reader, its native binding and the Calendars permission that this document describes.** Apple Calendar reads iCloud Calendar in the Brief-owned Chrome now; see [Apple Calendar](../sources/apple-calendar.md). Migration 020's tables, the occurrence identity, the fixed window and keep-and-mark still apply.

> Supersedes, for Apple Calendar, the target decisions in
> [calendar-data.md](calendar-data.md): D26 B (`dec-939049f4`, Calendar as an
> ordinary Content source with no calendar tables), D27 A (`dec-9c9addd2`,
> `content.metadata_json` as the authoritative structured store), §5's blanket
> `context: 'ambiguous'` for every row, and D3 in
> INCREMENT_8.md (the rolling ±6-month window). The
> historical documents stay as evidence of what shipped. Retained unchanged:
> `dec-5aa0e00a` (occurrence identity), `dec-426dcecb` and `dec-e53ad792`
> (which hold trivially here — this path writes no Contacts), D42 and D50.
> D50 is superseded (retain-deleted-source-records, 2026-10-18): Ask evidence is owned by source versions; Keep keeps it, Delete from Brief and account Delete remove it and its citations show Deleted from Brief, while questions and answers stay. See [Ask](../ask.md) and source record lifecycle.

Change: apple-calendar-source-storage.
Evidence: validation.

## What this is

Apple Calendar was the last Content-producing source on the legacy model: since
migration 008 each EventKit occurrence was a `content` row with its structured
fields in `metadata_json`. It now has its own tables (migration 020), its own
typed connector and driver, and its own detail view.

```
EventKit (read-only)
  └─ listCalendars() ─────────▶ accounts (EKSource) and their calendars
  └─ fetchEventsInRange(slice, account's calendars)
        └─ source-mapper ▶ apple-calendar payload ▶ SourceIngestion
              └─ apple_calendar_events / _participants / _series / _calendars
                    └─ Content (list, detail) — and nothing else yet
```

## Identity

- **An account is one EventKit source (`EKSource`)**: iCloud, an Exchange
  account, a CalDAV account such as a Google calendar added to macOS, or the
  local On My Mac store. Key: `calendar-account:<EKSource.sourceIdentifier>`.
  The title is a label only. An account removed and re-added in macOS gets a new
  identifier and is a new account (`gstack-shortcut(dec-4a1c7b90)`).
- **An occurrence is `[calendarItemExternalIdentifier, occurrenceKey]`**, scoped
  to its account. The occurrence key is the existing rule, now owned by
  `src/connectors/apple-calendar/occurrence.ts` and shared with the legacy
  mapper: the start instant for a timed zoned event, the date for an all-day
  event, the local date and time for a floating one.
- **The calendar is a field, not identity** (`dec-5aa0e00a`): a full calendar
  resync replaces `calendarIdentifier`. One invitation on two calendars of one
  account stays one record.

## All-day dates (fix-all-day-calendar-dates)

- **The dates are EventKit's own notation, read by the binding.** For an
  all-day event `calendar.mm` reports `startDay` and an exclusive `endDay`
  (`YYYY-MM-DD`), computed with a Gregorian calendar in the event's zone or,
  when it has none (the usual case), the process default zone: the zone
  EventKit resolved the dates with. The TS layer never works a date out of
  `startMs`/`endMs`, and refuses an all-day event without them.
- **EventKit ends an all-day event at 23:59:59 of its last day.** The binding's
  `endDay` is the day after the one holding `endDate − 1 ms`, right for that end
  and for a next-midnight end alike. The previous mapper read the 23:59:59
  instant's date as the exclusive end, so every Apple all-day event had
  `end_date = start_date` and matched no day in Today (real profile,
  2026-09-27: 143 of 143). Migration 047 moved every stored Apple all-day end that equalled its start
  forward one day.
- **Ordering:** an all-day occurrence's `timestamp` is the all-day date key,
  the start date as UTC midnight (`src/shared/web/allDayDate.ts`), which no
  zone moves. Readers show the date alone and filter it by start date.
- **Identity is unchanged:** `occurrenceKey` uses `startDay`, the date the old
  rule derived from `startMs` in the worker's zone.

## Acquisition

- **Window:** `[now − 730 d, now + 365 d)`, matching Google Calendar, walked in
  30-day slices oldest first, one scoped `fetchEventsInRange` per slice. Each
  slice's checkpoint commits with its records, so an interrupted run resumes.
- **Catch-up:** EventKit has no changed-since query, so a later run re-walks the
  window (local and idempotent: an unchanged payload produces no revision;
  attendees are sorted into one locale-independent order because EventKit
  reorders them across launches) and
  imports whatever the moving future edge reached
  (`gstack-shortcut(dec-1b83c6ef)`).
- **Access:** only `fullAccess` reads events. Anything else refuses before the
  first read, with the raw status, because EventKit answers a process without
  access with an empty list rather than an error.
- **Process:** the connector, the binding and the driver run in the backfill
  worker; main owns Settings, the prompt, Disconnect and IPC, and never holds an
  EventKit object.

## Keep and mark, never delete

EventKit cannot report a deleted event: it simply stops appearing. So:

- an occurrence EventKit reports `canceled` is kept, marked, with the time Brief
  learned it;
- an occurrence a **verified, complete, non-empty** walk no longer returns is
  kept and marked `removed_at`, with the time Brief learned it;
- an empty, partial, failed, refused or fenced walk marks nothing, and an
  occurrence outside the walk's own window is never touched;
- seeing an occurrence again clears the mark.

The shared snapshot contract reconciles by DELETING unseen records, which is the
opposite of this policy, so the connector emits ordinary `batch` envelopes and
the driver owns the marking pass. Sightings are recorded through
`SourceRepository.sighted`, added for this source: it runs inside the publishing
transaction for every upsert, changed or not, so an unchanged occurrence still
counts as seen and a crash cannot lose a sighting.

## Storage (migration 020)

Additive: `apple-calendar` is already a registered source kind (017), so no
table is rebuilt, foreign keys stay on, and no cursor reset is needed. Tables:
`apple_calendar_calendars`, `apple_calendar_events`,
`apple_calendar_event_participants`, `apple_calendar_series`,
`apple_calendar_account_state`. `removed_at` and `last_seen_walk` belong to the
walk, not to the payload, so marking never creates a revision.

Recurrence rules are serialized from `EKRecurrenceRule`'s structured fields into
RFC 5545 `RRULE` lines by `recurrence.ts`; a rule it cannot express completely is
stored as `unavailable` rather than partially.

## Content only, and what that costs

New Apple Calendar data appears in Content and nowhere else. Once every enabled
account's first walk completes, the legacy `apple-calendar` Content rows retire
source-wide (`src/main/appleCalendarRetirement.ts`), and from then on **Today,
meeting Briefs, Search, Ask, contact pages and contact documents have no Apple
Calendar data** until their own increments (8–10, 16). That is the user's
decision, recorded in TODOS.md and stated in the CHANGELOG. Master increment 6's
"Today/Brief input queries tested" acceptance stays open.

## Disconnect

Apple Calendar joins the keep/delete Disconnect, per calendar account: each
account is disabled and fenced on its own, deletion removes only that account's
occurrences, series, calendars and state, and the legacy Content rows are wiped
only when every account goes. Saved chats keep their copies (D50), and the
macOS grant is the user's to revoke. Superseded (retain-deleted-source-records, 2026-10-18): Ask evidence is owned by source versions; Keep keeps it, Delete from Brief and account Delete remove it and its citations show Deleted from Brief, while questions and answers stay. See [Ask](../ask.md) and source record lifecycle.

## No fixture

There is no `BRIEF_*_FIXTURE` for Apple Calendar and nothing in the product can
fake a calendar: `createCalendarFixture()` and `BRIEF_CALENDAR_FIXTURE` are
deleted, and `no-fixture.test.ts` fails if they come back or if production code
imports the test-only EventKit stub. Units drive that stub; flow evidence is the
real-store run in validation.

## Accepted shortcuts

| Shortcut | Cost |
|---|---|
| `gstack-shortcut(dec-4a1c7b90)` | An account re-added in macOS becomes a second source account with duplicate occurrences; the user connects the new one and deletes the old one's data. |
| `gstack-shortcut(dec-9f2e5d14)` | Rescheduling one occurrence of a series produces a new record and marks the old key removed, so both are visible. |
| `gstack-shortcut(dec-1b83c6ef)` | Every run re-walks the whole window instead of asking for changes. |
| `gstack-shortcut(dec-72d0af55)` | One invitation on two calendars of one account stores whichever calendar sorts lowest. |
