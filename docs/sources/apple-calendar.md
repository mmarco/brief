# Apple Calendar — detail AGENTS.md points to

See also: [Apple Calendar design](../designs/apple-calendar-source-storage.md).

### Apple Calendar

- `AppleCalendarSourceConnector`, `src/main/appleCalendarSourceDriver.ts`,
  migration 020's `apple_calendar_*` tables, through the EventKit binding
  (`src/connectors/apple-calendar/native/`). EventKit is local: no network call.
- **An account is ONE EventKit source** (EKSource: iCloud, Exchange, CalDAV, On
  My Mac), keyed `calendar-account:<EKSource.sourceIdentifier>`. Accounts are
  independent (own enabled state, generation, coverage, keep/delete
  Disconnect). An account re-added in macOS is a new account.
- **An occurrence is `[calendarItemExternalIdentifier, occurrenceKey]`** within
  its account; the rule has one owner, `src/connectors/apple-calendar/occurrence.ts`.
  EventKit expands recurring events itself. The calendar is a stored field,
  never identity (a full calendar sync loses `calendarIdentifier`), and
  `eventIdentifier` is never used (Apple changes it on series edits).
- **All-day dates come from the binding** (`startDay`, exclusive `endDay`,
  read in ObjC in EventKit's own zone): EventKit ends an all-day event at
  23:59:59 of its last day, which the mapper once stored as the exclusive end,
  hiding every Apple all-day event from Today on its own day. An all-day event
  without them is refused; `occurrenceKey` uses `startDay`, the same date the
  older rule derived, so nothing is re-keyed.
- **Fixed window:** the past 730 days and the next 365, walked in 30-day slices
  oldest first, each slice's checkpoint committed with its records. EventKit has
  no changed-since query, so every run re-walks the window idempotently.
- **Keep and mark, never delete.** A canceled occurrence is kept and marked; one
  a verified, complete, NON-EMPTY walk no longer returns is kept and marked
  `removed_at`; seeing it again clears the mark. Sightings ride on the
  repository's `sighted` hook inside the publishing transaction; the shared
  snapshot reconcile (which deletes unseen records) is deliberately NOT used.
  The marking pass selects the walk's window through `recordBoundsSql` with
  paired bounds, so an all-day row counts when its local midnight is inside,
  as EventKit's own window does, never by its UTC date key.
- **Only `fullAccess` reads events.** Anything else throws
  `AppleCalendarSourceError('apple-calendar-access-denied')` before fetching,
  because EventKit answers a process without access with an empty list. A grant
  can be silently orphaned when the bundle's cdhash changes (Settings once said
  Connected while every launch read 0 events); diagnose with the
  csreq-vs-cdhash recipe in docs/BUILD.md. Status comes from Brief's own binding
  (`permission.ts`), because node-mac-permissions reports write-only access as
  `not determined`.
- **An EKEvent needs its EKEventStore alive while it is read**: it holds the
  store weakly and reads calendar, attendees and organizer through it. The fetch
  runs on a GCD queue and converts on the JS thread through a
  `ThreadSafeFunction`, so the store travels with the events (`calendar.mm`).
  Only a real EventKit run catches this, as it caught EventKit's fractional
  milliseconds.
- No fixture: units use `src/connectors/apple-calendar/testing/fakeEventKit.ts`.
  See [design](../designs/apple-calendar-source-storage.md) and
  evidence.
