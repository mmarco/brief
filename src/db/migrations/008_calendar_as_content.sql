-- 008_calendar_as_content.sql
--
-- Calendar data becomes ordinary Content (docs/designs/calendar-data.md,
-- decisions D26 and D27). Each occurrence is a content row with source
-- 'apple-calendar'; its structured fields (end time, location, attendees and
-- their responses) live in content.metadata_json, the way contacts.metadata_json
-- holds per-source extras.
--
--   calendar_events + event_contacts  ──▶  content (source = 'apple-calendar')
--                                          + content_contacts + metadata_json
--
-- Old rows are not carried over: occurrences get new Content ids, and the next
-- Calendar backfill re-imports every occurrence.
-- Meeting Briefs and jobs keyed on the old ids would point at nothing, so they
-- go too.

ALTER TABLE content ADD COLUMN metadata_json TEXT;

DROP TABLE IF EXISTS event_contacts;
DROP TABLE IF EXISTS calendar_events;

DELETE FROM briefs WHERE entity_type = 'meeting';
DELETE FROM brief_jobs WHERE entity_type = 'meeting';

INSERT INTO schema_migrations(version, applied_at) VALUES (8, unixepoch() * 1000);
