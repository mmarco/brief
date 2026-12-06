import { expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount, setSourceEnabled } from './sourceAccounts';
import { putSourceRecord, type SourceRecord } from './sourceRecords';
import { RETRIEVAL_REPOSITORIES } from './sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { listSourceEventsInRange } from './sourceCalendar';
import { startOfTodayLocal, localMidnightMs } from '../../shared/node/time';
import type { SourcePayload } from '../../source/contract';
import { seedRecord } from '../rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../contacts/contactProjection';
import { projectionStatus } from './sourceProjection';
import { mergeContacts, splitContactIdentity } from '../contacts/contactDecisions';
import { createRetentionFixture } from '../../index/testing/retainedSourceFixture';
import { listInspectedContent } from './sourceInspection';
import { allDayKey } from '../../shared/web/allDayDate';
import {
  appleCalendarAccountState,
  disableAppleCalendarAccount,
  updateAppleCalendarAccountState,
} from '../apple/appleCalendarAccounts';

function insert(db: Db, payload: SourcePayload, accountKey: string = payload.source): SourceRecord {
  const account = ensureSourceAccount(db, payload.source, accountKey);
  const record: SourceRecord = {
    id: `${payload.source}:${payload.nativeKey}`,
    account_id: account.id,
    native_key: payload.nativeKey,
    kind: payload.source,
    revision: 1,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live',
  };
  db.transaction(() => {
    putSourceRecord(db, record);
    RETRIEVAL_REPOSITORIES[payload.source].write(db, record, { payload, normalized: normalizeContent(payload) });
  })();
  return record;
}

it('lists a multi-day range in start order, spanning all-day and timed occurrences, with cancelled and removed marks on request', () => {
  const db = open(':memory:');
  try {
    const zone = 'America/New_York';
    const from = Date.parse('2026-03-02T05:00:00Z'),
      to = Date.parse('2026-03-05T05:00:00Z'); // Mon 00:00 – Thu 00:00 local
    const timed = fixturePayload('tue', 'google-calendar');
    if (timed.source !== 'google-calendar') throw Error('fixture');
    timed.start = { instant: Date.parse('2026-03-03T15:00:00Z'), date: null, timeZone: zone };
    timed.end = { instant: Date.parse('2026-03-03T16:00:00Z'), date: null, timeZone: zone };
    timed.timestamp = timed.start.instant!;
    insert(db, timed);
    const cancelled = {
      ...timed,
      nativeKey: 'wed',
      eventId: 'wed',
      status: 'cancelled' as const,
      start: { instant: Date.parse('2026-03-04T15:00:00Z'), date: null, timeZone: zone },
      end: { instant: Date.parse('2026-03-04T16:00:00Z'), date: null, timeZone: zone },
    };
    insert(db, cancelled);
    const allDay = fixturePayload('trip', 'apple-calendar');
    if (allDay.source !== 'apple-calendar') throw Error('fixture');
    allDay.allDay = true;
    allDay.start = { instant: null, date: '2026-03-01', timeZone: zone };
    allDay.end = { instant: null, date: '2026-03-03', timeZone: zone };
    allDay.timestamp = Date.parse('2026-03-01T05:00:00Z');
    const trip = insert(db, allDay);
    const removed = {
      ...allDay,
      nativeKey: 'gone',
      externalId: 'gone',
      start: { instant: null, date: '2026-03-04', timeZone: zone },
      end: { instant: null, date: '2026-03-05', timeZone: zone },
    };
    const gone = insert(db, removed);
    db.prepare('UPDATE apple_calendar_events SET removed_at=1 WHERE record_id=?').run(gone.id);
    const after = {
      ...timed,
      nativeKey: 'thu',
      eventId: 'thu',
      start: { instant: to, date: null, timeZone: zone },
      end: { instant: to + 3_600_000, date: null, timeZone: zone },
    };
    insert(db, after);

    expect(listSourceEventsInRange(db, from, to, zone).map((e) => e.id)).toEqual([trip.id, 'google-calendar:tue']);
    const all = listSourceEventsInRange(db, from, to, zone, { includeCancelled: true });
    expect(all.map((e) => [e.id, e.cancelled, e.removed])).toEqual([
      [trip.id, false, false],
      ['google-calendar:tue', false, false],
      [gone.id, false, true],
      ['google-calendar:wed', true, false],
    ]);
    // The trip began before the range: clamped to it, dates kept.
    expect(all[0]).toMatchObject({
      allDay: true,
      start: from,
      end: Date.parse('2026-03-03T05:00:00Z'),
      startDate: '2026-03-01',
      endDate: '2026-03-03',
    });
    expect(listSourceEventsInRange(db, to, from, zone)).toEqual([]);
  } finally {
    db.close();
  }
});

