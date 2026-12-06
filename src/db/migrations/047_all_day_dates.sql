-- fix-all-day-calendar-dates: an all-day occurrence is a range of dates, never
-- an instant. Existing rows are repaired in place, whether or not their account
-- will ever sync again (a Disconnect that kept data never re-walks).
--
-- 1. rag_documents.all_day: derived, so every reader of the index knows which
--    timestamps are all-day date keys (src/shared/web/allDayDate.ts).
-- 2. Apple Calendar end dates: the old mapper read EventKit's end (the last
--    moment, 23:59:59, of the last day) as the exclusive end date, so a stored
--    all-day end is one day short (the real profile: 143 of 143 rows with
--    end_date = start_date). Only end_date <= start_date is unambiguous: a
--    multi-day row cannot tell an inclusive end from an exclusive one, so it is
--    left for the next walk, whose binding reports the exclusive end.
-- 3. The ordering key: an all-day occurrence's timestamp becomes its start
--    date as UTC midnight in both calendar tables (Google used midnight in the
--    calendar's zone), and the same key replaces the derived copies in
--    rag_documents and the participant identifiers.
--
-- Only a row whose start_date is a real calendar date is rewritten
-- (date(start_date) = start_date): SQLite's date functions return NULL for
-- 2026-13-01 and roll 2026-02-30 over, and a NULL written to the NOT NULL
-- timestamp would fail this migration at every launch, locking the profile.
-- Any other row keeps its old values, and the payload validator refuses it on
-- its next delivery.
--
-- Record identities, revisions and occurrence keys are unchanged. The source
-- hashes still describe the old payloads until the next delivery, which then
-- bumps the revision once with identical text
-- (gstack-shortcut(dec-allday-migrate-inplace)). Adds a column and updates
-- rows only: no precheck, foreign keys stay on.
ALTER TABLE rag_documents ADD COLUMN all_day INTEGER NOT NULL DEFAULT 0 CHECK(all_day IN (0,1));

UPDATE apple_calendar_events SET end_date = date(start_date, '+1 day')
 WHERE all_day = 1 AND date(start_date) = start_date AND end_date IS NOT NULL AND end_date <= start_date;

UPDATE apple_calendar_events SET timestamp = unixepoch(start_date) * 1000 WHERE all_day = 1 AND date(start_date) = start_date;
UPDATE google_calendar_events SET timestamp = unixepoch(start_date) * 1000 WHERE all_day = 1 AND date(start_date) = start_date;

UPDATE rag_documents SET all_day = 1, timestamp = e.timestamp
  FROM (SELECT record_id, timestamp FROM apple_calendar_events WHERE all_day = 1 AND date(start_date) = start_date
        UNION ALL SELECT record_id, timestamp FROM google_calendar_events WHERE all_day = 1 AND date(start_date) = start_date) AS e
 WHERE rag_documents.record_id = e.record_id;

UPDATE source_participant_identifiers SET source_timestamp = e.timestamp
  FROM (SELECT record_id, timestamp FROM apple_calendar_events WHERE all_day = 1 AND date(start_date) = start_date
        UNION ALL SELECT record_id, timestamp FROM google_calendar_events WHERE all_day = 1 AND date(start_date) = start_date) AS e
 WHERE source_participant_identifiers.record_id = e.record_id;

INSERT INTO schema_migrations(version, applied_at) VALUES (47, unixepoch() * 1000);
