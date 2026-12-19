/**
 * Apple Calendar in the item resilience suite (make-source-imports-resilient 13.2, D13). The real driver
 * (`runAppleCalendarSource`), the real connector and the browser client read the fixture iCloud Calendar service in a
 * test Chromium, and the real ingestion commits to a database in memory.
 *
 * The account has 5 occurrences in its window. The item faults touch the third. The walk reads each date range across
 * all calendars of the account in 1 call, so 1 calendar cannot fail alone: Apple Calendar has no container.
 *
 * - `bad-item`: the range answers give the occurrence in another form.
 * - `dead-item` and `item-returns`: the occurrence's `eventdetail` answers 404.
 * - `bad-page`: the range answers have another form.
 */
import { describe, expect, it } from 'vitest';
import { open } from '../../db';
import { activateIcloudCalendarAccount } from '../../db/apple/appleCalendarAccounts';
import { systemClock } from '../../shared/node/browser-session/clock';
import { createPacer } from '../../shared/node/browser-session/pacing';
import { createIcloudSessionFixture } from '../../shared/node/browser-session/testing/icloudFixture';
import {
  browserAccountStopped,
  connectBrowserAccount,
  resilienceRun,
  useBrowserFixture,
} from '../../index/testing/browserResilienceHarness';
import {
  sourceItemResilienceSuite,
  type ResilienceClock,
  type ResilienceSetup,
} from '../../index/testing/sourceItemResilience';
import { runAppleCalendarSource } from '../../main/appleCalendarSourceDriver';
import { createIcloudCalendarBrowserClient } from './browser/client';
import { createIcloudCalendarWeb, type IcloudCalendarWeb } from './browser/__fixtures__/calendarWeb';

const ME = 'ada@icloud.example';
const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1, 12);
/** The occurrence that the item faults touch. */
const FAULTY = 'evt-3';

const browser = useBrowserFixture();

/** 1 Apple Calendar account on the fixture pages. `fault` gives the third occurrence a fault before the first run. */
async function calendarSetup(
  clock: ResilienceClock,
  fault: (web: IcloudCalendarWeb) => void = () => undefined,
): Promise<ResilienceSetup & { web: IcloudCalendarWeb }> {
  const web = createIcloudCalendarWeb();
  for (const [n, days] of [
    [1, -100],
    [2, -10],
    [3, 2],
    [4, 5],
    [5, 60],
  ] as const)
    web.events.push({ guid: `evt-${n}`, title: `Event ${n}`, start: new Date(START + days * DAY), minutes: 30 });
  fault(web);
  const session = createIcloudSessionFixture({ account: () => ME });
  browser.serve(async (request) => (await session.route(request)) ?? web.route(request));
  const page = await browser.newPage();
  const db = open(':memory:');
  const account = activateIcloudCalendarAccount(db, ME);
  const signal = new AbortController().signal;
  const browserAccount = { db, source: 'apple-calendar' as const, accountId: account.id, now: clock.now };
  connectBrowserAccount(browserAccount);
  return {
    web,
    db,
    accountId: account.id,
    accountStopped: () => browserAccountStopped(browserAccount),
    run: () =>
      resilienceRun(
        () =>
          runAppleCalendarSource(db, account, {
            client: createIcloudCalendarBrowserClient(page, {
              origins: browser.origins('apple'),
              pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
              signal,
              account: ME,
            }),
            workDomains: [],
            signal,
            now: clock.now,
            zone: 'UTC',
            log: () => undefined,
          }),
        browserAccount,
      ),
    heal: () => web.heal(),
    // A held occurrence gets another form in the range answers of the next walk.
    refreshFails: () => {
      web.setEventFault(FAULTY);
      return db
        .prepare(
          'SELECT r.native_key FROM apple_calendar_events e JOIN source_records r ON r.id=e.record_id WHERE e.event_identifier=?',
        )
        .pluck()
        .get(FAULTY) as string;
    },
    close: () => {
      db.close();
      void page.close().catch(() => undefined);
    },
    // The item faults lose 1 of 5 occurrences.
    expected: { stored: 4, kind: 'event' },
  };
}

