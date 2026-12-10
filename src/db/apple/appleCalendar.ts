/**
 * Apple Calendar's authoritative storage (migration 020). Every repository
 * mutation participates in the caller's transaction. A series' recurrence
 * lines are shared by its occurrences: stored once per account, newest by
 * series update time, and removed with the series' last live occurrence.
 * Calendars are refreshed from each occurrence's calendar snapshot and from
 * the driver's listing; they stay for coverage until the account's data is
 * deleted. Nothing here reads or writes canonical Contacts, and nothing here
 * writes the Mac's Calendar.
 *
 * `removed_at` and `last_seen_walk` are deliberately NOT part of the payload:
 * the keep-and-mark pass (src/main/appleCalendarWalk.ts) owns them, and a mark
 * must not create a record revision.
 */
import { stmt } from '../statements';
import type { Db } from '../index';
import { recordBoundsSql, type RecordBounds } from '../recordBounds';
export function listedAppleCalendarIds(db: Db, accountId: string): string[] {
  return (
    stmt(db, "SELECT calendar_id FROM apple_calendar_calendars WHERE account_id=? AND state='listed'").all(
      accountId,
    ) as Array<{ calendar_id: string }>
  ).map((r) => r.calendar_id);
}
/**
 * Marks the account's in-window occurrences that the walk did not see. `keep`: the event identifiers (guids) of the
 * occurrences that are set aside; a set-aside occurrence is never marked (make-source-imports-resilient D6).
 */
export function markMissingAppleCalendarEvents(
  db: Db,
  accountId: string,
  at: number,
  walkId: string,
  bounds: RecordBounds,
  keep: readonly string[] = [],
): number {
  const inWindow = recordBoundsSql('e', bounds)!;
  return stmt(
    db,
    `UPDATE apple_calendar_events AS e SET removed_at=?
      WHERE e.account_id=? AND e.removed_at IS NULL AND ${inWindow.sql}
       AND (e.last_seen_walk IS NULL OR e.last_seen_walk<>?)
       AND (e.event_identifier IS NULL OR e.event_identifier NOT IN (SELECT value FROM json_each(?)))`,
  ).run(at, accountId, ...inWindow.params, walkId, JSON.stringify(keep)).changes;
}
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
  appleCalendarNativeKey,
  requireSource,
  validateScope,
  type AppleCalendarKind,
  type AppleCalendarParticipant,
  type SourcePayloads,
} from '../../source/contract';
import type { SourceRepository, StoredSource } from '../source/sourceRepository';

type Payload = SourcePayloads['apple-calendar'];

export interface AppleCalendarEventRow extends NormalizedColumns {
  record_id: string;
  account_id: string;
  external_id: string;
  occurrence_key: string;
  event_identifier: string | null;
  calendar_id: string;
  status: Payload['status'];
  cancelled_at: number | null;
  removed_at: number | null;
  last_seen_walk: string | null;
  availability: string;
  detached: number;
  series_id: string | null;
  original_start: string | null;
  start_ms: number | null;
  start_date: string | null;
  start_time_zone: string | null;
  end_ms: number | null;
  end_date: string | null;
  end_time_zone: string | null;
  floating: number;
  all_day: number;
  timestamp: number;
  location: string | null;
  structured_location: string | null;
  deep_link: string | null;
  created_at: number | null;
  modified_at: number | null;
  context: Payload['context'];
  title: string | null;
  body: string;
  body_format: Payload['bodyFormat'];
  body_status: Payload['bodyStatus'];
  preview: string | null;
}
export interface AppleCalendarCalendarRow {
  account_id: string;
  calendar_id: string;
  title: string;
  kind: AppleCalendarKind;
  immutable: number;
  subscribed: number;
  state: 'listed' | 'unlisted' | 'unavailable';
  last_listed_at: number | null;
  error_code: string | null;
}
interface ParticipantRow {
  role: AppleCalendarParticipant['role'];
  address: string;
  value: string;
  display_name: string | null;
  is_self: number;
  is_resource: number;
  participant_status: string;
  participant_role: string;
  participant_type: string;
}

