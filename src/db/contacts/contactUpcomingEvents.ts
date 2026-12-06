/** Bounded, read-only upcoming calendar occurrences for one Contact. */
import type { Db } from '../index.js';
import type { ContactUpcomingEvent, ContactUpcomingOptions, ContactUpcomingPage } from '../../shared/web/types.js';
import { civilDateAt, nextCivilDate, zonedMidnightMs } from '../../shared/node/time.js';
import { decodeChatCursor, encodeChatCursor, MalformedCursorError } from '../_cursor.js';
import { sourceEligibleSql } from '../source/sourceRetrieval.js';
import { eventParties } from '../source/sourceCalendar.js';
import { HOLDERS, partyOfContactSql } from './contactRelations.js';
import { resolveContactId } from './contactClustering.js';

type CalendarSource = ContactUpcomingEvent['source'];
interface UpcomingRow {
  record_id: string;
  account_id: string;
  title: string | null;
  start_ms: number | null;
  end_ms: number | null;
  start_date: string | null;
  end_date: string | null;
  location: string | null;
  floating: number;
  account_label: string;
  enabled: number;
  account_phase: string;
  last_error: string | null;
}
interface Candidate {
  row: UpcomingRow;
  source: CalendarSource;
  start: number;
  end: number;
  allDay: boolean;
}

function optionsCutoff(options: ContactUpcomingOptions): string {
  if (options.limit !== 1 && options.limit !== 50) throw new RangeError('invalid-upcoming-limit');
  if (!Number.isSafeInteger(options.now)) throw new RangeError('invalid-upcoming-cutoff');
  try {
    return civilDateAt(options.now, options.timeZone);
  } catch {
    throw new RangeError('invalid-upcoming-time-zone');
  }
}

/** Keep source predicates and Contact membership before each stream's SQL LIMIT. */
function sourceRows(
  db: Db,
  source: CalendarSource,
  allDay: boolean,
  contactId: string,
  cutoff: number,
  today: string,
  after: { start: number; id: string } | null,
  timeZone: string,
  count: number,
): Candidate[] {
  const table = source === 'apple-calendar' ? 'apple_calendar_events' : 'google_calendar_events';
  const status =
    source === 'apple-calendar' ? "e.status<>'canceled' AND e.removed_at IS NULL" : "e.status<>'cancelled'";
  const eligible = sourceEligibleSql('r', 'c', 'active', db);
  // A skipped local midnight can resolve into the previous civil day. Walk to
  // the first all-day start at or after the cursor instead of deriving its date
  // from the resolved instant alone (America/Santiago is one such zone).
  let afterDay = after ? civilDateAt(after.start, timeZone) : today;
  if (after) {
    for (let step = 0; step < 3 && zonedMidnightMs(afterDay, timeZone) < after.start; step++) {
      const next = nextCivilDate(afterDay);
      if (!next) throw new MalformedCursorError(String(after.start));
      afterDay = next;
    }
  }
  const afterAtMidnight = after ? zonedMidnightMs(afterDay, timeZone) === after.start : false;
  const datePredicate = after
    ? afterAtMidnight
      ? '(e.start_date>? OR (e.start_date=? AND e.record_id>?))'
      : 'e.start_date>=?'
    : '1';
  const timePredicate = after ? '(e.start_ms>? OR (e.start_ms=? AND e.record_id>?))' : '1';
  const validDate = "strftime('%Y-%m-%d',e.start_date,'+0 days')=e.start_date";
  const validEndDate =
    "(e.end_date IS NULL OR (strftime('%Y-%m-%d',e.end_date,'+0 days')=e.end_date AND e.end_date>e.start_date))";
  const dateArgs = after ? (afterAtMidnight ? [afterDay, afterDay, after.id] : [afterDay]) : [];
  const timeArgs = after ? [after.start, after.start, after.id] : [];
  const rows = db
    .prepare<unknown[], UpcomingRow>(
      `SELECT e.record_id,e.account_id,e.title,e.start_ms,e.end_ms,e.start_date,e.end_date,e.location,
         ${source === 'apple-calendar' ? 'e.floating' : '0'} floating,
         COALESCE(a.label,a.account_key) account_label,c.enabled,c.phase account_phase,ac.last_error
       FROM ${HOLDERS} i
       CROSS JOIN source_participant_identifiers p ON ${partyOfContactSql('p', 'i', null)}
       CROSS JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
       CROSS JOIN ${table} e ON e.record_id=r.id
       CROSS JOIN source_connections c ON c.account_id=r.account_id
       CROSS JOIN source_accounts a ON a.id=r.account_id
       LEFT JOIN apple_calendar_account_state ac ON ac.account_id=e.account_id
       WHERE i.contact_id=? AND e.all_day=${allDay ? 1 : 0} AND ${status} AND ${eligible}
         AND ${allDay ? `e.start_date>=? AND ${validDate} AND ${validEndDate} AND ${datePredicate}` : `e.start_ms>=? AND e.start_ms<=8640000000000000 AND (e.end_ms IS NULL OR (e.end_ms>=e.start_ms AND e.end_ms<=8640000000000000)) AND ${timePredicate}`}
       GROUP BY e.record_id
       ORDER BY ${allDay ? 'e.start_date' : 'e.start_ms'},e.record_id LIMIT ?`,
    )
    .all(contactId, allDay ? today : cutoff, ...(allDay ? dateArgs : timeArgs), count);
  return rows.flatMap<Candidate>((row) => {
    if (allDay) {
      if (!row.start_date || !nextCivilDate(row.start_date)) return [];
      const endDate = row.end_date ?? nextCivilDate(row.start_date);
      if (!endDate || !nextCivilDate(endDate)) return [];
      return [
        {
          row,
          source,
          start: zonedMidnightMs(row.start_date, timeZone),
          end: zonedMidnightMs(endDate, timeZone),
          allDay,
        },
      ];
    }
    if (row.start_ms === null || !Number.isFinite(row.start_ms)) return [];
    const end = row.end_ms ?? row.start_ms;
    if (!Number.isFinite(end) || end < row.start_ms) return [];
    return [{ row, source, start: row.start_ms, end, allDay }];
  });
}