sourceItemResilienceSuite({
  source: 'apple-calendar',
  containers: { none: 'the walk reads each date range across all calendars of the account in 1 call' },
  optional: {
    // The occurrence's details answer 404 for ever: the due read of its day sets it aside again.
    'item-still-fails': { setup: (clock) => calendarSetup(clock, (web) => web.setDetailStatus(FAULTY, 404)) },
    'held-refresh-fails': {
      setup: async (clock) => ({ ...(await calendarSetup(clock)), expected: { stored: 5, kind: 'event' } }),
    },
  },
  async setup(fault, clock) {
    switch (fault) {
      case 'bad-item':
        return calendarSetup(clock, (web) => web.setEventFault(FAULTY));
      case 'dead-item':
      case 'item-returns':
        return calendarSetup(clock, (web) => web.setDetailStatus(FAULTY, 404));
      case 'bad-page':
        return {
          ...(await calendarSetup(clock, (web) => web.setMalformedRange(true))),
          expected: { stored: 0, kind: 'event' },
        };
      case 'dead-container':
        throw new Error('Apple Calendar has no container');
    }
  },
});

describe('Apple Calendar item faults (make-source-imports-resilient 13.2)', () => {
  const asides = (s: ResilienceSetup): Array<{ key: string; code: string; container: string | null }> =>
    s.db
      .prepare(
        'SELECT item_key key, reason_code code, container_key container FROM source_set_aside_items WHERE account_id=? ORDER BY 1',
      )
      .all(s.accountId) as Array<{ key: string; code: string; container: string | null }>;
  const stored = (s: ResilienceSetup): number =>
    s.db
      .prepare("SELECT count(*) FROM source_records WHERE account_id=? AND state='live'")
      .pluck()
      .get(s.accountId) as number;
  /** The set-aside key of the faulty occurrence: its guid and the UTC day of its start. */
  const faultyKey = JSON.stringify([FAULTY, new Date(START + 2 * DAY).toISOString().slice(0, 10)]);

  it('sets aside 1 occurrence of another form in a range with its day, and stores the others', async () => {
    const s = await calendarSetup({ now: () => START }, (web) => web.setEventFault(FAULTY));
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([{ key: faultyKey, code: 'apple-calendar-event-unreadable', container: 'home' }]);
      expect(stored(s)).toBe(4);
    } finally {
      s.close?.();
    }
  });

  it('sets aside 1 occurrence whose details answer 500 for ever as an occurrence that iCloud could not give', async () => {
    const s = await calendarSetup({ now: () => START }, (web) => web.setDetailStatus(FAULTY, 500));
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([{ key: faultyKey, code: 'apple-calendar-event-unavailable', container: 'home' }]);
      expect(stored(s)).toBe(4);
    } finally {
      s.close?.();
    }
  });

  it('reads a detail answer of 12 events and keeps the own event of the occurrence', async () => {
    const s = await calendarSetup({ now: () => START }, (web) => web.setDetailEntries(FAULTY, 12));
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([]);
      expect(stored(s)).toBe(5);
      const title = s.db
        .prepare('SELECT title FROM apple_calendar_events WHERE account_id=? AND event_identifier=?')
        .pluck()
        .get(s.accountId, FAULTY);
      expect(title).toBe('Event 3');
    } finally {
      s.close?.();
    }
  });

  it('keeps a held occurrence unmarked when a later walk sets it aside, and reads it again by its day', async () => {
    let time = START;
    const s = await calendarSetup({ now: () => time });
    const removed = () =>
      s.db
        .prepare('SELECT removed_at FROM apple_calendar_events WHERE account_id=? AND event_identifier=?')
        .pluck()
        .get(s.accountId, FAULTY);
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(stored(s)).toBe(5);
      // A later walk cannot read the occurrence: it is set aside, and the completion pass does not mark it.
      s.web.setDetailStatus(FAULTY, 404);
      time += 60_000;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([{ key: faultyKey, code: 'apple-calendar-event-unreadable', container: 'home' }]);
      expect(removed()).toBeNull();
      expect(stored(s)).toBe(5);
      // At the next run after the wait, a read of its day takes it off the list.
      s.web.heal();
      time += DAY + 1;
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([]);
      expect(removed()).toBeNull();
    } finally {
      s.close?.();
    }
  });

  it('stops the source when most occurrences of a run have another form, and sets none aside', async () => {
    // 5 occurrences in 1 slice of the walk, each of another form: the slice that shows the change is the first.
    const s = await calendarSetup({ now: () => START }, (web) => {
      web.events.splice(0);
      for (const n of [1, 2, 3, 4, 5]) {
        web.events.push({ guid: `evt-${n}`, title: `Event ${n}`, start: new Date(START + n * DAY), minutes: 30 });
        web.setEventFault(`evt-${n}`);
      }
    });
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'source-needs-update' });
      expect(asides(s)).toEqual([]);
      expect(stored(s)).toBe(0);
    } finally {
      s.close?.();
    }
  });
});
