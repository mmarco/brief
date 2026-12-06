import type { Db } from '../index';
import { allDayKeyBounds, zonedMidnightMs } from '../../shared/node/time';
import type { MeetingSelection } from '../../shared/web/meetingSelection';
import { recordBoundsSql } from '../recordBounds';

export const CALENDAR_KINDS_SQL = "'apple-calendar','google-calendar'";

interface Predicate {
  sql: string;
  params: unknown[];
}

/** Caller supplies its eligible, matching calendar record IDs, before any rank or page limit. */
export function meetingPredicate(
  selection: MeetingSelection,
  candidates: Predicate,
  semanticDistance?: Predicate,
): Predicate {
  const bounds = meetingBounds(selection);
  if (selection.to !== undefined && selection.to <= selection.at && bounds) {
    return { sql: `(d.kind NOT IN (${CALENDAR_KINDS_SQL}) OR (${bounds.sql}))`, params: bounds.params };
  }
  const futureDay = allDayKeyBounds({ from: selection.at }, selection.zone).from!;
  const eligible = [
    "SELECT e.record_id, e.account_id, NULL calendar_id, e.series_id, e.start_ms, e.start_date, e.all_day, (e.status='canceled' OR e.removed_at IS NOT NULL) canceled FROM apple_calendar_events e",
    "SELECT e.record_id, e.account_id, e.calendar_id, e.series_id, e.start_ms, e.start_date, e.all_day, e.status='cancelled' canceled FROM google_calendar_events e",
  ].join(' UNION ALL ');
  // Use the document date key for all-day dates and the actual event start for timed occurrences.
  // The window contains only matching future rows, so a moved exception can represent its series.
  const future = 'CASE WHEN e.all_day=1 THEN unixepoch(e.start_date)*1000 >= ? ELSE e.start_ms >= ? END';
  const matches = `FROM (${eligible}) e WHERE NOT e.canceled AND ${future} AND e.record_id IN (${candidates.sql})`;
  const selected = selection.expand
    ? `SELECT e.record_id ${matches}`
    : `SELECT record_id FROM (
        SELECT e.record_id, row_number() OVER (
          PARTITION BY e.account_id,e.calendar_id,e.series_id,CASE WHEN e.series_id IS NULL THEN e.record_id END
          ORDER BY ${semanticDistance ? semanticDistance.sql + ' ASC NULLS LAST,' : ''}coalesce(e.start_ms,unixepoch(e.start_date)*1000),e.record_id) AS position
        ${matches}
      ) WHERE position=1`;
  const sql = `(d.kind NOT IN (${CALENDAR_KINDS_SQL}) OR (
    ${bounds ? bounds.sql + ' AND ' : ''}(CASE WHEN d.all_day=1 THEN d.timestamp < ? ELSE d.timestamp < ? END OR d.record_id IN (${selected}))))`;
  return {
    sql,
    params: [
      ...(bounds?.params ?? []),
      futureDay,
      selection.at,
      ...(semanticDistance?.params ?? []),
      futureDay,
      selection.at,
      ...candidates.params,
    ],
  };
}

/** Bounds used within the candidate set as well as on the outer result. */
export function meetingBounds(selection: MeetingSelection): Predicate | null {
  const day = allDayKeyBounds(selection, selection.zone);
  return recordBoundsSql('d', { ...selection, allDayFrom: day.from, allDayTo: day.to });
}

export interface MeetingRow {
  record_id: string;
  account_id: string;
  calendar_id: string | null;
  series_id: string | null;
  source: 'apple-calendar' | 'google-calendar';
  start_ms: number | null;
  start_date: string | null;
  cancelled: number;
  removed: number;
}

/** For already scoped range rows and merged rankers. Compare actual starts, including civil dates. */
export function selectMeetingIds(
  rows: readonly MeetingRow[],
  selection: MeetingSelection,
  overlap = false,
): Set<string> {
  const selected = new Set<string>();
  const series = new Map<string, { id: string; start: number }>();
  for (const row of rows) {
    const start = row.start_date ? zonedMidnightMs(row.start_date, selection.zone) : row.start_ms;
    if (start === null || !Number.isFinite(start)) continue;
    if (
      !overlap &&
      ((selection.from !== undefined && start < selection.from) ||
        (selection.to !== undefined && start >= selection.to))
    )
      continue;
    if (start < selection.at) {
      selected.add(row.record_id);
      continue;
    }
    if (row.cancelled || row.removed) continue;
    if (!row.series_id || selection.expand) {
      selected.add(row.record_id);
      continue;
    }
    const key = JSON.stringify([
      row.source,
      row.account_id,
      row.source === 'google-calendar' ? row.calendar_id : null,
      row.series_id,
    ]);
    const previous = series.get(key);
    if (!previous || start < previous.start || (start === previous.start && row.record_id < previous.id))
      series.set(key, { id: row.record_id, start });
  }
  for (const row of series.values()) selected.add(row.id);
  return selected;
}

/** Recheck a bounded set of mixed evidence IDs against stored occurrence identity and time. */
export function meetingRowsForIds(db: Db, ids: readonly string[]): MeetingRow[] {
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT record_id,account_id,calendar_id,series_id,'apple-calendar' source,start_ms,start_date,status='canceled' cancelled,removed_at IS NOT NULL removed
    FROM apple_calendar_events WHERE record_id IN (${marks})
    UNION ALL SELECT record_id,account_id,calendar_id,series_id,'google-calendar' source,start_ms,start_date,status='cancelled' cancelled,0 removed
    FROM google_calendar_events WHERE record_id IN (${marks})`,
    )
    .all(...ids, ...ids) as MeetingRow[];
  return rows;
}

export function selectedCalendarRecords(db: Db, ids: readonly string[], selection: MeetingSelection): Set<string> {
  return selectMeetingIds(meetingRowsForIds(db, ids), selection);
}

/** Different retrieval legs can find different matching exceptions. Consolidate before the fused budget. */
export function selectRankedMeetings<T extends { recordId: string }>(
  db: Db,
  ranked: T[],
  selection?: MeetingSelection,
): T[] {
  if (!selection || !ranked.length) return ranked;
  const rows = meetingRowsForIds(db, [...new Set(ranked.map((hit) => hit.recordId))]);
  const keep = selectMeetingIds(rows, selection);
  const drop = new Set(rows.filter((row) => !keep.has(row.record_id)).map((row) => row.record_id));
  return ranked.filter((hit) => !drop.has(hit.recordId));
}
