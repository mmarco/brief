/**
 * Google Calendar's authoritative storage (migration 017). Every repository
 * mutation participates in the caller's transaction. A series' recurrence
 * lines are shared by its occurrences: stored once, newest by series update
 * time, and removed with the series' last live occurrence. Calendars are
 * refreshed from each occurrence's calendar snapshot and listed by the driver;
 * they stay for coverage until the account's data is deleted. Nothing here
 * reads or writes canonical Contacts.
 */
import { stmt } from '../statements';
import type { Db } from '../index';
import { getSourceConnection } from '../source/sourceAccounts';
import {
  calendarSeries,
  enumerateScopeByTable,
  normalizedColumns,
  readNormalized,
  upsertColumns,
  type NormalizedColumns,
} from '../source/sourceRepositoryHelpers';
import type { SourceRecord } from '../source/sourceRecords';
import {
  googleCalendarNativeKey,
  requireSource,
  validateScope,
  type GoogleCalendarParticipant,
  type SourcePayloads,
} from '../../source/contract';
import type { SourceRepository, StoredSource } from '../source/sourceRepository';

type Payload = SourcePayloads['google-calendar'];
export interface GoogleCalendarEventRow extends NormalizedColumns {
  record_id: string;
  account_id: string;
  calendar_id: string;
  event_id: string;
  ical_uid: string | null;
  status: Payload['status'];
  cancelled_at: number | null;
  event_type: string;
  series_id: string | null;
  original_start: string | null;
  start_ms: number | null;
  start_date: string | null;
  start_time_zone: string | null;
  end_ms: number | null;
  end_date: string | null;
  end_time_zone: string | null;
  all_day: number;
  timestamp: number;
  location: string | null;
  deep_link: string | null;
  conference_name: string | null;
  conference_uri: string | null;
  transparency: string | null;
  visibility: string | null;
  attendees_omitted: number;
  created_at: number | null;
  updated_at: number | null;
  provider_revision: string | null;
  context: Payload['context'];
  title: string | null;
  body: string;
  body_format: Payload['bodyFormat'];
  body_status: Payload['bodyStatus'];
  preview: string | null;
}
export interface GoogleCalendarCalendarRow {
  account_id: string;
  calendar_id: string;
  summary: string;
  time_zone: string | null;
  access_role: string;
  is_primary: number;
  state: 'listed' | 'unlisted' | 'unavailable';
  last_listed_at: number | null;
  error_code: string | null;
}
interface ParticipantRow {
  role: GoogleCalendarParticipant['role'];
  email: string;
  value: string;
  display_name: string | null;
  is_self: number;
  is_resource: number;
  optional: number;
  response_status: string | null;
  comment: string | null;
  additional_guests: number | null;
}

function writeCalendar(db: Db, accountId: string, p: Payload): void {
  stmt(
    db,
    `INSERT INTO google_calendar_calendars(account_id,calendar_id,summary,time_zone,access_role,is_primary) VALUES(?,?,?,?,?,?)
   ON CONFLICT(account_id,calendar_id) DO UPDATE SET summary=excluded.summary,time_zone=excluded.time_zone,access_role=excluded.access_role,is_primary=excluded.is_primary`,
  ).run(
    accountId,
    p.calendarId,
    p.calendar.summary,
    p.calendar.timeZone,
    p.calendar.accessRole,
    Number(p.calendar.primary),
  );
}
/**
 * A series' recurrence lines, stored once per account and calendar: a fetched
 * snapshot replaces an older or unavailable one; unavailable never erases
 * fetched rules; a series goes once no live occurrence of its account and
 * calendar references it.
 */
const SERIES = calendarSeries('google_calendar_series', 'google_calendar_events', ['account_id', 'calendar_id']);