/** The Contact's next held occurrences, independent of its history filter. */
export function listContactUpcomingEvents(
  db: Db,
  requestedId: string,
  options: ContactUpcomingOptions,
): ContactUpcomingPage {
  const today = optionsCutoff(options);
  const contactId = resolveContactId(db, requestedId);
  const scope = JSON.stringify({ contactId, now: options.now, timeZone: options.timeZone });
  let after: { start: number; id: string } | null = null;
  if (options.cursor) {
    try {
      const decoded = decodeChatCursor(options.cursor, `contact-upcoming:${scope}`);
      const start = Number(decoded.order);
      if (!Number.isSafeInteger(start) || String(start) !== decoded.order)
        throw new MalformedCursorError(options.cursor);
      after = { start, id: decoded.id };
    } catch {
      throw new MalformedCursorError(options.cursor);
    }
  }
  const candidates = (['apple-calendar', 'google-calendar'] as const).flatMap((source) =>
    [false, true].flatMap((allDay) =>
      sourceRows(db, source, allDay, contactId, options.now, today, after, options.timeZone, options.limit + 1),
    ),
  );
  // SQLite's default TEXT keyset order is BINARY (UTF-8 bytes), not locale collation.
  candidates.sort(
    (a, b) => a.start - b.start || Buffer.compare(Buffer.from(a.row.record_id), Buffer.from(b.row.record_id)),
  );
  const selected = candidates.slice(0, options.limit);
  const items: ContactUpcomingEvent[] = selected.map(({ row, source, start, end, allDay }) => {
    const attendeeParties = eventParties(db, row.record_id, source);
    return {
      recordId: row.record_id,
      source,
      accountId: row.account_id,
      accountLabel: row.account_label,
      accountEnabled: row.enabled === 1,
      accountPhase: row.account_phase,
      lastError: row.last_error,
      title: row.title?.trim() || '(untitled)',
      start,
      end,
      allDay,
      startDate: row.start_date,
      endDate: row.end_date,
      floating: row.floating === 1,
      location: row.location,
      attendees: attendeeParties.flatMap((party) => party.contacts),
      attendeeParties,
    };
  });
  const last = selected.at(-1);
  return {
    items,
    nextCursor:
      candidates.length > options.limit && last
        ? encodeChatCursor(`contact-upcoming:${scope}`, String(last.start), last.row.record_id)
        : null,
  };
}
