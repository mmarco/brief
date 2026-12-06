-- Apple Calendar source storage (master increment 6, Apple portion).
-- Additive: `apple-calendar` is already a row in source_kinds (migration 017),
-- so nothing is rebuilt, foreign keys stay ON and no cursor reset is needed
-- (the legacy Apple Calendar connector keeps no cursor file). No activation and
-- no legacy translation: an upgraded profile sees empty tables and is offered
-- Reimport Calendar.
--
-- An account is ONE EventKit source (EKSource): iCloud, an Exchange account, a
-- CalDAV account, On My Mac. `source_accounts.account_key` is
-- 'calendar-account:<EKSource.sourceIdentifier>'.

-- The account's event calendars, refreshed from each listing and from every
-- occurrence's calendar snapshot. Coverage only; they stay until the account's
-- data is deleted. `calendar_id` is EKCalendar.calendarIdentifier, which a full
-- calendar resync replaces — which is why it is NOT part of record identity
-- (dec-5aa0e00a).
CREATE TABLE apple_calendar_calendars (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 calendar_id TEXT NOT NULL, title TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('local','caldav','exchange','subscription','birthday','unknown')),
 immutable INTEGER NOT NULL DEFAULT 0 CHECK(immutable IN (0,1)),
 subscribed INTEGER NOT NULL DEFAULT 0 CHECK(subscribed IN (0,1)),
 state TEXT NOT NULL DEFAULT 'listed' CHECK(state IN ('listed','unlisted','unavailable')),
 last_listed_at INTEGER, error_code TEXT,
 PRIMARY KEY(account_id,calendar_id)
);

-- One row per occurrence. EventKit expands a recurring event into one event
-- per occurrence, so identity is the calendar item's external id plus the
-- occurrence key (start instant, all-day date, or local date and time for a
-- floating event) — never the calendar.
--
-- Times: a timed event has instants (start_ms/end_ms) with zones unless it is
-- floating; an all-day event has dates, the end date exclusive. `timestamp` is
-- the ordering instant: the start instant, or local midnight of the start date.
--
-- `removed_at` is the keep-and-mark policy: an occurrence a verified, complete,
-- non-empty walk no longer returned is KEPT and marked, never deleted.
-- `last_seen_walk` is what that pass compares against.
CREATE TABLE apple_calendar_events (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 external_id TEXT NOT NULL, occurrence_key TEXT NOT NULL, event_identifier TEXT,
 calendar_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('none','confirmed','tentative','canceled')),
 cancelled_at INTEGER, removed_at INTEGER, last_seen_walk TEXT,
 availability TEXT NOT NULL,
 detached INTEGER NOT NULL DEFAULT 0 CHECK(detached IN (0,1)),
 series_id TEXT, original_start TEXT,
 start_ms INTEGER, start_date TEXT, start_time_zone TEXT,
 end_ms INTEGER, end_date TEXT, end_time_zone TEXT,
 floating INTEGER NOT NULL DEFAULT 0 CHECK(floating IN (0,1)),
 all_day INTEGER NOT NULL CHECK(all_day IN (0,1)), timestamp INTEGER NOT NULL,
 location TEXT, structured_location TEXT, deep_link TEXT,
 created_at INTEGER, modified_at INTEGER,
 context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
 title TEXT, body TEXT NOT NULL, body_format TEXT NOT NULL CHECK(body_format IN ('text','html')),
 body_status TEXT NOT NULL CHECK(body_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 preview TEXT, normalized_title TEXT, normalized_body TEXT NOT NULL, normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 UNIQUE(account_id,external_id,occurrence_key),
 CHECK((all_day=1 AND start_date IS NOT NULL) OR (all_day=0 AND start_ms IS NOT NULL))
);
CREATE INDEX apple_calendar_events_account_time ON apple_calendar_events(account_id,timestamp DESC,record_id DESC);
CREATE INDEX apple_calendar_events_series ON apple_calendar_events(account_id,series_id);
-- The marking pass reads exactly this: one account's in-window rows.
CREATE INDEX apple_calendar_events_walk ON apple_calendar_events(account_id,timestamp,last_seen_walk);

-- Organizer and attendees as EventKit reported them. `address` is the mailto:
-- address as given, `value` its lowercased form; a room or other resource keeps
-- its urn: URL as the address and is never a counterpart for context.
CREATE TABLE apple_calendar_event_participants (
 record_id TEXT NOT NULL REFERENCES apple_calendar_events(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, role TEXT NOT NULL CHECK(role IN ('organizer','attendee')),
 address TEXT NOT NULL, value TEXT NOT NULL, display_name TEXT,
 is_self INTEGER NOT NULL CHECK(is_self IN (0,1)), is_resource INTEGER NOT NULL CHECK(is_resource IN (0,1)),
 participant_status TEXT NOT NULL, participant_role TEXT NOT NULL, participant_type TEXT NOT NULL,
 PRIMARY KEY(record_id,ordinal)
);
CREATE INDEX apple_calendar_participant_value ON apple_calendar_event_participants(value,role);

-- A series' recurrence lines, stored once per account and series, removed with
-- its last live occurrence. `state='unavailable'` records a rule EventKit
-- returned in a shape recurrence.ts cannot serialize; it never overwrites
-- fetched lines.
CREATE TABLE apple_calendar_series (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 series_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('fetched','unavailable')),
 recurrence_json TEXT NOT NULL DEFAULT '[]', series_updated_at INTEGER,
 PRIMARY KEY(account_id,series_id)
);

-- Per-account walk state: the window covered, the walk the marking pass
-- compares against, how far it got, and the cutover phase legacy retirement
-- reads.
CREATE TABLE apple_calendar_account_state (
 account_id TEXT PRIMARY KEY REFERENCES source_accounts(id) ON DELETE CASCADE,
 window_start INTEGER, window_end INTEGER, walk_id TEXT, slices_done INTEGER NOT NULL DEFAULT 0,
 first_walk_complete INTEGER NOT NULL DEFAULT 0 CHECK(first_walk_complete IN (0,1)),
 last_run_at INTEGER, last_error TEXT,
 cutover_phase TEXT NOT NULL DEFAULT 'pending' CHECK(cutover_phase IN ('pending','complete','retired')),
 cleanup_error TEXT
);

INSERT INTO schema_migrations(version,applied_at) VALUES(20,unixepoch()*1000);
