-- Google Calendar source storage (master increment 6, Google portion).
-- Runs with foreign keys OFF (src/db/index.ts `foreignKeysOff`): Part A rebuilds
-- source_accounts, the parent of every source table, and with foreign keys on
-- the DROP would cascade-delete every imported record. The runner checks
-- `PRAGMA foreign_key_check` before commit and rolls back on any violation.
-- No activation, legacy translation or cursor reset.

-- Part A. Source kinds become rows, not a CHECK list, so a later source
-- (Outlook, WhatsApp) is one INSERT instead of another table rebuild.
-- src/connectors/source-types.ts SOURCE_KINDS must list the same kinds.
CREATE TABLE source_kinds (source TEXT PRIMARY KEY);
INSERT INTO source_kinds(source) VALUES
 ('gmail'),('apple-mail'),('imessage'),('apple-notes'),('apple-calendar'),('apple-contacts'),('google-calendar');
CREATE TABLE source_accounts_new (
 id TEXT PRIMARY KEY, source TEXT NOT NULL REFERENCES source_kinds(source),
 account_key TEXT NOT NULL, label TEXT, UNIQUE(source,account_key)
);
INSERT INTO source_accounts_new(id,source,account_key,label) SELECT id,source,account_key,label FROM source_accounts;
DROP TABLE source_accounts;
ALTER TABLE source_accounts_new RENAME TO source_accounts;

-- Part B. Google Calendar-owned data. Calendars are listed by the driver and
-- refreshed from each occurrence's calendar snapshot; they stay for coverage
-- until the account's data is deleted.
CREATE TABLE google_calendar_calendars (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 calendar_id TEXT NOT NULL, summary TEXT NOT NULL, time_zone TEXT, access_role TEXT NOT NULL,
 is_primary INTEGER NOT NULL DEFAULT 0 CHECK(is_primary IN (0,1)),
 state TEXT NOT NULL DEFAULT 'listed' CHECK(state IN ('listed','unlisted','unavailable')),
 last_listed_at INTEGER, error_code TEXT,
 PRIMARY KEY(account_id,calendar_id)
);
-- One row per occurrence per calendar. Times: a timed event has instants
-- (start_ms/end_ms) with optional zones; an all-day event has dates
-- (start_date, exclusive end_date). `timestamp` is the ordering instant: the
-- start instant, or midnight of the start date in the calendar's zone.
CREATE TABLE google_calendar_events (
 record_id TEXT PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 calendar_id TEXT NOT NULL, event_id TEXT NOT NULL, ical_uid TEXT,
 status TEXT NOT NULL CHECK(status IN ('confirmed','tentative','cancelled')), cancelled_at INTEGER,
 event_type TEXT NOT NULL, series_id TEXT, original_start TEXT,
 start_ms INTEGER, start_date TEXT, start_time_zone TEXT,
 end_ms INTEGER, end_date TEXT, end_time_zone TEXT,
 all_day INTEGER NOT NULL CHECK(all_day IN (0,1)), timestamp INTEGER NOT NULL,
 location TEXT, deep_link TEXT, conference_name TEXT, conference_uri TEXT,
 transparency TEXT, visibility TEXT,
 attendees_omitted INTEGER NOT NULL DEFAULT 0 CHECK(attendees_omitted IN (0,1)),
 created_at INTEGER, updated_at INTEGER, provider_revision TEXT,
 context TEXT NOT NULL CHECK(context IN ('personal','work','ambiguous')),
 title TEXT, body TEXT NOT NULL, body_format TEXT NOT NULL CHECK(body_format IN ('text','html')),
 body_status TEXT NOT NULL CHECK(body_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 preview TEXT, normalized_title TEXT, normalized_body TEXT NOT NULL, normalized_preview TEXT NOT NULL,
 normalized_status TEXT NOT NULL CHECK(normalized_status IN ('ok','source-empty','not-downloaded','partial','encrypted','failed')),
 UNIQUE(account_id,calendar_id,event_id),
 CHECK((all_day=1 AND start_date IS NOT NULL) OR (all_day=0 AND start_ms IS NOT NULL))
);
CREATE INDEX google_calendar_events_account_time ON google_calendar_events(account_id,timestamp DESC,record_id DESC);
CREATE INDEX google_calendar_events_series ON google_calendar_events(account_id,calendar_id,series_id);
CREATE TABLE google_calendar_event_participants (
 record_id TEXT NOT NULL REFERENCES google_calendar_events(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, role TEXT NOT NULL CHECK(role IN ('organizer','creator','attendee')),
 email TEXT NOT NULL, value TEXT NOT NULL, display_name TEXT,
 is_self INTEGER NOT NULL CHECK(is_self IN (0,1)), is_resource INTEGER NOT NULL CHECK(is_resource IN (0,1)),
 optional INTEGER NOT NULL CHECK(optional IN (0,1)), response_status TEXT, comment TEXT, additional_guests INTEGER,
 PRIMARY KEY(record_id,ordinal)
);
CREATE INDEX google_calendar_participant_value ON google_calendar_event_participants(value,role);
-- A series' recurrence lines, stored once; the newest by series updated time wins.
-- Removed with the series' last live occurrence.
CREATE TABLE google_calendar_series (
 account_id TEXT NOT NULL REFERENCES source_accounts(id) ON DELETE CASCADE,
 calendar_id TEXT NOT NULL, series_id TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('fetched','unavailable')), recurrence_json TEXT NOT NULL DEFAULT '[]',
 series_updated_at INTEGER,
 PRIMARY KEY(account_id,calendar_id,series_id)
);
-- Attachment links (Drive files) as metadata only: no downloads, copies or jobs.
CREATE TABLE google_calendar_attachments (
 record_id TEXT NOT NULL REFERENCES google_calendar_events(record_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL, mime_type TEXT, file_id TEXT,
 PRIMARY KEY(record_id,ordinal)
);
INSERT INTO schema_migrations(version,applied_at) VALUES(17,unixepoch()*1000);
