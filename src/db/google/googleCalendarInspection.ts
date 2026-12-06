/**
 * Content inspection for Google Calendar: summaries with coverage, a
 * summary-only keyset list and one detail, read straight from the source
 * tables (migration 017). Never legacy Content, search or Contacts. Accounts
 * whose deletion is pending are hidden. Every text value leaves through the
 * shared sanitizer.
 */
import type { Db } from '../index';
import type {
  CalendarParty,
  CalendarWhen,
  GoogleCalendarDetail,
  InspectionListRequest,
  InspectionPage,
  InspectionSummary,
  InspectionItem,
} from '../../shared/web/sourceInspection';
import { MAX_LIMIT, decodeCursor, encodeCursor } from '../_cursor';
import { getSourceAccount, getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { getSourceRecord } from '../source/sourceRecords';
import { sourceCheckpoint } from '../source/sourceSync';
import { googleCalendarAccounts } from './googleCalendarAccounts';
import { googleCalendarCalendars, googleCalendarParticipants, type GoogleCalendarEventRow } from './googleCalendar';
import { GOOGLE_CALENDAR_STREAM, parseGoogleCalendarCheckpoint } from '../../source/checkpoints';
import { requireSource } from '../../source/contract';
import { contactsOfRecord, recordContacts, rowPerson } from '../contacts/recordContacts';
import {
  cleanText as clean,
  cleanTextOrNull as cleanOrNull,
  pageOf,
  listableAccount,
  emptyPage,
} from '../source/inspectionHelpers';

const iso = (ms: number | null) => (ms === null ? 'Not recorded' : new Date(ms).toISOString());

export function googleCalendarSummaries(db: Db): InspectionSummary[] {
  const accounts = googleCalendarAccounts(db);
  const empty = { count: 0, cancelledCount: 0, pendingBodies: 0, pendingAttachments: 0, failedAttachments: 0 };
  if (!accounts.length)
    return [
      {
        source: 'google-calendar',
        accountId: null,
        label: 'Google Calendar',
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
      source: 'google-calendar' as const,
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
        "SELECT count(*) count,coalesce(sum(status='cancelled'),0) cancelledCount FROM google_calendar_events WHERE account_id=?",
      )
      .get(account.id) as { count: number; cancelledCount: number };
    const cp = parseGoogleCalendarCheckpoint(sourceCheckpoint(db, account.id, GOOGLE_CALENDAR_STREAM));
    const listed = cp?.calendars.filter((c) => c.listing === 'listed') ?? [];
    // The future edge every listed calendar has covered: the most conservative one.
    const covered = listed.map((c) => c.coveredUpper);
    const upperBound = covered.length && covered.every((x): x is number => x !== null) ? Math.min(...covered) : null;
    return {
      ...base,
      ...empty,
      ...counts,
      phase: cp === null ? 'not-imported' : cp.walkCompletedAt !== null ? 'complete' : 'importing',
      lastSuccess: cp?.lastSuccessAt ?? null,
      lowerBound: cp?.lower ?? null,
      upperBound,
      calendars: googleCalendarCalendars(db, account.id).map((c) => ({
        id: c.calendar_id,
        name: clean(c.summary),
        state: c.state,
      })),
    };
  });
}

