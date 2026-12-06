/**
 * Content reads for Apple Calendar: what the list shows, what coverage admits
 * to, and what a detail carries. Nothing here may read as an empty calendar
 * when the truth is "not imported yet", "still walking" or "access refused".
 */
import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { appleCalendarSummaries, inspectAppleCalendar, listAppleCalendarContent } from './appleCalendarInspection';
import { inspectContent, inspectionSummaries, listInspectedContent } from '../source/sourceInspection';
import { activateAppleCalendarAccount, updateAppleCalendarAccountState } from './appleCalendarAccounts';
import { appleCalendarRepository, recordListedAppleCalendars } from './appleCalendar';
import { beginSourceOperation, ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { SourceIngestion } from '../../index/sourceIngestion';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { appleCalendarNativeKey, type SourcePayloads } from '../../source/contract';
import { APPLE_CALENDAR_STREAM } from '../../connectors/apple-calendar/source-connector';

type Payload = SourcePayloads['apple-calendar'];
const ACCOUNT = 'calendar-account:ICLOUD-1';
const T0 = Date.UTC(2026, 5, 1, 12);

function occurrence(externalId: string, over: Partial<Payload> = {}): Payload {
  const p = fixturePayload(externalId, 'apple-calendar') as Payload;
  const key = String(over.timestamp ?? T0);
  return {
    ...p,
    accountKey: ACCOUNT,
    externalId,
    occurrenceKey: key,
    nativeKey: appleCalendarNativeKey(externalId, key),
    // The occurrence's own calendar snapshot is what the calendar row keeps.
    calendarId: 'cal-1',
    calendar: { title: 'Work', kind: 'caldav', immutable: false, subscribed: false },
    timestamp: over.timestamp ?? T0,
    start: { instant: over.timestamp ?? T0, date: null, timeZone: 'America/New_York' },
    end: { instant: (over.timestamp ?? T0) + 3_600_000, date: null, timeZone: 'America/New_York' },
    ...over,
  };
}

function setup(): {
  db: Db;
  account: { id: string; key: string; generation: number };
  send(payloads: Payload[]): void;
} {
  const db = open(':memory:');
  const account = activateAppleCalendarAccount(db, 'ICLOUD-1', 'iCloud');
  const op = beginSourceOperation(db, account.id, APPLE_CALENDAR_STREAM);
  const ingest = new SourceIngestion(
    db,
    { 'apple-calendar': appleCalendarRepository },
    { limits: { records: 100, bytes: 1_000_000 } },
  );
  let sequence = 0;
  return {
    db,
    account,
    send(payloads) {
      ingest.accept(
        {
          contractVersion: 1,
          source: 'apple-calendar',
          accountId: account.id,
          streamId: APPLE_CALENDAR_STREAM,
          ingestionOperationId: op.ingestion_operation_id!,
          generation: op.generation,
          batchId: `b${sequence}`,
          sequence,
          checkpoint: {
            version: 1,
            walkId: 'walk-1',
            lower: T0 - 1000,
            upper: T0 + 1000,
            sliceStart: T0 + 1000,
            slicesDone: 2,
            sawEvents: true,
            firstWalkCompletedAt: T0,
            lastSuccessAt: T0,
          },
          type: 'batch',
          terminal: false,
          mutations: payloads.map((payload) => ({ type: 'upsert' as const, payload })),
        },
        'available',
      );
      sequence++;
    },
  };
}

describe('Apple Calendar inspection', () => {
  it('lists newest first, with the calendar as a label and the location leading the preview', () => {
    const t = setup();
    try {
      recordListedAppleCalendars(
        t.db,
        t.account.id,
        t.account.generation,
        [{ calendarId: 'cal-1', title: 'Work', kind: 'caldav', immutable: false, subscribed: false }],
        T0,
      );
      t.send([
        occurrence('ext-1', { title: 'Standup', location: 'Room 4', timestamp: T0 }),
        occurrence('ext-2', { title: 'Review', timestamp: T0 + 86_400_000 }),
      ]);
      const page = listAppleCalendarContent(t.db, { source: 'apple-calendar', accountId: t.account.id, limit: 10 });
      expect(page.rows.map((r) => r.title)).toEqual(['Review', 'Standup']);
      expect(page.rows[1]).toMatchObject({ label: 'Work', cancelled: false, removed: false });
      expect(page.rows[1]!.preview).toContain('Room 4');
      expect(page.rows[0]!.when).toMatchObject({ allDay: false, startZone: 'America/New_York' });
      expect(page.nextCursor).toBeNull();
    } finally {
      t.db.close();
    }
  });

  it('paginates stably by the cursor, without repeating or skipping a row', () => {
    const t = setup();
    try {
      t.send([0, 1, 2, 3].map((n) => occurrence(`ext-${n}`, { timestamp: T0 + n * 86_400_000 })));
      const first = listAppleCalendarContent(t.db, { source: 'apple-calendar', accountId: t.account.id, limit: 2 });
      expect(first.rows).toHaveLength(2);
      expect(first.nextCursor).not.toBeNull();
      const second = listAppleCalendarContent(t.db, {
        source: 'apple-calendar',
        accountId: t.account.id,
        limit: 2,
        cursor: first.nextCursor!,
      });
      const ids = [...first.rows, ...second.rows].map((r) => r.id);
      expect(new Set(ids).size).toBe(4);
      expect(second.nextCursor).toBeNull();
    } finally {
      t.db.close();
    }
  });

  it('marks cancelled and no-longer-present rows in the list and counts them in coverage', () => {
    const t = setup();
    try {
      t.send([occurrence('ext-1'), occurrence('ext-2', { timestamp: T0 + 1000, status: 'canceled', cancelledAt: T0 })]);
      t.db.prepare("UPDATE apple_calendar_events SET removed_at=? WHERE external_id='ext-1'").run(T0);
      const page = listAppleCalendarContent(t.db, { source: 'apple-calendar', accountId: t.account.id, limit: 10 });
      expect(page.rows.map((r) => [r.cancelled, r.removed])).toEqual([
        [true, false],
        [false, true],
      ]);
      const [summary] = appleCalendarSummaries(t.db);
      expect(summary).toMatchObject({ count: 2, cancelledCount: 1, removedCount: 1, enabled: true });
    } finally {
      t.db.close();
    }
  });

  it('tells "not imported", "still walking" and "complete" apart', () => {
    const t = setup();
    try {
      // Nothing imported: no checkpoint at all.
      expect(appleCalendarSummaries(t.db)[0]).toMatchObject({ phase: 'not-imported', count: 0, upperBound: null });

      t.send([occurrence('ext-1')]);
      // A walk has committed slices but has not finished its window.
      t.db
        .prepare(
          `UPDATE source_checkpoints SET checkpoint_json=json_set(checkpoint_json,'$.sliceStart',json_extract(checkpoint_json,'$.lower'))`,
        )
        .run();
      expect(appleCalendarSummaries(t.db)[0]).toMatchObject({ phase: 'importing', upperBound: null, count: 1 });

      t.db
        .prepare(
          `UPDATE source_checkpoints SET checkpoint_json=json_set(checkpoint_json,'$.sliceStart',json_extract(checkpoint_json,'$.upper'))`,
        )
        .run();
      updateAppleCalendarAccountState(t.db, t.account.id, t.account.generation, { first_walk_complete: 1 });
      const summary = appleCalendarSummaries(t.db)[0]!;
      expect(summary).toMatchObject({
        phase: 'complete',
        lowerBound: T0 - 1000,
        upperBound: T0 + 1000,
        lastSuccess: T0,
      });
    } finally {
      t.db.close();
    }
  });

  it('hides an account whose deletion is pending, and reports it as such', () => {
    const t = setup();
    try {
      t.send([occurrence('ext-1')]);
      setSourceEnabled(t.db, t.account.id, false);
      t.db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(t.account.id);
      expect(appleCalendarSummaries(t.db)[0]).toMatchObject({ phase: 'cleanup-pending', count: 0 });
      expect(
        listAppleCalendarContent(t.db, { source: 'apple-calendar', accountId: t.account.id, limit: 10 }).rows,
      ).toEqual([]);
      const id = (t.db.prepare('SELECT record_id FROM apple_calendar_events').get() as { record_id: string }).record_id;
      expect(inspectAppleCalendar(t.db, id)).toBeNull();
    } finally {
      t.db.close();
    }
  });

  it('returns a detail with the zone, the series, the parties and the import fields', () => {
    const t = setup();
    try {
      recordListedAppleCalendars(
        t.db,
        t.account.id,
        t.account.generation,
        [{ calendarId: 'cal-1', title: 'Work', kind: 'caldav', immutable: false, subscribed: false }],
        T0,
      );
      t.send([
        occurrence('ext-1', {
          title: 'Weekly review',
          seriesId: 'ext-1',
          detached: true,
          originalStart: String(T0 - 604_800_000),
          series: { state: 'fetched', recurrence: ['RRULE:FREQ=WEEKLY'], updatedAt: T0 },
          location: 'Room 4',
          structuredLocation: 'HQ',
          deepLink: 'https://zoom.example.test/j/123',
          participants: [
            {
              role: 'organizer',
              address: 'mailto:anna@example.com',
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
        }),
      ]);
      const id = (t.db.prepare('SELECT record_id FROM apple_calendar_events').get() as { record_id: string }).record_id;
      const detail = inspectAppleCalendar(t.db, id)!;
      expect(detail).toMatchObject({
        source: 'apple-calendar',
        accountLabel: 'iCloud',
        title: 'Weekly review',
        bodyFormat: 'text',
        status: 'confirmed',
        calendar: { id: 'cal-1', name: 'Work', kind: 'caldav', subscribed: false },
        floating: false,
        removedAt: null,
      });
      expect(detail.recurrence).toMatchObject({ seriesId: 'ext-1', detached: true, rules: ['RRULE:FREQ=WEEKLY'] });
      // The room keeps its own identity and is marked a resource; the mailto: prefix is dropped for reading.
      expect(detail.participants.map((p) => [p.role, p.address, p.resource])).toEqual([
        ['organizer', 'anna@example.com', false],
        ['attendee', 'urn:apple:resource:room-4', true],
      ]);
      const labels = detail.fields.map((f) => f.label);
      for (const label of [
        'Stored ID',
        'Calendar account',
        'Calendar item ID',
        'Occurrence',
        'Series ID',
        'Source revision',
      ])
        expect(labels).toContain(label);
      // The event's URL field is shown as stored text, never offered as a link to the event.
      expect(detail.fields).toContainEqual({ label: 'Event URL', value: 'https://zoom.example.test/j/123' });
      // Apple Calendar stores no files, so a detail offers no attachments at all.
      expect('attachments' in detail).toBe(false);
    } finally {
      t.db.close();
    }
  });

  it('reports unavailable series rules instead of inventing them', () => {
    const t = setup();
    try {
      t.send([occurrence('ext-1', { seriesId: 'ext-1', series: { state: 'unavailable' } })]);
      const id = (t.db.prepare('SELECT record_id FROM apple_calendar_events').get() as { record_id: string }).record_id;
      const detail = inspectAppleCalendar(t.db, id)!;
      expect(detail.recurrence).toMatchObject({ seriesId: 'ext-1', rules: null });
      expect(detail.fields.map((f) => f.label)).not.toContain('Event URL');
    } finally {
      t.db.close();
    }
  });

  it('routes Content through the source tables once an account exists', () => {
    const t = setup();
    try {
      t.send([occurrence('ext-1', { title: 'New meeting' })]);
      const summary = inspectionSummaries(t.db).find((s) => s.source === 'apple-calendar')!;
      expect(summary).toMatchObject({ count: 1, accountId: t.account.id });
      const page = listInspectedContent(t.db, { source: 'apple-calendar', accountId: t.account.id, limit: 10 });
      expect(page.rows.map((r) => r.title)).toEqual(['New meeting']);
      const id = (t.db.prepare('SELECT record_id FROM apple_calendar_events').get() as { record_id: string }).record_id;
      expect(inspectContent(t.db, id)).toMatchObject({
        source: 'apple-calendar',
        title: 'New meeting',
        calendar: expect.anything(),
      });
    } finally {
      t.db.close();
    }
  });

  it("lists an account until its deletion is pending, and refuses another source's account", () => {
    const t = setup();
    try {
      t.send([occurrence('ext-1')]);
      const request = { source: 'apple-calendar' as const, accountId: t.account.id, limit: 10 };
      expect(listInspectedContent(t.db, request).rows).toHaveLength(1);
      t.db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(t.account.id);
      expect(listInspectedContent(t.db, request)).toEqual({ rows: [], nextCursor: null });
      const other = ensureSourceAccount(t.db, 'google-calendar', 'other@example.com');
      expect(() => listInspectedContent(t.db, { source: 'apple-calendar', accountId: other.id, limit: 10 })).toThrow(
        'account-mismatch',
      );
    } finally {
      t.db.close();
    }
  });
});