/** The calendar as this occurrence reported it. Never changes a calendar's listing state. */
function writeCalendar(db: Db, accountId: string, p: Payload): void {
  stmt(
    db,
    `INSERT INTO apple_calendar_calendars(account_id,calendar_id,title,kind,immutable,subscribed) VALUES(?,?,?,?,?,?)
   ON CONFLICT(account_id,calendar_id) DO UPDATE SET title=excluded.title,kind=excluded.kind,immutable=excluded.immutable,subscribed=excluded.subscribed`,
  ).run(
    accountId,
    p.calendarId,
    p.calendar.title,
    p.calendar.kind,
    Number(p.calendar.immutable),
    Number(p.calendar.subscribed),
  );
}
/**
 * A series' recurrence lines, stored once per account: fetched lines replace
 * older or unavailable ones; unavailable never erases fetched rules; a series
 * goes once no live occurrence of its account references it.
 */
const SERIES = calendarSeries('apple_calendar_series', 'apple_calendar_events', ['account_id']);

export const appleCalendarRepository: SourceRepository = {
  source: 'apple-calendar',
  publicationPolicy: 'per-page',
  validateScope,
  write(db, record, stored) {
    requireSource(db.inTransaction, 'apple-calendar-transaction-required');
    const p = stored.payload;
    requireSource(p.source === 'apple-calendar', 'source-mismatch');
    requireSource(p.timestamp !== null, 'apple-calendar-missing-start');
    const previous = stmt(
      db,
      'SELECT series_id,last_seen_walk,removed_at FROM apple_calendar_events WHERE record_id=?',
    ).get(record.id) as
      { series_id: string | null; last_seen_walk: string | null; removed_at: number | null } | undefined;
    writeCalendar(db, record.account_id, p);
    if (p.seriesId !== null && p.series !== null) SERIES.write(db, [record.account_id], p.seriesId, p.series);
    const row: AppleCalendarEventRow = {
      record_id: record.id,
      account_id: record.account_id,
      external_id: p.externalId,
      occurrence_key: p.occurrenceKey,
      event_identifier: p.eventIdentifier,
      calendar_id: p.calendarId,
      status: p.status,
      cancelled_at: p.cancelledAt,
      // The walk owns these two columns (`sighted` below and the marking pass);
      // a write only preserves what is there.
      removed_at: previous?.removed_at ?? null,
      last_seen_walk: previous?.last_seen_walk ?? null,
      availability: p.availability,
      detached: Number(p.detached),
      series_id: p.seriesId,
      original_start: p.originalStart,
      start_ms: p.start.instant,
      start_date: p.start.date,
      start_time_zone: p.start.timeZone,
      end_ms: p.end.instant,
      end_date: p.end.date,
      end_time_zone: p.end.timeZone,
      floating: Number(p.floating),
      all_day: Number(p.allDay),
      timestamp: p.timestamp,
      location: p.location,
      structured_location: p.structuredLocation,
      deep_link: p.deepLink ?? null,
      created_at: p.createdAt,
      modified_at: p.modifiedAt,
      context: p.context,
      title: p.title,
      body: p.body,
      body_format: p.bodyFormat,
      body_status: p.bodyStatus,
      preview: p.preview ?? null,
      ...normalizedColumns(stored.normalized),
    };
    upsertColumns(db, 'apple_calendar_events', row);
    if (previous && previous.series_id !== p.seriesId) SERIES.collect(db, [record.account_id], previous.series_id);
    stmt(db, 'DELETE FROM apple_calendar_event_participants WHERE record_id=?').run(record.id);
    const party = stmt(
      db,
      `INSERT INTO apple_calendar_event_participants(record_id,ordinal,role,address,value,display_name,is_self,is_resource,participant_status,participant_role,participant_type)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    );
    p.participants.forEach((x, i) =>
      party.run(
        record.id,
        i,
        x.role,
        x.address,
        x.value,
        x.name,
        Number(x.self),
        Number(x.resource),
        x.participantStatus,
        x.participantRole,
        x.participantType,
      ),
    );
  },
  /**
   * This walk saw the occurrence, changed or not. Stamping the account's
   * current walk is what lets the completion pass tell an occurrence that is
   * still on the calendar from one that is gone, and seeing it again clears a
   * removal mark from an earlier walk. Commits with the record.
   */
  sighted(db, record) {
    requireSource(db.inTransaction, 'apple-calendar-transaction-required');
    stmt(
      db,
      `UPDATE apple_calendar_events SET
      last_seen_walk=(SELECT walk_id FROM apple_calendar_account_state WHERE account_id=?),
      removed_at=NULL WHERE record_id=? AND account_id=?`,
    ).run(record.account_id, record.id, record.account_id);
  },
  readStored(db, record): StoredSource | undefined {
    const r = stmt(db, 'SELECT * FROM apple_calendar_events WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as AppleCalendarEventRow | undefined;
    if (!r) return;
    const calendar = appleCalendarCalendar(db, r.account_id, r.calendar_id);
    requireSource(calendar, 'source-registry-inconsistent');
    const account = stmt(db, 'SELECT account_key FROM source_accounts WHERE id=?').get(r.account_id) as
      { account_key: string } | undefined;
    requireSource(account, 'source-registry-inconsistent');
    const payload: Payload = {
      source: 'apple-calendar',
      nativeKey: record.native_key,
      accountKey: account.account_key,
      externalId: r.external_id,
      occurrenceKey: r.occurrence_key,
      eventIdentifier: r.event_identifier,
      calendarId: r.calendar_id,
      calendar: {
        title: calendar.title,
        kind: calendar.kind,
        immutable: calendar.immutable === 1,
        subscribed: calendar.subscribed === 1,
      },
      context: r.context,
      title: r.title,
      timestamp: r.timestamp,
      body: r.body,
      bodyFormat: r.body_format,
      bodyStatus: r.body_status,
      ...(r.preview === null ? {} : { preview: r.preview }),
      ...(r.deep_link === null ? {} : { deepLink: r.deep_link }),
      status: r.status,
      cancelledAt: r.cancelled_at,
      availability: r.availability,
      detached: r.detached === 1,
      seriesId: r.series_id,
      originalStart: r.original_start,
      series: r.series_id === null ? null : SERIES.read(db, [r.account_id], r.series_id),
      start: { instant: r.start_ms, date: r.start_date, timeZone: r.start_time_zone },
      end: { instant: r.end_ms, date: r.end_date, timeZone: r.end_time_zone },
      allDay: r.all_day === 1,
      floating: r.floating === 1,
      location: r.location,
      structuredLocation: r.structured_location,
      createdAt: r.created_at,
      modifiedAt: r.modified_at,
      participants: appleCalendarParticipants(db, record.id),
    };
    return { payload, normalized: readNormalized(r) };
  },
  remove(db, record) {
    requireSource(db.inTransaction, 'apple-calendar-transaction-required');
    const row = stmt(db, 'SELECT series_id FROM apple_calendar_events WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as { series_id: string | null } | undefined;
    stmt(db, 'DELETE FROM apple_calendar_events WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
    if (row) SERIES.collect(db, [record.account_id], row.series_id);
  },
  enumerateScope: (db, account, scope, after, limit) =>
    enumerateScopeByTable(db, 'apple_calendar_events', account, scope, after, limit),
};

export function appleCalendarParticipants(db: Db, recordId: string): AppleCalendarParticipant[] {
  return (
    stmt(db, 'SELECT * FROM apple_calendar_event_participants WHERE record_id=? ORDER BY ordinal').all(
      recordId,
    ) as ParticipantRow[]
  ).map((x) => ({
    role: x.role,
    address: x.address,
    value: x.value,
    name: x.display_name,
    self: x.is_self === 1,
    resource: x.is_resource === 1,
    participantStatus: x.participant_status,
    participantRole: x.participant_role,
    participantType: x.participant_type,
  }));
}
export function appleCalendarCalendar(
  db: Db,
  accountId: string,
  calendarId: string,
): AppleCalendarCalendarRow | undefined {
  return stmt(db, 'SELECT * FROM apple_calendar_calendars WHERE account_id=? AND calendar_id=?').get(
    accountId,
    calendarId,
  ) as AppleCalendarCalendarRow | undefined;
}
export function appleCalendarCalendars(db: Db, accountId: string): AppleCalendarCalendarRow[] {
  return stmt(db, 'SELECT * FROM apple_calendar_calendars WHERE account_id=? ORDER BY title,calendar_id').all(
    accountId,
  ) as AppleCalendarCalendarRow[];
}

/** The stored payload of one occurrence, for the cancellation policy. Read from committed rows. */
export function storedAppleCalendarOccurrence(
  db: Db,
  accountId: string,
  externalId: string,
  occurrenceKey: string,
): Payload | undefined {
  const record = stmt(db, "SELECT * FROM source_records WHERE account_id=? AND native_key=? AND state='live'").get(
    accountId,
    appleCalendarNativeKey(externalId, occurrenceKey),
  ) as SourceRecord | undefined;
  if (!record) return;
  const stored = appleCalendarRepository.readStored(db, record);
  return stored?.payload.source === 'apple-calendar' ? stored.payload : undefined;
}

export interface ListedAppleCalendar {
  calendarId: string;
  title: string;
  kind: AppleCalendarKind;
  immutable: boolean;
  subscribed: boolean;
}
/**
 * Record the calendar list the driver just read for this account: listed
 * calendars are upserted, the account's other calendars become `unlisted`
 * (their occurrences stay). Fenced by generation so a disconnected import
 * cannot write. Coverage only; never source records.
 */
export function recordListedAppleCalendars(
  db: Db,
  accountId: string,
  generation: number,
  listed: readonly ListedAppleCalendar[],
  now: number,
): void {
  db.transaction(() => {
    const c = getSourceConnection(db, accountId);
    requireSource(c.enabled && c.generation === generation, 'stale-generation');
    const upsert = stmt(
      db,
      `INSERT INTO apple_calendar_calendars(account_id,calendar_id,title,kind,immutable,subscribed,state,last_listed_at,error_code)
     VALUES(?,?,?,?,?,?,'listed',?,NULL) ON CONFLICT(account_id,calendar_id) DO UPDATE SET title=excluded.title,kind=excluded.kind,
     immutable=excluded.immutable,subscribed=excluded.subscribed,last_listed_at=excluded.last_listed_at,state='listed',error_code=NULL`,
    );
    for (const l of listed)
      upsert.run(accountId, l.calendarId, l.title, l.kind, Number(l.immutable), Number(l.subscribed), now);
    const ids = new Set(listed.map((l) => l.calendarId));
    for (const row of appleCalendarCalendars(db, accountId))
      if (!ids.has(row.calendar_id))
        stmt(db, "UPDATE apple_calendar_calendars SET state='unlisted' WHERE account_id=? AND calendar_id=?").run(
          accountId,
          row.calendar_id,
        );
  }).immediate();
}
/** One calendar's read outcome: `listed` after a successful slice, `unavailable` with its code. */
export function markAppleCalendar(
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
    stmt(db, 'UPDATE apple_calendar_calendars SET state=?,error_code=? WHERE account_id=? AND calendar_id=?').run(
      state,
      errorCode,
      accountId,
      calendarId,
    );
  }).immediate();
}
