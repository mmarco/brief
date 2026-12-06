import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { activateGoogleCalendar } from './googleCalendarAccounts';
import { googleCalendarRepository, recordListedCalendars } from './googleCalendar';
import { beginSourceOperation, ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { readSourceRecords } from '../source/sourceRecords';
import { beginSourceDisconnect } from '../source/sourceRetention';
import { inspectContent, inspectionSummaries, listInspectedContent } from '../source/sourceInspection';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { googleCalendarNativeKey, type JsonValue, type SourcePayloads } from '../../source/contract';

type Payload = SourcePayloads['google-calendar'];
const ME = 'me@example.com';
function occurrence(id: string, over: Partial<Payload> = {}): Payload {
  return {
    ...(fixturePayload(id, 'google-calendar') as Payload),
    nativeKey: googleCalendarNativeKey('primary', id),
    ...over,
  };
}
function setup(payloads: Payload[], checkpoint: JsonValue = null): { db: Db; account: string } {
  const db = open(':memory:');
  const account = activateGoogleCalendar(db, ME);
  const op = beginSourceOperation(db, account.id, 'google-calendar-v1');
  const ingest = new SourceIngestion(
    db,
    { 'google-calendar': googleCalendarRepository },
    { limits: { records: 1000, bytes: 50_000_000 } },
  );
  ingest.accept(
    {
      contractVersion: 1,
      source: 'google-calendar',
      accountId: account.id,
      streamId: 'google-calendar-v1',
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: 'b',
      sequence: 0,
      checkpoint,
      type: 'batch',
      terminal: false,
      mutations: payloads.map((payload) => ({ type: 'upsert' as const, payload })),
    },
    'available',
  );
  return { db, account: account.id };
}
const summary = (db: Db) => inspectionSummaries(db).find((s) => s.source === 'google-calendar')!;

describe('Google Calendar inspection', () => {
  it('summarizes a profile with no Google Calendar account as not imported', () => {
    const db = open(':memory:');
    try {
      expect(summary(db)).toMatchObject({ accountId: null, count: 0, phase: 'not-imported', calendars: [] });
    } finally {
      db.close();
    }
  });

  it('counts stored and cancelled occurrences and reports coverage from the committed checkpoint and calendar list', () => {
    const cp = {
      version: 1,
      lower: 1000,
      walkCompletedAt: 5,
      lastSuccessAt: 9,
      calendars: [
        {
          id: 'primary',
          listing: 'listed',
          phase: 'synced',
          page: null,
          walkUpper: 7000,
          coveredUpper: 9000,
          syncPoint: 5,
          runUpper: null,
          runStart: null,
        },
        {
          id: 'team',
          listing: 'listed',
          phase: 'synced',
          page: null,
          walkUpper: 7000,
          coveredUpper: 8000,
          syncPoint: 5,
          runUpper: null,
          runStart: null,
        },
        {
          id: 'old',
          listing: 'unlisted',
          phase: 'synced',
          page: null,
          walkUpper: 7000,
          coveredUpper: 100,
          syncPoint: 5,
          runUpper: null,
          runStart: null,
        },
      ],
    };
    const { db, account } = setup(
      [occurrence('a'), occurrence('b', { status: 'cancelled', cancelledAt: 4 }), occurrence('c')],
      cp,
    );
    try {
      const gen = (
        db.prepare('SELECT generation g FROM source_connections WHERE account_id=?').get(account) as { g: number }
      ).g;
      recordListedCalendars(
        db,
        account,
        gen,
        [
          { calendarId: 'primary', summary: 'Me', timeZone: 'UTC', accessRole: 'owner', primary: true },
          { calendarId: 'team', summary: 'Team <b>x</b>', timeZone: 'UTC', accessRole: 'reader', primary: false },
        ],
        1,
      );
      expect(summary(db)).toMatchObject({
        accountId: account,
        count: 3,
        cancelledCount: 1,
        phase: 'complete',
        lastSuccess: 9,
        lowerBound: 1000,
        upperBound: 8000,
        enabled: true,
      });
      expect(summary(db).calendars!.map((c) => [c.id, c.state])).toEqual([
        ['primary', 'listed'],
        ['team', 'listed'],
      ]);
    } finally {
      db.close();
    }
  });

  it('pages newest first over more than 100 occurrences sharing one start, with summary columns only', () => {
    const long = 'Agenda line. '.repeat(400) + 'TAIL-MARKER';
    const many = Array.from({ length: 130 }, (_, i) =>
      occurrence(`e${String(i).padStart(3, '0')}`, { body: long, location: 'Room 4' }),
    );
    const { db, account } = setup(many);
    try {
      const seen = new Set<string>();
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = listInspectedContent(db, {
          source: 'google-calendar',
          accountId: account,
          limit: 50,
          ...(cursor ? { cursor } : {}),
        });
        for (const row of page.rows) {
          expect(seen.has(row.id)).toBe(false);
          seen.add(row.id);
          expect(row).toMatchObject({
            label: 'Calendar',
            cancelled: false,
            when: { allDay: false, start: 100, end: 200 },
          });
          expect(row.preview).toContain('Room 4');
          expect(row).not.toHaveProperty('bodyMd');
          expect(JSON.stringify(row)).not.toContain('TAIL-MARKER');
        }
        cursor = page.nextCursor ?? undefined;
        pages++;
      } while (cursor);
      expect(seen.size).toBe(130);
      expect(pages).toBe(3);
    } finally {
      db.close();
    }
  });

  it('shows a detail with its calendar, time, recurrence, roles and links, sanitized and without Contacts', () => {
    const { db, account } = setup([
      occurrence('a', {
        title: '<script>x</script>Plan',
        body: '<p>Agenda</p><img src="https://t.test/p.gif">',
        bodyFormat: 'html',
        context: 'personal',
        seriesId: 's',
        originalStart: '2026-09-25T09:00:00Z',
        series: { state: 'fetched', recurrence: ['RRULE:FREQ=WEEKLY'], updatedAt: 1 },
        status: 'cancelled',
        cancelledAt: 77,
        attendeesOmitted: true,
        location: 'Room',
        conference: { name: 'Meet', uri: 'https://meet.google.com/x' },
        participants: [
          {
            role: 'organizer',
            email: 'Boss@Acme.test',
            value: 'boss@acme.test',
            name: 'Boss',
            self: false,
            resource: false,
            optional: false,
            responseStatus: null,
            comment: null,
            additionalGuests: null,
          },
          {
            role: 'attendee',
            email: ME,
            value: ME,
            name: null,
            self: true,
            resource: false,
            optional: true,
            responseStatus: 'declined',
            comment: 'Away',
            additionalGuests: 1,
          },
        ],
        attachments: [{ title: 'Doc', url: 'https://drive.google.com/1', mimeType: 'application/pdf', fileId: '1' }],
      }),
    ]);
    try {
      const id = readSourceRecords(db, account, [googleCalendarNativeKey('primary', 'a')]).get(
        googleCalendarNativeKey('primary', 'a'),
      )!.id;
      const d = inspectContent(db, id);
      expect(d?.source).toBe('google-calendar');
      if (d?.source !== 'google-calendar') return;
      expect(d).toMatchObject({
        status: 'cancelled',
        cancelledAt: 77,
        attendeesOmitted: true,
        context: 'personal',
        bodyFormat: 'html',
        calendar: { id: 'primary', name: 'Calendar' },
        recurrence: { seriesId: 's', originalStart: '2026-09-25T09:00:00Z', rules: ['RRULE:FREQ=WEEKLY'] },
        conference: { name: 'Meet', uri: 'https://meet.google.com/x' },
      });
      expect(d.participants).toMatchObject([
        { role: 'organizer', address: 'Boss@Acme.test' },
        { role: 'attendee', self: true, optional: true, response: 'declined', comment: 'Away', additionalGuests: 1 },
      ]);
      expect(d.bodyMd).not.toContain('<img');
      expect(d.title).not.toContain('<script>');
      expect(d.fields.map((f) => f.label)).toEqual(
        expect.arrayContaining([
          'Calendar ID',
          'Event ID',
          'iCalendar UID',
          'Series ID',
          'Provider revision',
          'Source revision',
          'Cancellation learned',
        ]),
      );
      for (const t of ['contacts']) expect(db.prepare(`SELECT count(*) n FROM ${t}`).get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  it('keeps a disabled account readable and hides an account whose deletion is pending', () => {
    const { db, account } = setup([occurrence('a')]);
    try {
      setSourceEnabled(db, account, false);
      expect(listInspectedContent(db, { source: 'google-calendar', accountId: account, limit: 10 }).rows).toHaveLength(
        1,
      );
      expect(summary(db)).toMatchObject({ enabled: false, count: 1 });
      const id = listInspectedContent(db, { source: 'google-calendar', accountId: account, limit: 10 }).rows[0]!.id;
      beginSourceDisconnect(db, 'google-calendar', 'delete');
      expect(listInspectedContent(db, { source: 'google-calendar', accountId: account, limit: 10 }).rows).toEqual([]);
      expect(inspectContent(db, id)).toBeNull();
      expect(summary(db)).toMatchObject({ phase: 'cleanup-pending', count: 0 });
    } finally {
      db.close();
    }
  });

  it("refuses another source's account and a forged cursor", () => {
    const { db, account } = setup([occurrence('a')]);
    try {
      expect(() => listInspectedContent(db, { source: 'gmail', accountId: account, limit: 10 })).toThrow();
      expect(() =>
        listInspectedContent(db, { source: 'google-calendar', accountId: account, limit: 10, cursor: 'forged' }),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it("lists an account until its deletion is pending, and refuses another source's account", () => {
    const { db, account } = setup([occurrence('a')]);
    try {
      const request = { source: 'google-calendar' as const, accountId: account, limit: 10 };
      expect(listInspectedContent(db, request).rows).toHaveLength(1);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account);
      expect(listInspectedContent(db, request)).toEqual({ rows: [], nextCursor: null });
      const other = ensureSourceAccount(db, 'gmail', ME);
      expect(() => listInspectedContent(db, { source: 'google-calendar', accountId: other.id, limit: 10 })).toThrow(
        'account-mismatch',
      );
    } finally {
      db.close();
    }
  });
});