it('leaves an event retained Deleted at source out of every range, cancelled marks included, while Content keeps it', () => {
  const h = createRetentionFixture('google-calendar');
  try {
    const { recordId } = h.deliver('gone', 'Retained planning');
    const payload = h.payload('gone');
    if (payload.source !== 'google-calendar' || payload.start.instant === null) throw Error('fixture');
    const at = payload.start.instant;
    const range = (includeCancelled: boolean) =>
      listSourceEventsInRange(h.db, at - 3_600_000, at + 3_600_000, 'UTC', { includeCancelled }).map((e) => e.id);
    expect(range(false)).toEqual([recordId]);
    h.proveDeletion('gone');
    expect(h.status(recordId)?.state).toBe('deleted-at-source');
    expect(range(false)).toEqual([]);
    expect(range(true)).toEqual([]);
    // Content browsing still lists the retained event as history.
    expect(
      listInspectedContent(h.db, { source: 'google-calendar', accountId: h.accountId, limit: 50 }).rows.map(
        (r) => r.id,
      ),
    ).toContain(recordId);
  } finally {
    h.close();
  }
});

// The calendar rules of source-today, proven on the read that stays (add-inbox-priorities D12): Ask's calendar range,
// read over one civil day of `zone` as the half-open interval [local midnight, next local midnight).
const dayRange = (db: Db, nowMs: number, zone: string, options: { includeCancelled?: boolean } = {}) =>
  listSourceEventsInRange(db, startOfTodayLocal(nowMs, zone), localMidnightMs(nowMs, zone), zone, options);

const timedPayload = (
  key: string,
  source: 'apple-calendar' | 'google-calendar',
  start: number,
  end: number | null,
  timeZone: string | null = 'America/New_York',
): SourcePayload => {
  const p = fixturePayload(key, source);
  if (p.source !== source) throw Error('fixture');
  p.timestamp = start;
  p.start = { instant: start, date: null, timeZone };
  p.end = { instant: end, date: null, timeZone };
  return p;
};

// Value: protects=source-today "Calendar occurrences stay distinct by source and account": both stores are read without
// legacy Content, the day's end is exclusive and a zero-length event at its last instant stays; fails_when=the range
// read joins Content or closes the interval; why_new=add-inbox-priorities 7.1 moves the case off the deleted Today read
it('reads both calendar stores over a day range without legacy Content, keeping overlapping and zero-duration events', () => {
  const db = open(':memory:');
  try {
    const zone = 'America/New_York',
      now = Date.parse('2026-09-20T16:00:00Z'),
      start = startOfTodayLocal(now, zone),
      end = localMidnightMs(now, zone);
    insert(db, timedPayload('overlap', 'apple-calendar', start - 60_000, start + 60_000));
    insert(db, timedPayload('zero', 'google-calendar', end - 1, end - 1));
    insert(db, timedPayload('outside', 'google-calendar', end, end + 1));
    expect(dayRange(db, now, zone).map((e) => e.id)).toEqual(['apple-calendar:overlap', 'google-calendar:zero']);
  } finally {
    db.close();
  }
});

