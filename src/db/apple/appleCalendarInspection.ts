/**
 * Content inspection for Apple Calendar: summaries with coverage, a
 * summary-only keyset list and one detail, read straight from the source
 * tables (migration 020). Never legacy Content, search or Contacts. Accounts
 * whose deletion is pending are hidden. Every text value leaves through the
 * shared sanitizer.
 *
 * Coverage tells three things apart that all look like "no events": an access
 * refusal (the raw status), an account this launch's store does not expose,
 * and an account that genuinely holds nothing yet.
 */
import type { Db } from '../index';
export function appleCalendarEventCount(db: Db, accountId: string): number {
  return (db.prepare('SELECT count(*) n FROM apple_calendar_events WHERE account_id=?').get(accountId) as { n: number })
    .n;
}
import type {
  AppleCalendarDetail,
  AppleCalendarParty,
  CalendarWhen,
  InspectionItem,
  InspectionListRequest,
  InspectionPage,
  InspectionSummary,
} from '../../shared/web/sourceInspection';
import { MAX_LIMIT, decodeCursor, encodeCursor } from '../_cursor';
import { getSourceAccount, getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { getSourceRecord } from '../source/sourceRecords';
import { sourceCheckpoint } from '../source/sourceSync';
import { appleCalendarAccounts, appleCalendarAccountState } from './appleCalendarAccounts';
import { appleCalendarCalendars, appleCalendarParticipants, type AppleCalendarEventRow } from './appleCalendar';
import { APPLE_CALENDAR_STREAM, parseAppleCalendarCheckpoint } from '../../source/checkpoints';
import { requireSource } from '../../source/contract';
import { contactsOfRecord, recordContacts, rowPerson } from '../contacts/recordContacts';
import {
  cleanText as clean,
  cleanTextOrNull as cleanOrNull,
  pageOf,
  listableAccount,
  emptyPage,
} from '../source/inspectionHelpers';

const iso = (ms: number | null): string => (ms === null ? 'Not recorded' : new Date(ms).toISOString());

export function appleCalendarAccountsExist(db: Db): boolean {
  return appleCalendarAccounts(db).length > 0;
}

export function appleCalendarSummaries(db: Db): InspectionSummary[] {
  const accounts = appleCalendarAccounts(db);
  const empty = {
    count: 0,
    cancelledCount: 0,
    removedCount: 0,
    pendingBodies: 0,
    pendingAttachments: 0,
    failedAttachments: 0,
  };
  if (!accounts.length)
    return [
      {
        source: 'apple-calendar',
        accountId: null,
        label: 'Apple Calendar',
        enabled: false,
        phase: 'not-imported',
        lastSuccess: null,
        lowerBound: null,
        upperBound: null,
        calendars: [],
        ...empty,
      },
    ];
  return accounts.map((account): InspectionSummary => {
    const connection = getSourceConnection(db, account.id);
    const base = {
      source: 'apple-calendar' as const,
      accountId: account.id,
      label: clean(account.label ?? account.account_key),
      enabled: !!connection.enabled,
    };
    if (phaseHidden(connection.phase))
      return {
        ...base,
        ...empty,
        phase: 'cleanup-pending',
        lastSuccess: null,
        lowerBound: null,
        upperBound: null,
        calendars: [],
      };
    const counts = db
      .prepare(
        `SELECT count(*) count,coalesce(sum(status='canceled'),0) cancelledCount,
      coalesce(sum(removed_at IS NOT NULL),0) removedCount FROM apple_calendar_events WHERE account_id=?`,
      )
      .get(account.id) as { count: number; cancelledCount: number; removedCount: number };
    const cp = parseAppleCalendarCheckpoint(sourceCheckpoint(db, account.id, APPLE_CALENDAR_STREAM));
    const state = appleCalendarAccountState(db, account.id);
    return {
      ...base,
      ...empty,
      ...counts,
      phase:
        cp === null
          ? 'not-imported'
          : state.first_walk_complete === 1 && cp.sliceStart >= cp.upper
            ? 'complete'
            : 'importing',
      lastSuccess: cp?.lastSuccessAt ?? null,
      lowerBound: cp?.lower ?? null,
      // The future edge this account has actually covered: null until a walk finished.
      upperBound: cp && cp.sliceStart >= cp.upper ? cp.upper : null,
      calendars: appleCalendarCalendars(db, account.id).map((c) => ({
        id: c.calendar_id,
        name: clean(c.title),
        state: c.state,
      })),
      ...(state.last_error === null ? {} : { cleanupError: state.last_error }),
    };
  });
}

function when(
  r: Pick<
    AppleCalendarEventRow,
    'all_day' | 'start_ms' | 'end_ms' | 'start_date' | 'end_date' | 'start_time_zone' | 'end_time_zone'
  >,
): CalendarWhen {
  return {
    allDay: r.all_day === 1,
    start: r.start_ms,
    end: r.end_ms,
    startDate: r.start_date,
    endDate: r.end_date,
    startZone: r.start_time_zone,
    endZone: r.end_time_zone,
  };
}

type ListRow = AppleCalendarEventRow & { calendar_name: string | null };
export function listAppleCalendarContent(db: Db, request: InspectionListRequest): InspectionPage {
  requireSource(request.source === 'apple-calendar', 'invalid-inspection-source');
  requireSource(Number.isInteger(request.limit) && request.limit > 0 && request.limit <= MAX_LIMIT, 'invalid-limit');
  const accountId = listableAccount(db, request, 'apple-calendar');
  if (accountId === null) return emptyPage();
  const cursor = request.cursor === undefined ? null : decodeCursor(request.cursor);
  if (cursor)
    requireSource(
      encodeCursor(cursor.timestamp, cursor.id) === request.cursor && Number.isSafeInteger(cursor.timestamp),
      'invalid-cursor',
    );
  // Summary columns only: never the notes body.
  const rows = db
    .prepare(
      `SELECT e.record_id,e.normalized_title,e.normalized_preview,e.timestamp,e.context,e.status,e.removed_at,e.location,
    e.all_day,e.start_ms,e.end_ms,e.start_date,e.end_date,e.start_time_zone,e.end_time_zone,c.title calendar_name
    FROM apple_calendar_events e LEFT JOIN apple_calendar_calendars c ON c.account_id=e.account_id AND c.calendar_id=e.calendar_id
    WHERE e.account_id=? ${cursor ? 'AND (e.timestamp<? OR (e.timestamp=? AND e.record_id<?))' : ''}
    ORDER BY e.timestamp DESC,e.record_id DESC LIMIT ?`,
    )
    .all(accountId, ...(cursor ? [cursor.timestamp, cursor.timestamp, cursor.id] : []), request.limit + 1) as ListRow[];
  const { items: kept, nextCursor } = pageOf(rows, request.limit, (r) => encodeCursor(r.timestamp, r.record_id));
  // Each row leads with its organizer (rowPerson, recordContacts.ts); only those parties are read.
  const contacts = recordContacts(
    db,
    kept.map((r) => r.record_id),
    { roles: ['organizer', 'creator'] },
  );
  const items = kept.map((r): InspectionItem => ({
    id: r.record_id,
    source: 'apple-calendar',
    accountId,
    title: cleanOrNull(r.normalized_title),
    who: rowPerson(contacts.get(r.record_id), { calendar: true }),
    // The location leads the preview; the notes' preview follows.
    preview: clean(
      [r.location, r.normalized_preview].filter((x): x is string => !!x && x.trim().length > 0).join(' · '),
    ),
    timestamp: r.timestamp,
    context: r.context,
    label: cleanOrNull(r.calendar_name),
    when: when(r),
    cancelled: r.status === 'canceled',
    removed: r.removed_at !== null,
  }));
  return { rows: items, nextCursor };
}

export function inspectAppleCalendar(db: Db, id: string): AppleCalendarDetail | null {
  const record = getSourceRecord(db, id);
  if (!record || record.kind !== 'apple-calendar' || record.state !== 'live') return null;
  if (phaseHidden(getSourceConnection(db, record.account_id).phase)) return null;
  const account = getSourceAccount(db, record.account_id);
  const r = db.prepare('SELECT * FROM apple_calendar_events WHERE record_id=?').get(id) as
    AppleCalendarEventRow | undefined;
  requireSource(r, 'source-registry-inconsistent');
  const calendar = appleCalendarCalendars(db, r.account_id).find((c) => c.calendar_id === r.calendar_id);
  const series =
    r.series_id === null
      ? undefined
      : (db
          .prepare('SELECT state,recurrence_json FROM apple_calendar_series WHERE account_id=? AND series_id=?')
          .get(r.account_id, r.series_id) as { state: string; recurrence_json: string } | undefined);
  const contacts = contactsOfRecord(db, id);
  const participants = appleCalendarParticipants(db, id).map((p): AppleCalendarParty => ({
    role: p.role,
    name: cleanOrNull(p.name),
    address: clean(p.address.replace(/^mailto:/i, '')),
    self: p.self,
    resource: p.resource,
    status: clean(p.participantStatus),
    participantRole: clean(p.participantRole),
    participantType: clean(p.participantType),
    contact: p.self || p.resource ? null : contacts.contactOf(p.address, p.address.replace(/^mailto:/i, '')),
  }));
  return {
    id,
    source: 'apple-calendar',
    accountId: account.id,
    accountLabel: clean(account.label ?? account.account_key),
    title: r.normalized_title,
    preview: r.normalized_preview,
    timestamp: r.timestamp,
    context: r.context,
    bodyMd: r.normalized_body,
    bodyFormat: r.body_format,
    bodyStatus: r.normalized_status,
    enabled: !!getSourceConnection(db, account.id).enabled,
    calendar: {
      id: r.calendar_id,
      name: clean(calendar?.title ?? r.calendar_id),
      kind: calendar?.kind ?? 'unknown',
      subscribed: calendar?.subscribed === 1,
    },
    when: when(r),
    floating: r.floating === 1,
    status: r.status,
    cancelledAt: r.cancelled_at,
    removedAt: r.removed_at,
    availability: clean(r.availability),
    recurrence:
      r.series_id === null
        ? null
        : {
            seriesId: r.series_id,
            originalStart: r.original_start,
            detached: r.detached === 1,
            rules: series?.state === 'fetched' ? (JSON.parse(series.recurrence_json) as string[]).map(clean) : null,
          },
    participants,
    location: cleanOrNull(r.location),
    structuredLocation: cleanOrNull(r.structured_location),
    deepLinkUri: r.deep_link,
    fields: [
      { label: 'Stored ID', value: record.id },
      { label: 'Calendar account', value: clean(account.account_key) },
      { label: 'Calendar ID', value: clean(r.calendar_id) },
      { label: 'Calendar item ID', value: clean(r.external_id) },
      { label: 'Occurrence', value: clean(r.occurrence_key) },
      { label: 'Occurrence ID', value: r.event_identifier === null ? 'Not recorded' : clean(r.event_identifier) },
      { label: 'Series ID', value: r.series_id === null ? 'Not recurring' : clean(r.series_id) },
      { label: 'Original start', value: r.original_start === null ? 'Not recurring' : clean(r.original_start) },
      { label: 'Availability', value: clean(r.availability) },
      // The event's own URL field (often a meeting page), as text: Calendar gives no link that opens the event itself.
      ...(r.deep_link === null ? [] : [{ label: 'Event URL', value: clean(r.deep_link) }]),
      { label: 'Source revision', value: String(record.revision) },
      { label: 'Created in Calendar', value: iso(r.created_at) },
      { label: 'Last modified in Calendar', value: iso(r.modified_at) },
      ...(r.cancelled_at === null ? [] : [{ label: 'Cancellation learned', value: iso(r.cancelled_at) }]),
      ...(r.removed_at === null ? [] : [{ label: 'No longer on the calendar since', value: iso(r.removed_at) }]),
    ],
  };
}
