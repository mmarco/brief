/**
 * Whether a source record is an all-day calendar occurrence or an Obsidian note, as one SQL
 * expression over a `source_records` alias (fix-all-day-calendar-dates): for
 * readers that must not depend on the search index (Contact statistics),
 * where `rag_documents.all_day` may not exist yet. Its timestamp is then the
 * all-day date key (src/shared/web/allDayDate.ts), never an instant.
 */
export function allDayOfRecordSql(record: string): string {
  // Every Obsidian note is dated by a day (add-obsidian-source D101).
  return `CASE WHEN ${record}.kind='obsidian' THEN 1 ELSE COALESCE((SELECT ac.all_day FROM apple_calendar_events ac WHERE ac.record_id=${record}.id),
    (SELECT gc.all_day FROM google_calendar_events gc WHERE gc.record_id=${record}.id),0) END`;
}
