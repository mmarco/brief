import { describe, expect, it } from 'vitest';
import { allDayKey } from '../../shared/web/allDayDate';
import { sourceAcceptanceSuite } from '../../index/testing/sourceAcceptance';
import { fixturePayload } from '../../index/testing/sourceFixture';
import {
  googleCalendarCalendars,
  googleCalendarRepository,
  markGoogleCalendar,
  recordListedCalendars,
  storedGoogleCalendarOccurrence,
} from './googleCalendar';
import { open, type Db } from '../index';
import { beginSourceOperation, ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { readSourceRecords } from '../source/sourceRecords';
import { SourceIngestion } from '../../index/sourceIngestion';
import { googleCalendarNativeKey, type SourceEnvelope, type SourcePayloads } from '../../source/contract';

sourceAcceptanceSuite({
  source: 'google-calendar',
  repository: () => googleCalendarRepository,
  payload: (key) => fixturePayload(key, 'google-calendar'),
});

type Payload = SourcePayloads['google-calendar'];
function occurrence(eventId: string, over: Partial<Payload> = {}): Payload {
  const p = fixturePayload(eventId, 'google-calendar') as Payload;
  return { ...p, nativeKey: googleCalendarNativeKey(p.calendarId, eventId), ...over };
}
const weekly = (updatedAt: number, rule = 'RRULE:FREQ=WEEKLY') => ({
  state: 'fetched' as const,
  recurrence: [rule],
  updatedAt,
});
function setup(): {
  db: Db;
  account: string;
  op: { id: string; generation: number };
  send(mutations: Extract<SourceEnvelope, { type: 'batch' }>['mutations']): void;
} {
  const db = open(':memory:');
  const account = ensureSourceAccount(db, 'google-calendar', 'me@example.com').id;
  setSourceEnabled(db, account, true);
  const op = beginSourceOperation(db, account, 'google-calendar-v1');
  const ingest = new SourceIngestion(
    db,
    { 'google-calendar': googleCalendarRepository },
    { limits: { records: 100, bytes: 1_000_000 } },
  );
  let sequence = 0;
  return {
    db,
    account,
    op: { id: op.ingestion_operation_id!, generation: op.generation },
    send(mutations) {
      ingest.accept(
        {
          contractVersion: 1,
          source: 'google-calendar',
          accountId: account,
          streamId: 'google-calendar-v1',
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

describe('Google Calendar repository', () => {
  it('round-trips a full occurrence, including an all-day series occurrence', () => {
    const t = setup();
    try {
      const timed = occurrence('e1', {
        participants: [
          {
            role: 'organizer',
            email: 'Team@group.calendar.google.com',
            value: 'team@group.calendar.google.com',
            name: 'Team',
            self: false,
            resource: false,
            optional: false,
            responseStatus: null,
            comment: null,
            additionalGuests: null,
          },
          {
            role: 'attendee',
            email: 'ana@gmail.com',
            value: 'ana@gmail.com',
            name: null,
            self: false,
            resource: false,
            optional: true,
            responseStatus: 'declined',
            comment: 'Away',
            additionalGuests: 2,
          },
        ],
        attachments: [
          { title: 'Doc', url: 'https://drive.google.com/file/d/1', mimeType: 'application/pdf', fileId: '1' },
        ],
        conference: { name: 'Google Meet', uri: 'https://meet.google.com/x' },
        deepLink: 'https://www.google.com/calendar/event?eid=1',
        providerRevision: '"3"',
        location: 'Room',
        transparency: 'opaque',
        visibility: 'private',
        attendeesOmitted: true,
        icalUid: 'uid@google.com',
      });
      const allDay = occurrence('s_20260919', {
        seriesId: 's',
        originalStart: '2026-09-19',
        series: weekly(10),
        allDay: true,
        start: { instant: null, date: '2026-09-19', timeZone: null },
        end: { instant: null, date: '2026-09-20', timeZone: null },
        timestamp: allDayKey('2026-09-19'),
      });
      t.send([
        { type: 'upsert', payload: timed },
        { type: 'upsert', payload: allDay },
      ]);
      for (const p of [timed, allDay]) {
        const record = readSourceRecords(t.db, t.account, [p.nativeKey]).get(p.nativeKey)!;
        expect(googleCalendarRepository.readStored(t.db, record)?.payload).toEqual(p);
      }
      expect(storedGoogleCalendarOccurrence(t.db, t.account, 'primary', 'e1')).toEqual(timed);
      expect(storedGoogleCalendarOccurrence(t.db, t.account, 'primary', 'missing')).toBeUndefined();
    } finally {
      t.db.close();
    }
  });

  it('keeps one series row with the newest rules and removes it with the last live occurrence', () => {
    const t = setup();
    try {
      const a = occurrence('s_1', { seriesId: 's', series: weekly(10) });
      const b = occurrence('s_2', { seriesId: 's', series: weekly(20, 'RRULE:FREQ=DAILY') });
      t.send([
        { type: 'upsert', payload: a },
        { type: 'upsert', payload: b },
      ]);
      expect(t.db.prepare('SELECT recurrence_json,series_updated_at FROM google_calendar_series').all()).toEqual([
        { recurrence_json: '["RRULE:FREQ=DAILY"]', series_updated_at: 20 },
      ]);
      // An older snapshot and an unavailable one never replace newer rules.
      t.send([{ type: 'upsert', payload: { ...a, title: 'changed', series: weekly(5, 'RRULE:FREQ=YEARLY') } }]);
      t.send([{ type: 'upsert', payload: { ...b, title: 'changed', series: { state: 'unavailable' } } }]);
      expect(t.db.prepare('SELECT state,recurrence_json FROM google_calendar_series').all()).toEqual([
        { state: 'fetched', recurrence_json: '["RRULE:FREQ=DAILY"]' },
      ]);
      purgeKeys(t.db, t.account, [a.nativeKey]);
      expect(count(t.db, 'SELECT count(*) n FROM google_calendar_series')).toBe(1);
      purgeKeys(t.db, t.account, [b.nativeKey]);
      expect(count(t.db, 'SELECT count(*) n FROM google_calendar_series')).toBe(0);
      // Calendars stay for coverage until the account's data is deleted.
      expect(count(t.db, 'SELECT count(*) n FROM google_calendar_calendars')).toBe(1);
    } finally {
      t.db.close();
    }
  });

  it('revises on a change, not on an identical replay, and never duplicates participants or links', () => {
    const t = setup();
    try {
      const p = occurrence('e1', {
        attachments: [{ title: 'Doc', url: 'https://drive.google.com/1', mimeType: null, fileId: null }],
      });
      t.send([{ type: 'upsert', payload: p }]);
      t.send([{ type: 'upsert', payload: p }]);
      expect(readSourceRecords(t.db, t.account, [p.nativeKey]).get(p.nativeKey)!.revision).toBe(1);
      expect(count(t.db, 'SELECT count(*) n FROM google_calendar_event_participants')).toBe(1);
      expect(count(t.db, 'SELECT count(*) n FROM google_calendar_attachments')).toBe(1);
      t.send([{ type: 'upsert', payload: { ...p, status: 'cancelled', cancelledAt: 500 } }]);
      expect(readSourceRecords(t.db, t.account, [p.nativeKey]).get(p.nativeKey)!.revision).toBe(2);
      expect(t.db.prepare('SELECT status,cancelled_at FROM google_calendar_events').get()).toEqual({
        status: 'cancelled',
        cancelled_at: 500,
      });
    } finally {
      t.db.close();
    }
  });

  for (const table of [
    'google_calendar_event_participants',
    'google_calendar_attachments',
    'google_calendar_series',
    'google_calendar_calendars',
  ]) {
    it(`rolls back the whole update when a ${table} write fails`, () => {
      const t = setup();
      try {
        const p = occurrence('e1', {
          seriesId: 's',
          series: weekly(1),
          attachments: [{ title: 'x', url: 'https://d/1', mimeType: null, fileId: null }],
        });
        t.send([{ type: 'upsert', payload: p }]);
        const before = t.db.prepare('SELECT * FROM google_calendar_events').all();
        t.db.exec(`CREATE TRIGGER fail_${table} BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'injected'); END;
          CREATE TRIGGER fail_up_${table} BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, 'injected'); END;`);
        expect(() =>
          t.send([
            {
              type: 'upsert',
              payload: {
                ...p,
                title: 'new',
                series: weekly(2, 'RRULE:FREQ=DAILY'),
                calendar: { ...p.calendar, summary: 'Renamed' },
              },
            },
          ]),
        ).toThrow('injected');
        expect(t.db.prepare('SELECT * FROM google_calendar_events').all()).toEqual(before);
        expect(readSourceRecords(t.db, t.account, [p.nativeKey]).get(p.nativeKey)!.revision).toBe(1);
        expect(t.db.prepare('SELECT count(*) n FROM source_batch_receipts').get()).toEqual({ n: 1 });
      } finally {
        t.db.close();
      }
    });
  }

  it('keeps the same event on two calendars as two records that change independently', () => {
    const t = setup();
    try {
      const onPrimary = occurrence('shared');
      const onTeam = {
        ...occurrence('shared'),
        calendarId: 'team@group.calendar.google.com',
        nativeKey: googleCalendarNativeKey('team@group.calendar.google.com', 'shared'),
        calendar: { summary: 'Team', timeZone: 'UTC', accessRole: 'reader', primary: false },
      };
      t.send([
        { type: 'upsert', payload: onPrimary },
        { type: 'upsert', payload: onTeam },
      ]);
      const a = readSourceRecords(t.db, t.account, [onPrimary.nativeKey]).get(onPrimary.nativeKey)!;
      const b = readSourceRecords(t.db, t.account, [onTeam.nativeKey]).get(onTeam.nativeKey)!;
      expect(a.id).not.toBe(b.id);
      t.send([{ type: 'upsert', payload: { ...onTeam, status: 'cancelled', cancelledAt: 9 } }]);
      expect(readSourceRecords(t.db, t.account, [onPrimary.nativeKey]).get(onPrimary.nativeKey)!.revision).toBe(1);
      expect(storedGoogleCalendarOccurrence(t.db, t.account, 'primary', 'shared')!.status).toBe('confirmed');
    } finally {
      t.db.close();
    }
  });

  it('refuses a second native key for the same calendar and event', () => {
    const t = setup();
    try {
      t.send([{ type: 'upsert', payload: occurrence('e1') }]);
      expect(() => t.send([{ type: 'upsert', payload: { ...occurrence('e1'), nativeKey: 'other' } }])).toThrow(
        /UNIQUE/,
      );
    } finally {
      t.db.close();
    }
  });

  it('never writes Contacts', () => {
    const t = setup();
    try {
      t.send([{ type: 'upsert', payload: occurrence('e1') }]);
      for (const table of ['contacts']) expect(count(t.db, `SELECT count(*) n FROM ${table}`)).toBe(0);
    } finally {
      t.db.close();
    }
  });
});

describe('calendar list coverage', () => {
  it('marks listed and unlisted calendars, keeps unavailable ones, and is fenced by generation', () => {
    const t = setup();
    try {
      const cal = (calendarId: string) => ({
        calendarId,
        summary: calendarId,
        timeZone: 'UTC',
        accessRole: 'reader',
        primary: false,
      });
      recordListedCalendars(t.db, t.account, t.op.generation, [cal('a'), cal('b')], 1);
      markGoogleCalendar(t.db, t.account, t.op.generation, 'b', 'unavailable', 'google-calendar-calendar-unavailable');
      recordListedCalendars(t.db, t.account, t.op.generation, [cal('b')], 2);
      expect(googleCalendarCalendars(t.db, t.account).map((c) => [c.calendar_id, c.state, c.error_code])).toEqual([
        ['a', 'unlisted', null],
        ['b', 'unavailable', 'google-calendar-calendar-unavailable'],
      ]);
      setSourceEnabled(t.db, t.account, false);
      expect(() => recordListedCalendars(t.db, t.account, t.op.generation, [cal('c')], 3)).toThrow('stale-generation');
      expect(() => markGoogleCalendar(t.db, t.account, t.op.generation, 'a', 'listed', null)).toThrow(
        'stale-generation',
      );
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
    for (const key of nativeKeys) googleCalendarRepository.remove(db, readSourceRecords(db, account, [key]).get(key)!);
  })();
}