// Value: protects=source-today "Independent EventKit and Google accounts" on the range read; fails_when=copies of a
// meeting collapse, a disconnected account's occurrences vanish or lose their label, or deleting and removed rows show;
// why_new=add-inbox-priorities 7.1 moves the case off the deleted Today read
it('keeps copies in independent EventKit and Google accounts distinct over a day range and labels a disconnected one', () => {
  const db = open(':memory:');
  try {
    const zone = 'America/New_York',
      now = Date.parse('2026-09-20T16:00:00Z'),
      time = startOfTodayLocal(now, zone) + 4 * 3_600_000;
    const icloud = insert(db, timedPayload('icloud-copy', 'apple-calendar', time, time + 60_000), 'icloud');
    const exchange = insert(db, timedPayload('exchange-copy', 'apple-calendar', time, time + 60_000), 'exchange');
    const google = insert(db, timedPayload('google-copy', 'google-calendar', time, time + 60_000));
    // Disconnect with keep: the account stops importing and keeps its records.
    setSourceEnabled(db, icloud.account_id, true);
    setSourceEnabled(db, icloud.account_id, false);
    db.prepare('UPDATE source_accounts SET label=? WHERE id=?').run('iCloud', icloud.account_id);
    const read = () => dayRange(db, now, zone);
    expect(read().map((e) => e.id)).toEqual([icloud.id, exchange.id, google.id].sort());
    expect(read().find((e) => e.id === icloud.id)).toMatchObject({
      accountId: icloud.account_id,
      accountLabel: 'iCloud',
      accountEnabled: false,
    });
    expect(new Set(read().map((e) => e.accountId)).size).toBe(3);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(exchange.account_id);
    expect(read().map((e) => e.id)).toEqual([icloud.id, google.id].sort());
    db.prepare('UPDATE apple_calendar_events SET removed_at=? WHERE record_id=?').run(now, icloud.id);
    expect(read().map((e) => e.id)).toEqual([google.id]);
    // A removed occurrence stays inspectable where it is retained.
    expect(dayRange(db, now, zone, { includeCancelled: true }).find((e) => e.id === icloud.id)?.removed).toBe(true);
  } finally {
    db.close();
  }
});

// Value: protects=source-today "Revoked access and indexing" on the range read: held occurrences stay readable after a
// denial and after the account is disabled, and disabling keeps the last successful run and the denial code, so neither
// an empty day nor a current sync is inferred; fails_when=the range read filters on access state or enablement, or
// disableAppleCalendarAccount clears last_run_at or last_error; why_new=only Today's page proved it (add-inbox-priorities
// 7.1). The driver side (a denied check stores nothing and records the code) is appleCalendarSourceDriver.test.ts
// "refuses before reading when access is not full, and stores nothing".
it('keeps held occurrences readable over a day range after calendar access is revoked', () => {
  const db = open(':memory:');
  try {
    const zone = 'America/New_York',
      now = Date.parse('2026-09-20T16:00:00Z'),
      time = startOfTodayLocal(now, zone) + 9 * 3_600_000;
    // insert writes the source tables only: no Content projection or search index exists yet.
    const held = insert(db, timedPayload('held', 'apple-calendar', time, time + 3_600_000), 'icloud');
    const { generation } = setSourceEnabled(db, held.account_id, true);
    const lastRun = now - 86_400_000;
    updateAppleCalendarAccountState(db, held.account_id, generation, { last_run_at: lastRun, first_walk_complete: 1 });
    // The next check is denied (appleCalendarSourceDriver records this code), then the grant's loss disables it.
    updateAppleCalendarAccountState(db, held.account_id, generation, { last_error: 'apple-calendar-access-denied' });
    expect(dayRange(db, now, zone).map((e) => [e.id, e.accountEnabled])).toEqual([[held.id, true]]);
    disableAppleCalendarAccount(db, held.account_id);
    expect(dayRange(db, now, zone).map((e) => [e.id, e.accountEnabled])).toEqual([[held.id, false]]);
    expect(appleCalendarAccountState(db, held.account_id)).toMatchObject({
      last_run_at: lastRun,
      last_error: 'apple-calendar-access-denied',
    });
  } finally {
    db.close();
  }
});