export const googleCalendarRepository: SourceRepository = {
  source: 'google-calendar',
  publicationPolicy: 'per-page',
  validateScope,
  write(db, record, stored) {
    requireSource(db.inTransaction, 'google-calendar-transaction-required');
    const p = stored.payload;
    requireSource(p.source === 'google-calendar', 'source-mismatch');
    requireSource(p.timestamp !== null, 'google-calendar-missing-start');
    const previous = stmt(db, 'SELECT calendar_id,series_id FROM google_calendar_events WHERE record_id=?').get(
      record.id,
    ) as { calendar_id: string; series_id: string | null } | undefined;
    writeCalendar(db, record.account_id, p);
    if (p.seriesId !== null && p.series !== null)
      SERIES.write(db, [record.account_id, p.calendarId], p.seriesId, p.series);
    const row: GoogleCalendarEventRow = {
      record_id: record.id,
      account_id: record.account_id,
      calendar_id: p.calendarId,
      event_id: p.eventId,
      ical_uid: p.icalUid,
      status: p.status,
      cancelled_at: p.cancelledAt,
      event_type: p.eventType,
      series_id: p.seriesId,
      original_start: p.originalStart,
      start_ms: p.start.instant,
      start_date: p.start.date,
      start_time_zone: p.start.timeZone,
      end_ms: p.end.instant,
      end_date: p.end.date,
      end_time_zone: p.end.timeZone,
      all_day: Number(p.allDay),
      timestamp: p.timestamp,
      location: p.location,
      deep_link: p.deepLink ?? null,
      conference_name: p.conference?.name ?? null,
      conference_uri: p.conference?.uri ?? null,
      transparency: p.transparency,
      visibility: p.visibility,
      attendees_omitted: Number(p.attendeesOmitted),
      created_at: p.createdAt,
      updated_at: p.updatedAt,
      provider_revision: p.providerRevision ?? null,
      context: p.context,
      title: p.title,
      body: p.body,
      body_format: p.bodyFormat,
      body_status: p.bodyStatus,
      preview: p.preview ?? null,
      ...normalizedColumns(stored.normalized),
    };
    upsertColumns(db, 'google_calendar_events', row);
    if (previous && (previous.series_id !== p.seriesId || previous.calendar_id !== p.calendarId))
      SERIES.collect(db, [record.account_id, previous.calendar_id], previous.series_id);
    stmt(db, 'DELETE FROM google_calendar_event_participants WHERE record_id=?').run(record.id);
    const party = stmt(
      db,
      `INSERT INTO google_calendar_event_participants(record_id,ordinal,role,email,value,display_name,is_self,is_resource,optional,response_status,comment,additional_guests)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    p.participants.forEach((x, i) =>
      party.run(
        record.id,
        i,
        x.role,
        x.email,
        x.value,
        x.name,
        Number(x.self),
        Number(x.resource),
        Number(x.optional),
        x.responseStatus,
        x.comment,
        x.additionalGuests,
      ),
    );
    stmt(db, 'DELETE FROM google_calendar_attachments WHERE record_id=?').run(record.id);
    const link = stmt(
      db,
      'INSERT INTO google_calendar_attachments(record_id,ordinal,title,url,mime_type,file_id) VALUES(?,?,?,?,?,?)',
    );
    p.attachments.forEach((a, i) => link.run(record.id, i, a.title, a.url, a.mimeType, a.fileId));
  },
  readStored(db, record): StoredSource | undefined {
    const r = stmt(db, 'SELECT * FROM google_calendar_events WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as GoogleCalendarEventRow | undefined;
    if (!r) return;
    const calendar = googleCalendarCalendar(db, r.account_id, r.calendar_id);
    requireSource(calendar, 'source-registry-inconsistent');
    const payload: Payload = {
      source: 'google-calendar',
      nativeKey: record.native_key,
      calendarId: r.calendar_id,
      eventId: r.event_id,
      calendar: {
        summary: calendar.summary,
        timeZone: calendar.time_zone,
        accessRole: calendar.access_role,
        primary: calendar.is_primary === 1,
      },
      context: r.context,
      title: r.title,
      timestamp: r.timestamp,
      body: r.body,
      bodyFormat: r.body_format,
      bodyStatus: r.body_status,
      ...(r.preview === null ? {} : { preview: r.preview }),
      ...(r.deep_link === null ? {} : { deepLink: r.deep_link }),
      ...(r.provider_revision === null ? {} : { providerRevision: r.provider_revision }),
      icalUid: r.ical_uid,
      status: r.status,
      cancelledAt: r.cancelled_at,
      eventType: r.event_type,
      seriesId: r.series_id,
      originalStart: r.original_start,
      series: r.series_id === null ? null : SERIES.read(db, [r.account_id, r.calendar_id], r.series_id),
      start: { instant: r.start_ms, date: r.start_date, timeZone: r.start_time_zone },
      end: { instant: r.end_ms, date: r.end_date, timeZone: r.end_time_zone },
      allDay: r.all_day === 1,
      location: r.location,
      conference: r.conference_uri === null ? null : { name: r.conference_name, uri: r.conference_uri },
      transparency: r.transparency,
      visibility: r.visibility,
      attendeesOmitted: r.attendees_omitted === 1,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      participants: googleCalendarParticipants(db, record.id),
      attachments: (
        stmt(
          db,
          'SELECT title,url,mime_type,file_id FROM google_calendar_attachments WHERE record_id=? ORDER BY ordinal',
        ).all(record.id) as Array<{ title: string; url: string; mime_type: string | null; file_id: string | null }>
      ).map((a) => ({ title: a.title, url: a.url, mimeType: a.mime_type, fileId: a.file_id })),
    };
    return { payload, normalized: readNormalized(r) };
  },
  remove(db, record) {
    requireSource(db.inTransaction, 'google-calendar-transaction-required');
    const row = stmt(
      db,
      'SELECT calendar_id,series_id FROM google_calendar_events WHERE record_id=? AND account_id=?',
    ).get(record.id, record.account_id) as { calendar_id: string; series_id: string | null } | undefined;
    stmt(db, 'DELETE FROM google_calendar_events WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
    if (row) SERIES.collect(db, [record.account_id, row.calendar_id], row.series_id);
  },
  enumerateScope: (db, account, scope, after, limit) =>
    enumerateScopeByTable(db, 'google_calendar_events', account, scope, after, limit),
};

export function googleCalendarParticipants(db: Db, recordId: string): GoogleCalendarParticipant[] {
  return (
    stmt(db, 'SELECT * FROM google_calendar_event_participants WHERE record_id=? ORDER BY ordinal').all(
      recordId,
    ) as ParticipantRow[]
  ).map((x) => ({
    role: x.role,
    email: x.email,
    value: x.value,
    name: x.display_name,
    self: x.is_self === 1,
    resource: x.is_resource === 1,
    optional: x.optional === 1,
    responseStatus: x.response_status,
    comment: x.comment,
    additionalGuests: x.additional_guests,
  }));
}
export function googleCalendarCalendar(
  db: Db,
  accountId: string,
  calendarId: string,
): GoogleCalendarCalendarRow | undefined {
  return stmt(db, 'SELECT * FROM google_calendar_calendars WHERE account_id=? AND calendar_id=?').get(
    accountId,
    calendarId,
  ) as GoogleCalendarCalendarRow | undefined;
}
export function googleCalendarCalendars(db: Db, accountId: string): GoogleCalendarCalendarRow[] {
  return stmt(
    db,
    'SELECT * FROM google_calendar_calendars WHERE account_id=? ORDER BY is_primary DESC,summary,calendar_id',
  ).all(accountId) as GoogleCalendarCalendarRow[];
}

/** The stored payload of one occurrence, for the cancellation policy. Read from committed rows. */
export function storedGoogleCalendarOccurrence(
  db: Db,
  accountId: string,
  calendarId: string,
  eventId: string,
): Payload | undefined {
  const record = stmt(db, "SELECT * FROM source_records WHERE account_id=? AND native_key=? AND state='live'").get(
    accountId,
    googleCalendarNativeKey(calendarId, eventId),
  ) as SourceRecord | undefined;
  if (!record) return;
  const stored = googleCalendarRepository.readStored(db, record);
  return stored?.payload.source === 'google-calendar' ? stored.payload : undefined;
}

export interface ListedCalendar {
  calendarId: string;
  summary: string;
  timeZone: string | null;
  accessRole: string;
  primary: boolean;
}
/**
 * Record the calendar list the driver just read: listed calendars are
 * upserted, the account's other calendars become `unlisted` (their
 * occurrences stay). Fenced by generation so a disconnected import cannot
 * write. Coverage only; never source records.
 */
export function recordListedCalendars(
  db: Db,
  accountId: string,
  generation: number,
  listed: readonly ListedCalendar[],
  now: number,
): void {
  db.transaction(() => {
    const c = getSourceConnection(db, accountId);
    requireSource(c.enabled && c.generation === generation, 'stale-generation');
    const upsert = stmt(
      db,
      `INSERT INTO google_calendar_calendars(account_id,calendar_id,summary,time_zone,access_role,is_primary,state,last_listed_at,error_code)
     VALUES(?,?,?,?,?,?,'listed',?,NULL) ON CONFLICT(account_id,calendar_id) DO UPDATE SET summary=excluded.summary,time_zone=excluded.time_zone,
     access_role=excluded.access_role,is_primary=excluded.is_primary,last_listed_at=excluded.last_listed_at,
     state=CASE WHEN google_calendar_calendars.state='unavailable' THEN 'unavailable' ELSE 'listed' END`,
    );
    for (const l of listed)
      upsert.run(accountId, l.calendarId, l.summary, l.timeZone, l.accessRole, Number(l.primary), now);
    const ids = new Set(listed.map((l) => l.calendarId));
    for (const row of googleCalendarCalendars(db, accountId))
      if (!ids.has(row.calendar_id))
        stmt(db, "UPDATE google_calendar_calendars SET state='unlisted' WHERE account_id=? AND calendar_id=?").run(
          accountId,
          row.calendar_id,
        );
  }).immediate();
}
/** One calendar's import outcome: `listed` after a successful walk or catch-up, `unavailable` with its code. */
export function markGoogleCalendar(
  db: Db,
  accountId: string,
  generation: number,
  calendarId: string,
  state: 'listed' | 'unavailable',
  errorCode: string | null,
): void {
  db.transaction(() => {
    const c = getSourceConnection(db, accountId);
    requireSource(c.enabled && c.generation === generation, 'stale-generation');
    stmt(db, 'UPDATE google_calendar_calendars SET state=?,error_code=? WHERE account_id=? AND calendar_id=?').run(
      state,
      errorCode,
      accountId,
      calendarId,
    );
  }).immediate();
}