function when(
  r: Pick<
    GoogleCalendarEventRow,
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

type ListRow = GoogleCalendarEventRow & { calendar_name: string | null };
export function listGoogleCalendarContent(db: Db, request: InspectionListRequest): InspectionPage {
  requireSource(request.source === 'google-calendar', 'invalid-inspection-source');
  requireSource(Number.isInteger(request.limit) && request.limit > 0 && request.limit <= MAX_LIMIT, 'invalid-limit');
  const accountId = listableAccount(db, request, 'google-calendar');
  if (accountId === null) return emptyPage();
  const cursor = request.cursor === undefined ? null : decodeCursor(request.cursor);
  if (cursor)
    requireSource(
      encodeCursor(cursor.timestamp, cursor.id) === request.cursor && Number.isSafeInteger(cursor.timestamp),
      'invalid-cursor',
    );
  // Summary columns only: never the description body.
  const rows = db
    .prepare(
      `SELECT e.record_id,e.normalized_title,e.normalized_preview,e.timestamp,e.context,e.status,e.location,
    e.all_day,e.start_ms,e.end_ms,e.start_date,e.end_date,e.start_time_zone,e.end_time_zone,c.summary calendar_name
    FROM google_calendar_events e LEFT JOIN google_calendar_calendars c ON c.account_id=e.account_id AND c.calendar_id=e.calendar_id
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
    source: 'google-calendar',
    accountId,
    title: cleanOrNull(r.normalized_title),
    who: rowPerson(contacts.get(r.record_id), { calendar: true }),
    // The location leads the preview; the description's preview follows.
    preview: clean(
      [r.location, r.normalized_preview].filter((x): x is string => !!x && x.trim().length > 0).join(' · '),
    ),
    timestamp: r.timestamp,
    context: r.context,
    label: cleanOrNull(r.calendar_name),
    when: when(r),
    cancelled: r.status === 'cancelled',
  }));
  return { rows: items, nextCursor };
}

export function inspectGoogleCalendar(db: Db, id: string): GoogleCalendarDetail | null {
  const record = getSourceRecord(db, id);
  if (!record || record.kind !== 'google-calendar' || record.state !== 'live') return null;
  if (phaseHidden(getSourceConnection(db, record.account_id).phase)) return null;
  const account = getSourceAccount(db, record.account_id);
  const r = db.prepare('SELECT * FROM google_calendar_events WHERE record_id=?').get(id) as
    GoogleCalendarEventRow | undefined;
  requireSource(r, 'source-registry-inconsistent');
  const calendar = googleCalendarCalendars(db, r.account_id).find((c) => c.calendar_id === r.calendar_id);
  const series =
    r.series_id === null
      ? undefined
      : (db
          .prepare(
            'SELECT state,recurrence_json FROM google_calendar_series WHERE account_id=? AND calendar_id=? AND series_id=?',
          )
          .get(r.account_id, r.calendar_id, r.series_id) as { state: string; recurrence_json: string } | undefined);
  const contacts = contactsOfRecord(db, id);
  const participants = googleCalendarParticipants(db, id).map((p): CalendarParty => ({
    role: p.role,
    name: cleanOrNull(p.name),
    address: clean(p.email),
    self: p.self,
    resource: p.resource,
    optional: p.optional,
    response: cleanOrNull(p.responseStatus),
    comment: cleanOrNull(p.comment),
    additionalGuests: p.additionalGuests,
    contact: p.self || p.resource ? null : contacts.contactOf(p.email),
  }));
  const attachments = (
    db
      .prepare('SELECT title,url,mime_type FROM google_calendar_attachments WHERE record_id=? ORDER BY ordinal')
      .all(id) as Array<{ title: string; url: string; mime_type: string | null }>
  ).map((a) => ({ title: clean(a.title), url: a.url, mimeType: cleanOrNull(a.mime_type) }));
  return {
    id,
    source: 'google-calendar',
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
      name: clean(calendar?.summary ?? r.calendar_id),
      timeZone: calendar?.time_zone ?? null,
      primary: calendar?.is_primary === 1,
    },
    when: when(r),
    status: r.status,
    cancelledAt: r.cancelled_at,
    eventType: clean(r.event_type),
    recurrence:
      r.series_id === null
        ? null
        : {
            seriesId: r.series_id,
            originalStart: r.original_start,
            rules: series?.state === 'fetched' ? (JSON.parse(series.recurrence_json) as string[]).map(clean) : null,
          },
    participants,
    attendeesOmitted: r.attendees_omitted === 1,
    location: cleanOrNull(r.location),
    conference: r.conference_uri === null ? null : { name: cleanOrNull(r.conference_name), uri: r.conference_uri },
    attachments,
    transparency: r.transparency,
    visibility: r.visibility,
    deepLinkUri: r.deep_link,
    fields: [
      { label: 'Stored ID', value: record.id },
      { label: 'Calendar ID', value: clean(r.calendar_id) },
      { label: 'Event ID', value: clean(r.event_id) },
      { label: 'iCalendar UID', value: r.ical_uid === null ? 'Not recorded' : clean(r.ical_uid) },
      { label: 'Series ID', value: r.series_id === null ? 'Not recurring' : clean(r.series_id) },
      { label: 'Original start', value: r.original_start === null ? 'Not recurring' : clean(r.original_start) },
      { label: 'Provider revision', value: r.provider_revision === null ? 'Not recorded' : clean(r.provider_revision) },
      { label: 'Source revision', value: String(record.revision) },
      { label: 'Created at Google', value: iso(r.created_at) },
      { label: 'Updated at Google', value: iso(r.updated_at) },
      ...(r.cancelled_at === null ? [] : [{ label: 'Cancellation learned', value: iso(r.cancelled_at) }]),
    ],
  };
}