// Value: protects=source-today "Date-only multi-day event" on the range read, on the 23-hour DST day; fails_when=a date
// shifts across UTC, the exclusive end date shows, or a cancelled occurrence or a deleting account's rows show;
// why_new=add-inbox-priorities 7.1 moves the case off the deleted Today read
it('keeps a date-only range on each included date of a 23-hour day range and never on its exclusive end date', () => {
  const db = open(':memory:');
  try {
    const zone = 'America/New_York',
      now = Date.parse('2026-03-08T16:00:00Z');
    const allDay = (key: string, source: 'apple-calendar' | 'google-calendar', from: string, to: string) => {
      const p = fixturePayload(key, source);
      if (p.source !== source) throw Error('fixture');
      p.allDay = true;
      p.start = { instant: null, date: from, timeZone: zone };
      p.end = { instant: null, date: to, timeZone: zone };
      p.timestamp = allDayKey(from);
      return p;
    };
    const trip = insert(db, allDay('trip', 'apple-calendar', '2026-03-07', '2026-03-09'));
    const cancelled = allDay('cancel', 'google-calendar', '2026-03-08', '2026-03-09');
    if (cancelled.source !== 'google-calendar') throw Error('fixture');
    cancelled.status = 'cancelled';
    insert(db, cancelled);
    insert(db, allDay('ended', 'apple-calendar', '2026-03-07', '2026-03-08'));
    const events = dayRange(db, now, zone);
    expect(events.map((e) => e.id)).toEqual([trip.id]);
    expect(events[0]).toMatchObject({ allDay: true, startDate: '2026-03-07', endDate: '2026-03-09' });
    expect(events[0]!.end - events[0]!.start).toBe(23 * 3_600_000);
    expect(dayRange(db, Date.parse('2026-03-07T17:00:00Z'), zone).map((e) => e.id)).toContain(trip.id);
    expect(dayRange(db, Date.parse('2026-03-09T16:00:00Z'), zone).map((e) => e.id)).not.toContain(trip.id);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(trip.account_id);
    expect(dayRange(db, now, zone)).toEqual([]);
  } finally {
    db.close();
  }
});

// Value: protects=source-today "Floating and malformed time" on the range read, on the 25-hour DST day; fails_when=a
// floating event loses its stored instants or label, or an impossible date or a backwards end is placed by a guess;
// why_new=add-inbox-priorities 7.1 moves the case off the deleted Today read
it('places a floating event by its stored instants on a 25-hour day range and leaves malformed times out', () => {
  const db = open(':memory:');
  try {
    const zone = 'America/New_York',
      now = Date.parse('2026-11-01T17:00:00Z');
    const start = startOfTodayLocal(now, zone),
      end = localMidnightMs(now, zone);
    expect(end - start).toBe(25 * 3_600_000);
    const floating = timedPayload('floating', 'apple-calendar', start + 2 * 3_600_000, start + 3 * 3_600_000, null);
    if (floating.source !== 'apple-calendar') throw Error('fixture');
    floating.floating = true;
    insert(db, floating);
    const invalid = fixturePayload('invalid', 'google-calendar');
    if (invalid.source !== 'google-calendar') throw Error('fixture');
    invalid.allDay = true;
    // Inside the SQL window of 2026-11-01 ('2026-10-32' <= '2026-11-01' < '2026-11-02'), so only the read's
    // civil-date check can leave it out.
    invalid.start = { instant: null, date: '2026-10-32', timeZone: null };
    invalid.end = { instant: null, date: '2026-11-02', timeZone: null };
    insert(db, invalid);
    insert(db, timedPayload('backwards', 'google-calendar', start + 3_000, start + 2_000, null));
    expect(dayRange(db, now, zone, { includeCancelled: true })).toMatchObject([
      { id: 'apple-calendar:floating', floating: true, start: start + 2 * 3_600_000, end: start + 3 * 3_600_000 },
    ]);
  } finally {
    db.close();
  }
});

