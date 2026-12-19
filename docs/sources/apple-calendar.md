# Apple Calendar — detail AGENTS.md points to

See also: [Apple Calendar design](../designs/apple-calendar-source-storage.md) (it records the earlier EventKit path)
and [browser-session sources](../designs/browser-session-sources.md).

### Apple Calendar

- `AppleCalendarSourceConnector` (`src/connectors/apple-calendar/source-connector.ts`), the iCloud Calendar client
  (`src/connectors/apple-calendar/browser/client.ts`) and `src/main/appleCalendarSourceDriver.ts`, migration 020's
  `apple_calendar_*` tables. Brief reads iCloud Calendar in the Brief-owned Chrome only. Task 17.10 of
  `add-browser-session-sources` removed the local EventKit reader and its native binding.
- 1 Apple Account sign-in in Chrome connects Apple Mail, Apple Contacts, Apple Calendar and Apple Notes (D12). Brief
  can connect only 1 Apple Account. No Calendars or other macOS grant is necessary. The account's session is its
  access: the signed-in Apple Account must be the account.
- With Advanced Data Protection on, the Apple sources stop.
- At the upgrade, Brief shows a notice, then removes the records that it read on this Mac through the existing
  source-scoped deletion (D9, step 5). The apps on the Mac and the data at Apple do not change.
- **An account** is keyed `calendar-account:<account identifier>` (`appleCalendarAccountKey`); the iCloud client gives
  the Apple Account address. The client builds each occurrence in the shape of `rawEvent.ts`, which keeps the
  names and numbers of EventKit because the stored payload kept them.
- **An occurrence is `[calendarItemExternalIdentifier, occurrenceKey]`** within its account; the rule has one owner,
  `src/connectors/apple-calendar/occurrence.ts`. The web app expands recurring events. The calendar is a stored field,
  never identity.
- **All-day dates** are the store's own notation: the first day and the day after the last (`startDay`, exclusive
  `endDay`). The iCloud client gives them from the event's start and its length in days. An all-day event without them
  is refused.
- **Fixed window:** the past 730 days and the next 365, walked in 30-day slices oldest first, 1 iCloud range call per
  slice, each slice's checkpoint committed with its records. The web app has no changed-since query, so every run
  re-walks the window idempotently. An account without calendars throws before any read, so "no events" is never
  mistaken for an empty calendar.
- **Keep and mark, never delete.** A canceled occurrence is kept and marked; one a verified, complete, NON-EMPTY walk no
  longer returns is kept and marked `removed_at`; seeing it again clears the mark. Sightings ride on the repository's
  `sighted` hook inside the publishing transaction; the shared snapshot reconcile (which deletes unseen records) is
  deliberately NOT used. The marking pass selects the walk's window through `recordBoundsSql` with paired bounds, so an
  all-day row counts when its local midnight is inside, never by its UTC date key.
- **No fixture** (D10): units use `src/connectors/apple-calendar/testing/fakeIcloudCalendar.ts`, and
  `no-fixture.test.ts` forbids a switch. Its check runs only on a real account. See
  [design](../designs/apple-calendar-source-storage.md) and evidence.

- **Set-aside events** (make-source-imports-resilient group 13; `browser/client.ts`, `source-connector.ts`). Apple
  Calendar sets aside 1 `event` at a time. It has no container kind: the walk reads each date range across all
  calendars of the account in 1 call.
  - Each occurrence of a range answer is checked on its own. An occurrence of another form is set aside, and its slice
    commits.
  - The details of each occurrence are read through the item guard. A detail read that iCloud refuses, that has another
    form, or that gives no own event sets the occurrence aside (`apple-calendar-event-unreadable`). A 5xx after the
    session retries sets it aside as `apple-calendar-event-unavailable`. 5 in a row end the run as
    `icloud-unavailable`.
  - A detail answer can hold more than 10 events. The client chooses the own event by its guid.
  - Retry unit: a read of the event's day. The key holds the guid and the UTC day of the start. An event that its day no
    longer gives leaves the list with no change. The completion pass never marks a set-aside occurrence as removed.
  - A failed walk stores the safe code, not the class name of the error. Content and Inbox show the catalog text.

## Import recovery

A changed Calendar response pauses Calendar for that Apple Account. Mail, Contacts and Notes continue through the shared sign-in. A malformed shared identity response stops the account for verification.
