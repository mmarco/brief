import { selectMeetingIds } from './meetingSelection';
import type { MeetingSelection } from '../../shared/web/meetingSelection';
/** The source-calendar range read. Source occurrences keep account identity. */
import type { Db } from '../index.js';
import type { TodayEvent, ContactSummary } from '../../shared/web/types.js';
import { civilDateAt, nextCivilDate, zonedMidnightMs } from '../../shared/node/time.js';
import { sourceEligibleSql } from './sourceRetrieval.js';
import { contactPartySql, partyOfContactSql } from '../contacts/contactRelations.js';

interface EventRow {
  calendar_id: string;
  series_id: string | null;
  record_id: string;
  account_id: string;
  source: 'apple-calendar' | 'google-calendar';
  title: string | null;
  start_ms: number | null;
  end_ms: number | null;
  start_date: string | null;
  end_date: string | null;
  all_day: number;
  floating: number;
  location: string | null;
  account_label: string | null;
  enabled: number;
  calendar: string | null;
  cancelled: number;
  removed: number;
}
interface PartyRow {
  ordinal: number;
  role: string;
  value: string;
  name: string | null;
  self: number;
  resource: number;
  contact_id: string | null;
  display_name: string | null;
  avatar_uri: string | null;
}

/** A source occurrence with the fields the `calendar_range` tool reports beyond a `TodayEvent`'s. */
export interface CalendarOccurrence extends TodayEvent {
  calendar: string | null;
  cancelled: boolean;
  removed: boolean;
}

/**
 * Occurrences of both calendar sources overlapping `[fromMs, toMs)`, in start
 * order. An all-day occurrence overlaps when one of its civil dates (in
 * `zone`) falls in the range; its start and end are clamped to the range.
 * Cancelled and removed occurrences are left out unless
 * `includeCancelled`, and then carry their marks.
 */
export function listSourceEventsInRange(
  db: Db,
  fromMs: number,
  toMs: number,
  zone: string,
  options: { includeCancelled?: boolean; meetings?: MeetingSelection; contactId?: string; title?: string } = {},
): CalendarOccurrence[] {
  if (!(toMs > fromMs)) return [];
  const firstDate = civilDateAt(fromMs, zone),
    lastDate = civilDateAt(toMs - 1, zone);
  const eligible = sourceEligibleSql('r', 'c', 'active', db);
  const withCancelled = options.includeCancelled === true;
  // Apply the window before materializing occurrences or loading parties.
  // A missing all-day end means one civil day; a missing timed end means an instant.
  const overlaps = `((e.all_day=1 AND e.start_date<=? AND (e.end_date>? OR (e.end_date IS NULL AND e.start_date>=?)))
   OR (e.all_day=0 AND e.start_ms<? AND (e.end_ms>? OR (e.end_ms IS NULL AND e.start_ms>=?)
     OR (e.end_ms=e.start_ms AND e.start_ms>=?))))`;
  const where = [overlaps];
  if (options.contactId) where.push(contactPartySql('r'));
  if (options.title) where.push('instr(lower(e.title),lower(?))>0');
  const matches = where.join(' AND ');
  const args = [
    lastDate,
    firstDate,
    firstDate,
    toMs,
    fromMs,
    fromMs,
    fromMs,
    ...(options.contactId ? [options.contactId] : []),
    ...(options.title ? [options.title] : []),
  ];
  // Each half walks its calendar table and looks its record up (CROSS JOIN keeps that order); left to itself SQLite
  // scanned every source record instead. hotReadPlans.test.ts pins it.
  const rows = db
    .prepare<unknown[], EventRow>(
      `SELECT e.record_id,e.account_id,e.calendar_id,e.series_id,'apple-calendar' source,e.title,e.start_ms,e.end_ms,e.start_date,e.end_date,e.all_day,e.floating,e.location,a.label account_label,c.enabled,
    cal.title calendar,e.status='canceled' cancelled,e.removed_at IS NOT NULL removed
    FROM apple_calendar_events e CROSS JOIN source_records r ON r.id=e.record_id CROSS JOIN source_connections c ON c.account_id=r.account_id CROSS JOIN source_accounts a ON a.id=r.account_id
    LEFT JOIN apple_calendar_calendars cal ON cal.account_id=e.account_id AND cal.calendar_id=e.calendar_id
    WHERE ${eligible} ${withCancelled ? '' : "AND e.status NOT IN ('canceled') AND e.removed_at IS NULL"} AND ${matches}
    UNION ALL
    SELECT e.record_id,e.account_id,e.calendar_id,e.series_id,'google-calendar' source,e.title,e.start_ms,e.end_ms,e.start_date,e.end_date,e.all_day,0 floating,e.location,a.label account_label,c.enabled,
    cal.summary calendar,e.status='cancelled' cancelled,0 removed
    FROM google_calendar_events e CROSS JOIN source_records r ON r.id=e.record_id CROSS JOIN source_connections c ON c.account_id=r.account_id CROSS JOIN source_accounts a ON a.id=r.account_id
    LEFT JOIN google_calendar_calendars cal ON cal.account_id=e.account_id AND cal.calendar_id=e.calendar_id
    WHERE ${eligible} ${withCancelled ? '' : "AND e.status<>'cancelled'"} AND ${matches}`,
    )
    .all(...args, ...args);
  const events: CalendarOccurrence[] = [];
  const selected = options.meetings ? selectMeetingIds(rows, options.meetings, true) : undefined;
  for (const row of rows) {
    if (selected && !selected.has(row.record_id)) continue;
    let start: number, end: number;
    if (row.all_day === 1) {
      if (!row.start_date || !nextCivilDate(row.start_date)) continue;
      const endDate = row.end_date ?? nextCivilDate(row.start_date)!;
      if (!nextCivilDate(endDate)) continue;
      if (!(row.start_date <= lastDate && endDate > firstDate)) continue;
      start = Math.max(fromMs, zonedMidnightMs(row.start_date, zone));
      end = Math.min(toMs, zonedMidnightMs(endDate, zone));
    } else {
      if (row.start_ms === null || !Number.isFinite(row.start_ms)) continue;
      start = row.start_ms;
      end = row.end_ms ?? row.start_ms;
      if (!Number.isFinite(end) || end < start) continue;
      if (!(start < toMs && (end > fromMs || (end === start && start >= fromMs)))) continue;
    }
    const parties = eventParties(db, row.record_id, row.source);
    events.push({
      id: row.record_id,
      title: row.title?.trim() || '(untitled)',
      start,
      end,
      location: row.location,
      attendees: parties.flatMap((p) => p.contacts),
      source: row.source,
      accountId: row.account_id,
      accountLabel: row.account_label ?? row.account_id,
      accountEnabled: row.enabled === 1,
      allDay: row.all_day === 1,
      startDate: row.start_date,
      endDate: row.end_date,
      floating: row.floating === 1,
      attendeeParties: parties,
      calendar: row.calendar,
      cancelled: row.cancelled === 1,
      removed: row.removed === 1,
    });
  }
  events.sort((a, b) => a.start - b.start || Number(b.allDay) - Number(a.allDay) || a.id.localeCompare(b.id));
  return events;
}