// Value: protects=source-today "Single-day Apple all-day event" on the range read, with EventKit's exclusive end date and
// with a missing end; fails_when=a one-day event shows on the day before or after, a missing end is not one civil day,
// or a missing timed end is not an instant;
// why_new=add-inbox-priorities 7.1 moves the case off the deleted Today read
it('shows a single-day Apple all-day event on its own day range only, with or without an end date', () => {
  const db = open(':memory:');
  try {
    const zone = 'America/New_York';
    const oneDay = (key: string, end: string | null) => {
      const p = fixturePayload(key, 'apple-calendar');
      if (p.source !== 'apple-calendar') throw Error('fixture');
      p.allDay = true;
      p.timestamp = allDayKey('2026-10-03');
      p.start = { instant: null, date: '2026-10-03', timeZone: null };
      p.end = { instant: null, date: end, timeZone: null };
      return insert(db, p);
    };
    const exclusive = oneDay('one-day', '2026-10-04'),
      noEndDate = oneDay('one-day-open', null);
    const oct3 = Date.parse('2026-10-03T16:00:00Z');
    const noEnd = insert(db, timedPayload('no-end', 'google-calendar', startOfTodayLocal(oct3, zone), null));
    const ids = (iso: string) => dayRange(db, Date.parse(iso), zone).map((e) => e.id);
    expect(ids('2026-10-03T16:00:00Z').sort()).toEqual([exclusive.id, noEndDate.id, noEnd.id].sort());
    const events = dayRange(db, oct3, zone).filter((e) => e.allDay);
    expect(events).toHaveLength(2);
    for (const event of events) expect(event.end - event.start).toBe(24 * 3_600_000);
    expect(ids('2026-10-02T16:00:00Z')).toEqual([]);
    expect(ids('2026-10-04T16:00:00Z')).not.toContain(exclusive.id);
    expect(ids('2026-10-04T16:00:00Z')).not.toContain(noEndDate.id);
  } finally {
    db.close();
  }
});

