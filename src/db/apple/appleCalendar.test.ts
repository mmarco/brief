/**
 * Apple Calendar's repository: the shared increment-2 acceptance contract,
 * plus what is Apple's own — occurrence identity under one external id, series
 * rules shared and collected, calendars kept for coverage, and the removal
 * mark surviving an update without creating a revision.
 */
import { describe, expect, it } from 'vitest';
import { allDayKey } from '../../shared/web/allDayDate';
import { sourceAcceptanceSuite } from '../../index/testing/sourceAcceptance';
import { fixturePayload } from '../../index/testing/sourceFixture';
import {
  appleCalendarCalendars,
  appleCalendarRepository,
  markAppleCalendar,
  recordListedAppleCalendars,
  storedAppleCalendarOccurrence,
} from './appleCalendar';
import { open, type Db } from '../index';
import { beginSourceOperation, ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { readSourceRecords } from '../source/sourceRecords';
import { SourceIngestion } from '../../index/sourceIngestion';
import { appleCalendarNativeKey, type SourceEnvelope, type SourcePayloads } from '../../source/contract';

type Payload = SourcePayloads['apple-calendar'];

sourceAcceptanceSuite({
  source: 'apple-calendar',
  repository: () => appleCalendarRepository,
  payload: (key, accountKey) => ({
    ...(fixturePayload(key, 'apple-calendar') as Payload),
    nativeKey: key,
    externalId: key,
    accountKey: accountKey ?? 'fixture',
  }),
});

const ACCOUNT = 'calendar-account:ABC-123';
function occurrence(externalId: string, occurrenceKey: string, over: Partial<Payload> = {}): Payload {
  const p = fixturePayload(externalId, 'apple-calendar') as Payload;
  return {
    ...p,
    accountKey: ACCOUNT,
    externalId,
    occurrenceKey,
    nativeKey: appleCalendarNativeKey(externalId, occurrenceKey),
    ...over,
  };
}
const weekly = (updatedAt: number | null, rule = 'RRULE:FREQ=WEEKLY') => ({
  state: 'fetched' as const,
  recurrence: [rule],
  updatedAt,
});

function setup(): {
  db: Db;
  account: string;
  send(mutations: Extract<SourceEnvelope, { type: 'batch' }>['mutations']): void;
} {
  const db = open(':memory:');
  const account = ensureSourceAccount(db, 'apple-calendar', ACCOUNT).id;
  setSourceEnabled(db, account, true);
  const op = beginSourceOperation(db, account, 'apple-calendar-v1');
  const ingest = new SourceIngestion(
    db,
    { 'apple-calendar': appleCalendarRepository },
    { limits: { records: 100, bytes: 1_000_000 } },
  );
  let sequence = 0;
  return {
    db,
    account,
    send(mutations) {
      ingest.accept(
        {
          contractVersion: 1,
          source: 'apple-calendar',
          accountId: account,
          streamId: 'apple-calendar-v1',
          ingestionOperationId: op.ingestion_operation_id!,
          generation: op.generation,
          batchId: `b${sequence}`,
          sequence,
          checkpoint: sequence,
          type: 'batch',
          terminal: false,
          mutations,
        },
        'available',
      );
      sequence++;
    },
  };
}
const count = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;

describe('Apple Calendar repository', () => {
  it('round-trips a timed occurrence, an all-day one and a floating one', () => {
    const t = setup();
    try {
      const timed = occurrence('ext-1', '1000', {
        start: { instant: 1000, date: null, timeZone: 'America/New_York' },
        end: { instant: 5000, date: null, timeZone: 'Europe/London' },
        timestamp: 1000,
        location: 'Room 4',
        structuredLocation: 'HQ, Room 4',
        deepLink: 'ical://ext-1',
        participants: [
          {
            role: 'organizer',
            address: 'mailto:Anna@Example.com',
            value: 'anna@example.com',
            name: 'Anna',
            self: false,
            resource: false,
            participantStatus: 'accepted',
            participantRole: 'chair',
            participantType: 'person',
          },
          {
            role: 'attendee',
            address: 'urn:apple:resource:room-4',
            value: 'urn:apple:resource:room-4',
            name: 'Room 4',
            self: false,
            resource: true,
            participantStatus: 'accepted',
            participantRole: 'required',
            participantType: 'room',
          },
        ],
      });
      const allDay = occurrence('ext-2', '2026-03-01', {
        allDay: true,
        start: { instant: null, date: '2026-03-01', timeZone: 'America/New_York' },
        end: { instant: null, date: '2026-03-04', timeZone: 'America/New_York' },
        timestamp: allDayKey('2026-03-01'),
      });
      const floating = occurrence('ext-3', '2026-03-01T09:00', {
        floating: true,
        start: { instant: 3000, date: null, timeZone: null },
        end: { instant: 4000, date: null, timeZone: null },
        timestamp: 3000,
      });
      t.send([timed, allDay, floating].map((payload) => ({ type: 'upsert' as const, payload })));

      for (const payload of [timed, allDay, floating]) {
        const record = readSourceRecords(t.db, t.account, [payload.nativeKey]).get(payload.nativeKey)!;
        expect(appleCalendarRepository.readStored(t.db, record)?.payload).toEqual(payload);
      }
      // The ordering key is what a list sorts on, newest first: the all-day
      // occurrence's date key (2026-03-01) is later than the tiny test instants.
      expect(t.db.prepare('SELECT external_id FROM apple_calendar_events ORDER BY timestamp DESC').all()).toEqual([
        { external_id: 'ext-2' },
        { external_id: 'ext-3' },
        { external_id: 'ext-1' },
      ]);
      // Zones and the resource flag survive verbatim.
      expect(
        t.db
          .prepare('SELECT start_time_zone,end_time_zone,floating FROM apple_calendar_events WHERE external_id=?')
          .get('ext-1'),
      ).toEqual({ start_time_zone: 'America/New_York', end_time_zone: 'Europe/London', floating: 0 });
      expect(count(t.db, 'SELECT count(*) AS n FROM apple_calendar_event_participants WHERE is_resource=1')).toBe(1);
    } finally {
      t.db.close();
    }
  });

  it('keeps one record per occurrence of an external id, and one per account', () => {
    const t = setup();
    try {
      t.send([
        { type: 'upsert', payload: occurrence('ext-1', '1000', { timestamp: 1000 }) },
        {
          type: 'upsert',
          payload: occurrence('ext-1', '2000', {
            timestamp: 2000,
            start: { instant: 2000, date: null, timeZone: 'UTC' },
            end: { instant: 2500, date: null, timeZone: 'UTC' },
          }),
        },
      ]);
      expect(count(t.db, 'SELECT count(*) AS n FROM apple_calendar_events WHERE external_id=?', 'ext-1')).toBe(2);

      // Another account's identical occurrence is its own record.
      const other = ensureSourceAccount(t.db, 'apple-calendar', 'calendar-account:EXCHANGE').id;
      setSourceEnabled(t.db, other, true);
      const op = beginSourceOperation(t.db, other, 'apple-calendar-v1');
      const ingest = new SourceIngestion(
        t.db,
        { 'apple-calendar': appleCalendarRepository },
        { limits: { records: 10, bytes: 100_000 } },
      );
      ingest.accept(
        {
          contractVersion: 1,
          source: 'apple-calendar',
          accountId: other,
          streamId: 'apple-calendar-v1',
          ingestionOperationId: op.ingestion_operation_id!,
          generation: op.generation,
          batchId: 'o0',
          sequence: 0,
          checkpoint: 0,
          type: 'batch',
          terminal: false,
          mutations: [
            { type: 'upsert', payload: { ...occurrence('ext-1', '1000'), accountKey: 'calendar-account:EXCHANGE' } },
          ],
        },
        'available',
      );
      expect(count(t.db, 'SELECT count(*) AS n FROM apple_calendar_events WHERE external_id=?', 'ext-1')).toBe(3);
      expect(count(t.db, 'SELECT count(*) AS n FROM apple_calendar_events WHERE account_id=?', other)).toBe(1);
    } finally {
      t.db.close();
    }
  });

  it('stores a series once, keeps the newest rules and collects it with its last occurrence', () => {
    const t = setup();
    try {
      const first = occurrence('ext-1', '1000', { seriesId: 'ext-1', series: weekly(10), timestamp: 1000 });
      const second = occurrence('ext-1', '2000', {
        seriesId: 'ext-1',
        series: weekly(5, 'RRULE:FREQ=DAILY'),
        timestamp: 2000,
        start: { instant: 2000, date: null, timeZone: 'UTC' },
        end: { instant: 2500, date: null, timeZone: 'UTC' },
      });
      t.send([first, second].map((payload) => ({ type: 'upsert' as const, payload })));
      expect(count(t.db, 'SELECT count(*) AS n FROM apple_calendar_series')).toBe(1);
      // The older snapshot does not overwrite the newer rules.
      expect(t.db.prepare('SELECT recurrence_json FROM apple_calendar_series').get()).toEqual({
        recurrence_json: '["RRULE:FREQ=WEEKLY"]',
      });
      // Unavailable never erases fetched rules.
      t.send([{ type: 'upsert', payload: { ...first, series: { state: 'unavailable' } } }]);
      expect(t.db.prepare('SELECT state FROM apple_calendar_series').get()).toEqual({ state: 'fetched' });

      purgeKeys(t.db, t.account, [first.nativeKey]);
      expect(count(t.db, 'SELECT count(*) AS n FROM apple_calendar_series')).toBe(1);
      purgeKeys(t.db, t.account, [second.nativeKey]);
      expect(count(t.db, 'SELECT count(*) AS n FROM apple_calendar_series')).toBe(0);
    } finally {
      t.db.close();
    }
  });

  it('counts an unchanged redelivery as a sighting, without revising the record', () => {
    const t = setup();
    try {
      const payload = occurrence('ext-1', '1000');
      t.send([{ type: 'upsert', payload }]);
      const before = readSourceRecords(t.db, t.account, [payload.nativeKey]).get(payload.nativeKey)!;
      // A later walk finds the occurrence unchanged, and an earlier walk had
      // marked it gone.
      t.db.prepare("INSERT INTO apple_calendar_account_state(account_id,walk_id) VALUES(?,'walk-2')").run(t.account);
      t.db
        .prepare("UPDATE apple_calendar_events SET last_seen_walk='walk-1',removed_at=99 WHERE external_id=?")
        .run('ext-1');

      t.send([{ type: 'upsert', payload }]);
      const after = readSourceRecords(t.db, t.account, [payload.nativeKey]).get(payload.nativeKey)!;
      // Seeing it again is not a change: no revision, no projection churn.
      expect(after.revision).toBe(before.revision);
      // But it IS a sighting: this walk stamped it and the mark is cleared.
      expect(
        t.db.prepare('SELECT last_seen_walk,removed_at FROM apple_calendar_events WHERE external_id=?').get('ext-1'),
      ).toEqual({ last_seen_walk: 'walk-2', removed_at: null });

      // A changed occurrence is stamped by the same walk.
      t.db.prepare('UPDATE apple_calendar_events SET removed_at=99 WHERE external_id=?').run('ext-1');
      t.send([{ type: 'upsert', payload: { ...payload, title: 'Renamed' } }]);
      expect(
        t.db.prepare('SELECT last_seen_walk,removed_at FROM apple_calendar_events WHERE external_id=?').get('ext-1'),
      ).toEqual({ last_seen_walk: 'walk-2', removed_at: null });
    } finally {
      t.db.close();
    }
  });

  it('keeps calendars for coverage, marks the unlisted and the unavailable, and fences a stale generation', () => {
    const t = setup();
    try {
      t.send([{ type: 'upsert', payload: occurrence('ext-1', '1000') }]);
      recordListedAppleCalendars(
        t.db,
        t.account,
        1,
        [
          { calendarId: 'cal-1', title: 'Work', kind: 'caldav', immutable: false, subscribed: false },
          { calendarId: 'cal-2', title: 'Holidays', kind: 'subscription', immutable: true, subscribed: true },
        ],
        1234,
      );
      expect(appleCalendarCalendars(t.db, t.account).map((c) => [c.calendar_id, c.state, c.subscribed])).toEqual([
        ['cal-2', 'listed', 1],
        ['cal-1', 'listed', 0],
      ]);

      recordListedAppleCalendars(
        t.db,
        t.account,
        1,
        [{ calendarId: 'cal-1', title: 'Work', kind: 'caldav', immutable: false, subscribed: false }],
        2345,
      );
      expect(appleCalendarCalendars(t.db, t.account).find((c) => c.calendar_id === 'cal-2')?.state).toBe('unlisted');
      // The occurrence of an unlisted calendar is untouched.
      expect(count(t.db, 'SELECT count(*) AS n FROM apple_calendar_events')).toBe(1);

      markAppleCalendar(t.db, t.account, 1, 'cal-1', 'unavailable', 'read-failed');
      expect(appleCalendarCalendars(t.db, t.account).find((c) => c.calendar_id === 'cal-1')).toMatchObject({
        state: 'unavailable',
        error_code: 'read-failed',
      });

      expect(() => markAppleCalendar(t.db, t.account, 2, 'cal-1', 'listed', null)).toThrow('stale-generation');
      expect(() => recordListedAppleCalendars(t.db, t.account, 2, [], 3456)).toThrow('stale-generation');
    } finally {
      t.db.close();
    }
  });

  it('reads a stored occurrence back by its own identity, and only while live', () => {
    const t = setup();
    try {
      const payload = occurrence('ext-1', '1000');
      t.send([{ type: 'upsert', payload }]);
      expect(storedAppleCalendarOccurrence(t.db, t.account, 'ext-1', '1000')?.title).toBe(payload.title);
      expect(storedAppleCalendarOccurrence(t.db, t.account, 'ext-1', '2000')).toBeUndefined();
      t.send([{ type: 'delete', nativeKey: payload.nativeKey }]);
      expect(storedAppleCalendarOccurrence(t.db, t.account, 'ext-1', '1000')).toBeUndefined();
    } finally {
      t.db.close();
    }
  });

  it('refuses a scope it cannot honour and enumerates only a window of live rows', () => {
    const t = setup();
    try {
      t.send([
        { type: 'upsert', payload: occurrence('ext-1', '1000', { timestamp: 1000 }) },
        {
          type: 'upsert',
          payload: occurrence('ext-2', '5000', {
            timestamp: 5000,
            start: { instant: 5000, date: null, timeZone: 'UTC' },
            end: { instant: 6000, date: null, timeZone: 'UTC' },
          }),
        },
      ]);
      expect(() =>
        appleCalendarRepository.validateScope({ kind: 'time', version: 2, start: 0, end: 1 } as never),
      ).toThrow('unsupported-scope');
      const inWindow = appleCalendarRepository.enumerateScope(
        t.db,
        t.account,
        { kind: 'time', version: 1, start: 0, end: 2000 },
        '',
        10,
      );
      expect(inWindow.map((r) => r.native_key)).toEqual([appleCalendarNativeKey('ext-1', '1000')]);
      expect(appleCalendarRepository.enumerateScope(t.db, t.account, { kind: 'account' }, '', 10)).toHaveLength(2);
    } finally {
      t.db.close();
    }
  });

  it('refuses to write outside a transaction', () => {
    const t = setup();
    try {
      const payload = occurrence('ext-1', '1000');
      t.send([{ type: 'upsert', payload }]);
      const record = readSourceRecords(t.db, t.account, [payload.nativeKey]).get(payload.nativeKey)!;
      const stored = appleCalendarRepository.readStored(t.db, record)!;
      expect(() => appleCalendarRepository.write(t.db, record, stored)).toThrow('apple-calendar-transaction-required');
      expect(() => appleCalendarRepository.remove(t.db, record)).toThrow('apple-calendar-transaction-required');
    } finally {
      t.db.close();
    }
  });
});

/**
 * Local purge (retain-deleted-source-records): a source's deletion now retains its record, so the repository's own
 * removal and collection run only through `remove`.
 */
function purgeKeys(db: Db, account: string, nativeKeys: readonly string[]): void {
  db.transaction(() => {
    for (const key of nativeKeys) appleCalendarRepository.remove(db, readSourceRecords(db, account, [key]).get(key)!);
  })();
}