/**
 * Each attendee with the one Contact that holds its identity, card or not
 * (read-contacts-through-identities), read through the current grouping. The
 * calendar's participant rows and source_participant_identifiers share the
 * payload's participant order, so an ordinal names the same party in both.
 */
export function eventParties(
  db: Db,
  recordId: string,
  source: EventRow['source'],
): NonNullable<TodayEvent['attendeeParties']> {
  const table =
    source === 'apple-calendar' ? 'apple_calendar_event_participants' : 'google_calendar_event_participants';
  const rows = db
    .prepare<[string], PartyRow>(
      `SELECT p.ordinal,p.role,p.value,p.display_name AS name,p.is_self AS self,p.is_resource AS resource,
  i.contact_id,co.display_name,co.avatar_uri
  FROM ${table} p
  JOIN source_records r ON r.id=p.record_id
  LEFT JOIN source_participant_identifiers sp ON sp.record_id=p.record_id AND sp.ordinal=p.ordinal AND sp.source_revision=r.revision
  LEFT JOIN contact_identity_holders i ON ${partyOfContactSql('sp', 'i', null)}
  LEFT JOIN contacts co ON co.id=i.contact_id
  WHERE p.record_id=? ORDER BY p.ordinal`,
    )
    .all(recordId);
  const byOrdinal = new Map<number, NonNullable<TodayEvent['attendeeParties']>[number]>();
  for (const row of rows) {
    let party = byOrdinal.get(row.ordinal);
    if (!party) {
      party = {
        role: row.role,
        value: row.value,
        name: row.name,
        self: row.self === 1,
        resource: row.resource === 1,
        contacts: [],
      };
      byOrdinal.set(row.ordinal, party);
    }
    if (row.contact_id) {
      const contact: ContactSummary = {
        id: row.contact_id,
        displayName: row.display_name ?? '',
        avatarUri: row.avatar_uri,
        lastInteractionAt: null,
        contentCount: 0,
      };
      party.contacts.push(contact);
    }
  }
  return [...byOrdinal.values()];
}