// Value: protects=source-today "Overnight and DST", "Zero-duration and backwards events" and the WS-07 manifest
// boundaries on the range read, day by day around the 2026-11-01 DST end; fails_when=a date shifts across UTC, the
// 25-hour day loses its repeated hour, the exclusive end date shows, or a backwards event gets a guessed time;
// why_new=add-inbox-priorities 7.1 moves the case off the deleted Today read
it('places the WS-07 manifest occurrences on America/New_York day ranges around the DST end', () => {
  const db = open(':memory:');
  try {
    const zone = 'America/New_York';
    const at = (iso: string): number => Date.parse(iso);
    for (const source of ['apple-calendar', 'google-calendar'] as const) {
      const span = fixturePayload(`span-${source}`, source);
      if (span.source !== source) throw Error('fixture');
      span.allDay = true;
      span.timestamp = allDayKey('2026-10-30');
      span.start = { instant: null, date: '2026-10-30', timeZone: null };
      span.end = { instant: null, date: '2026-11-01', timeZone: null };
      insert(db, span);
      // 23:30 EDT on 10-31 to 01:30 EST on 11-01.
      insert(db, timedPayload(`overnight-${source}`, source, at('2026-11-01T03:30:00Z'), at('2026-11-01T06:30:00Z')));
    }
    insert(db, timedPayload('repeated-a', 'google-calendar', at('2026-11-01T05:15:00Z'), at('2026-11-01T05:30:00Z')));
    insert(db, timedPayload('repeated-b', 'google-calendar', at('2026-11-01T06:15:00Z'), at('2026-11-01T06:30:00Z')));
    insert(db, timedPayload('zero', 'google-calendar', at('2026-10-31T16:00:00Z'), at('2026-10-31T16:00:00Z')));
    insert(db, timedPayload('backwards', 'google-calendar', at('2026-10-31T18:00:00Z'), at('2026-10-31T17:00:00Z')));
    const day = (iso: string) => dayRange(db, at(iso), zone);
    const ids = (iso: string): string[] => day(iso).map((e) => e.id);
    const oct30 = ids('2026-10-30T16:00:00Z'),
      oct31 = ids('2026-10-31T16:00:00Z'),
      nov1 = ids('2026-11-01T17:00:00Z'),
      nov2 = ids('2026-11-02T17:00:00Z');
    for (const source of ['apple-calendar', 'google-calendar']) {
      expect(oct30).toContain(`${source}:span-${source}`);
      expect(oct31).toContain(`${source}:span-${source}`);
      expect(nov1).not.toContain(`${source}:span-${source}`);
      expect(nov2).not.toContain(`${source}:span-${source}`);
      expect(oct31).toContain(`${source}:overnight-${source}`);
      expect(nov1).toContain(`${source}:overnight-${source}`);
      expect(nov2).not.toContain(`${source}:overnight-${source}`);
    }
    // The overnight event keeps its real instants on both days; each day clips nothing.
    expect(day('2026-11-01T17:00:00Z').find((e) => e.id === 'google-calendar:overnight-google-calendar')).toMatchObject(
      {
        start: at('2026-11-01T03:30:00Z'),
        end: at('2026-11-01T06:30:00Z'),
      },
    );
    // The repeated 01:15 hour: EDT's sorts before EST's, both on the 25-hour day.
    expect(nov1.indexOf('google-calendar:repeated-a')).toBeGreaterThanOrEqual(0);
    expect(nov1.indexOf('google-calendar:repeated-a')).toBeLessThan(nov1.indexOf('google-calendar:repeated-b'));
    expect(day('2026-10-31T16:00:00Z').find((e) => e.id === 'google-calendar:zero')).toMatchObject({
      start: at('2026-10-31T16:00:00Z'),
      end: at('2026-10-31T16:00:00Z'),
    });
    for (const iso of ['2026-10-31T16:00:00Z', '2026-11-01T17:00:00Z'])
      expect(dayRange(db, at(iso), zone, { includeCancelled: true }).map((e) => e.id)).not.toContain(
        'google-calendar:backwards',
      );
  } finally {
    db.close();
  }
});

// Value: protects=source-today "Attendee without a card", "Unmatched and ambiguous attendees" and "Link follows a
// decision" on the range read: raw parties keep their roles, a card-less attendee links to its Contact, the room, the
// user and an unnormalizable value link to none, and a split or merge moves the link on the next read;
// fails_when=eventParties caches a Contact, drops an unlinked party or fabricates a Contact;
// why_new=add-inbox-priorities 7.1 moves the cases off the deleted Today read
it('links day-range attendees through the current grouping, card or not, and follows a split and a merge', async () => {
  const db = open(':memory:');
  try {
    const now = Date.parse('2026-09-26T15:00:00Z');
    await stepContactProjection(db, 'US');
    seedRecord(db, 'apple-contacts', 'ana', {
      edit: (p) => {
        if (p.source !== 'apple-contacts') return;
        p.displayName = 'Ana Costa';
        p.identifiers = [
          { kind: 'email', label: 'work', value: 'ana@work.test', normalizedValue: 'ana@work.test' },
          { kind: 'email', label: 'home', value: 'ana@home.test', normalizedValue: 'ana@home.test' },
        ];
      },
    });
    seedRecord(db, 'google-calendar', 'g', {
      edit: (p) => {
        if (p.source !== 'google-calendar') return;
        p.start = { instant: now, date: null, timeZone: 'UTC' };
        p.end = { instant: now + 1_800_000, date: null, timeZone: 'UTC' };
        const party = (value: string, extra: { self?: boolean; resource?: boolean } = {}) => ({
          role: 'attendee' as const,
          email: value,
          value,
          name: null,
          self: extra.self ?? false,
          resource: extra.resource ?? false,
          optional: false,
          responseStatus: null,
          comment: null,
          additionalGuests: null,
        });
        p.participants = [
          party('bob@example.test'),
          party('room-4@resource.example.test', { resource: true }),
          party('me@example.test', { self: true }),
          party('Conference line'),
          party('ana@work.test'),
          party('ana@home.test'),
        ];
      },
    });
    seedRecord(db, 'apple-calendar', 'a', {
      edit: (p) => {
        if (p.source !== 'apple-calendar') return;
        p.start = { instant: now + 3_600_000, date: null, timeZone: 'UTC' };
        p.end = { instant: now + 5_400_000, date: null, timeZone: 'UTC' };
        const party = (value: string) => ({
          role: 'attendee' as const,
          address: `mailto:${value}`,
          value,
          name: null,
          self: false,
          resource: false,
          participantStatus: 'accepted' as const,
          participantRole: 'required' as const,
          participantType: 'person' as const,
        });
        // Reversed order: an ordinal must name the same party in both tables.
        p.participants = [party('ana@work.test'), party('bob@example.test')];
      },
    });
    for (
      let i = 0;
      i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
      i++
    )
      await stepContactProjection(db, 'US');
    const contactOf = (value: string) =>
      db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').pluck().get(value) as
        string | undefined;
    const contactCount = () => db.prepare('SELECT count(*) FROM contacts').pluck().get();
    const read = () => dayRange(db, now, 'UTC');
    const links = () =>
      new Map(
        read().map((e) => [
          e.id,
          new Map((e.attendeeParties ?? []).map((p) => [p.value, p.contacts.map((c) => c.id)])),
        ]),
      );
    const ana = contactOf('ana@work.test')!,
      bob = contactOf('bob@example.test')!;
    expect(ana && bob && ana !== bob).toBeTruthy();
    expect(contactOf('ana@home.test')).toBe(ana);
    const contacts = contactCount();

    // Every party stays readable in its original role; only identities link.
    const google = read().find((e) => e.id === 'google-calendar:g')!;
    expect(
      (google.attendeeParties ?? []).map((p) => [p.value, p.role, p.self, p.resource, p.contacts.map((c) => c.id)]),
    ).toEqual([
      ['bob@example.test', 'attendee', false, false, [bob]],
      ['room-4@resource.example.test', 'attendee', false, true, []],
      ['me@example.test', 'attendee', true, false, []],
      ['Conference line', 'attendee', false, false, []],
      ['ana@work.test', 'attendee', false, false, [ana]],
      ['ana@home.test', 'attendee', false, false, [ana]],
    ]);
    expect(links().get('apple-calendar:a')).toEqual(
      new Map([
        ['ana@work.test', [ana]],
        ['bob@example.test', [bob]],
      ]),
    );
    // The read fabricates or merges nothing.
    expect(contactCount()).toBe(contacts);

    splitContactIdentity(db, ana, { kind: 'email', value: 'ana@home.test' }, now);
    const home = contactOf('ana@home.test')!;
    expect(home).toBeTruthy();
    expect(home).not.toBe(ana);
    expect(links().get('google-calendar:g')!.get('ana@home.test')).toEqual([home]);
    expect(links().get('google-calendar:g')!.get('ana@work.test')).toEqual([ana]);

    const survivor = mergeContacts(db, ana, bob, now);
    const after = links();
    expect(after.get('google-calendar:g')!.get('bob@example.test')).toEqual([survivor]);
    expect(after.get('apple-calendar:a')!.get('bob@example.test')).toEqual([survivor]);
    expect(after.get('google-calendar:g')!.get('ana@home.test')).toEqual([home]);
  } finally {
    db.close();
  }
});

// Value: protects=source-today "Unmatched and ambiguous attendees", shared-identity clause, on the range read: an
// attendee whose email two cards share stays readable in its role and links to the one Contact that consolidation
// formed, and the read creates or merges no Contact; fails_when=eventParties links every holder, drops the party or the
// read writes Contacts; why_new=no calendar-read test proved it (add-inbox-priorities 7.1 fix round 1)
it('links a day-range attendee whose email two cards share to the one consolidated Contact', async () => {
  const db = open(':memory:');
  try {
    const now = Date.parse('2026-09-26T15:00:00Z');
    await stepContactProjection(db, 'US');
    const card = (key: string, name: string) =>
      seedRecord(db, 'apple-contacts', key, {
        edit: (p) => {
          if (p.source !== 'apple-contacts') return;
          p.displayName = name;
          p.identifiers = [
            { kind: 'email', label: 'work', value: 'sam@shared.test', normalizedValue: 'sam@shared.test' },
          ];
        },
      });
    card('sam-1', 'Sam Park');
    card('sam-2', 'Samuel Park');
    seedRecord(db, 'google-calendar', 'g', {
      edit: (p) => {
        if (p.source !== 'google-calendar') return;
        p.start = { instant: now, date: null, timeZone: 'UTC' };
        p.end = { instant: now + 1_800_000, date: null, timeZone: 'UTC' };
        p.participants = [
          {
            role: 'organizer',
            email: 'sam@shared.test',
            value: 'sam@shared.test',
            name: null,
            self: false,
            resource: false,
            optional: false,
            responseStatus: null,
            comment: null,
            additionalGuests: null,
          },
        ];
      },
    });
    for (
      let i = 0;
      i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
      i++
    )
      await stepContactProjection(db, 'US');
    const holders = db
      .prepare("SELECT DISTINCT contact_id FROM contact_identity_holders WHERE identity_value='sam@shared.test'")
      .pluck()
      .all() as string[];
    expect(holders).toHaveLength(1);
    const contactRows = () => db.prepare('SELECT * FROM contacts ORDER BY id').all();
    const before = contactRows();
    const [event] = dayRange(db, now, 'UTC');
    expect((event?.attendeeParties ?? []).map((p) => [p.value, p.role, p.contacts.map((c) => c.id)])).toEqual([
      ['sam@shared.test', 'organizer', holders],
    ]);
    expect(contactRows()).toEqual(before);
  } finally {
    db.close();
  }
});

// Value: protects=source-today "Every privacy context" on the range read: personal, work and ambiguous occurrences are
// all read, keep their stored context, and the read writes nothing, so it enqueues no Brief generation and no model
// request; fails_when=a context is filtered out or rewritten, or the read starts writing work; why_new=only Today
// proved it (add-inbox-priorities 7.1)
it('reads personal, work and ambiguous occurrences over a day range without writing anything', () => {
  const db = open(':memory:');
  try {
    const zone = 'America/New_York',
      now = Date.parse('2026-09-20T16:00:00Z'),
      time = startOfTodayLocal(now, zone) + 10 * 3_600_000;
    const contexts = [
      ['personal', 'apple-calendar'],
      ['work', 'google-calendar'],
      ['ambiguous', 'apple-calendar'],
    ] as const;
    contexts.forEach(([context, source], i) => {
      const p = timedPayload(context, source, time + i * 60_000, time + i * 60_000 + 30_000);
      p.context = context;
      insert(db, p);
    });
    const stored = () =>
      db
        .prepare(
          `SELECT record_id,context FROM apple_calendar_events UNION ALL SELECT record_id,context FROM google_calendar_events
           ORDER BY record_id`,
        )
        .all();
    const before = stored();
    const changes = db.prepare('SELECT total_changes()').pluck().get();
    expect(dayRange(db, now, zone).map((e) => e.id)).toEqual(
      contexts.map(([context, source]) => `${source}:${context}`),
    );
    expect(db.prepare('SELECT total_changes()').pluck().get()).toBe(changes);
    expect(stored()).toEqual(before);
    expect(before).toEqual([
      { record_id: 'apple-calendar:ambiguous', context: 'ambiguous' },
      { record_id: 'apple-calendar:personal', context: 'personal' },
      { record_id: 'google-calendar:work', context: 'work' },
    ]);
  } finally {
    db.close();
  }
});
