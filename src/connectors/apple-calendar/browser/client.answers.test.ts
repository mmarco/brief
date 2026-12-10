/**
 * The iCloud Calendar client against changed answers, with no browser: the iCloud session is a stub that gives the
 * calendars, the range answer and the detail answer of the test. A changed answer stops the account with
 * `BrowserNeedsUpdateError`; it never reads as an empty slice or as an occurrence with no details.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import type { IcloudContext, IcloudRequest, IcloudSession } from '../../../shared/node/browser-session/icloud';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { IcloudUnavailableError } from '../../../shared/node/browser-session/icloud';
import { ItemFaultTally } from '../../shared/itemGuard';
import { createIcloudCalendarBrowserClient } from './client';

const ME = 'ada@icloud.example';
const stub = vi.hoisted(() => ({
  range: {} as unknown,
  detail: {} as unknown,
  /** When set, the answer of a detail read: its path decides, and a thrown error is the session's error. */
  detailOf: null as null | ((path: string) => unknown),
  detailCalls: [] as string[],
}));

vi.mock('../../../shared/node/browser-session/icloud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../shared/node/browser-session/icloud')>()),
  createIcloudSession: (): IcloudSession => ({
    open: async () => ({ address: ME, dataProtection: false }) as IcloudContext,
    reset: () => undefined,
    call: async (_service, request: IcloudRequest) => {
      if (request.path.startsWith('/ca/eventdetail/')) stub.detailCalls.push(request.path);
      return {
        status: 200,
        json:
          request.path === '/ca/allcollections/'
            ? { Collection: [{ guid: 'home', title: 'Home' }] }
            : request.path === '/ca/events/'
              ? stub.range
              : stub.detailOf
                ? stub.detailOf(request.path)
                : stub.detail,
        text: null,
      };
    },
    asset: async () => Buffer.alloc(0),
    bytes: async () => null,
  }),
}));

const START = Date.UTC(2026, 11, 1);
const END = START + 30 * 86_400_000;
const day = [20261205, 2026, 12, 5, 9, 0, 540];
const later = [20261205, 2026, 12, 5, 10, 0, 600];
const occurrence = (guid: string, extra: object = {}) => ({
  guid,
  pGuid: 'home',
  startDate: day,
  endDate: later,
  ...extra,
});
const read = (o: { tally?: ItemFaultTally; start?: number; end?: number } = {}) =>
  createIcloudCalendarBrowserClient({} as Page, {
    origins: {} as ProviderOriginSet,
    pacer: {} as Pacer,
    signal: new AbortController().signal,
    account: ME,
  }).eventsInRange(o.start ?? START, o.end ?? END, ['home'], o.tally ? { tally: o.tally } : {});
/** The detail answer of every occurrence: its own event, chosen from the path. */
const ownDetail = (path: string) => ({ Event: [occurrence(decodeURIComponent(path.split('/').pop()!))] });

describe('iCloud Calendar client: changed answers', () => {
  // Value: protects=the Apple Account keeps importing: a real empty slice answers with none of the lists, so it must
  // read as an empty slice; fails_when=an answer with no list is a changed answer (the second review pass rule moved
  // the real account to needs-update on its first empty slice); why_new=real app re-run 2026-12-07; seam=
  // createIcloudCalendarBrowserClient.eventsInRange
  it('reads a range answer that names no list as an empty slice, as the real empty slice answers', async () => {
    stub.range = {};
    expect(await read()).toEqual({ events: [], setAside: [] });
    stub.range = { Event: [], Recurrence: [] };
    expect(await read()).toEqual({ events: [], setAside: [] });
    stub.range = { Recurrence: [] };
    expect(await read()).toEqual({ events: [], setAside: [] });
    // A range answer of another form stops the account.
    stub.range = { Event: { guid: 'evt-1' } };
    await expect(read()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
  });

  // Value: protects=an occurrence is stored with its notes, address and invitees, and 1 occurrence whose details are
  // missing does not stop the Apple Account; fails_when=a detail answer with no event, or only another event, stores
  // the occurrence with empty details, or stops the whole account; why_new=second review pass 2026-12-07,
  // make-source-imports-resilient 13.2; seam=createIcloudCalendarBrowserClient.eventsInRange
  it('sets aside 1 occurrence whose detail answer gives no own event, and keeps the own event of a long answer', async () => {
    stub.range = { Event: [occurrence('evt-1')] };
    for (const detail of [{ Event: [] }, { Event: [occurrence('evt-2', { description: 'Other' })] }]) {
      stub.detail = detail;
      expect(await read()).toEqual({
        events: [],
        setAside: [
          {
            kind: 'event',
            key: JSON.stringify(['evt-1', '2026-12-05']),
            containerKey: 'home',
            code: 'apple-calendar-event-unreadable',
          },
        ],
      });
    }
    stub.detail = { Event: [occurrence('evt-1', { description: 'Agenda', location: 'Room 1' })] };
    expect((await read()).events).toMatchObject([{ notes: 'Agenda', location: 'Room 1' }]);
    // A detail answer of 12 events: the own event is chosen by its guid.
    stub.detail = {
      Event: [
        ...Array.from({ length: 11 }, (_, n) => occurrence(`evt-1-other-${n}`, { description: 'Other' })),
        occurrence('evt-1', { description: 'Agenda' }),
      ],
    };
    expect(await read()).toMatchObject({ events: [{ notes: 'Agenda' }], setAside: [] });
    // An occurrence of a series may come back as its series event.
    stub.range = { Event: [occurrence('series-1*20261205T090000Z', { recurrence: 'series-1' })] };
    stub.detail = { Event: [occurrence('series-1', { description: 'Weekly agenda' })] };
    expect((await read()).events).toMatchObject([{ notes: 'Weekly agenda', externalId: 'series-1' }]);
  });

  // Value: protects=1 odd occurrence does not stop the Apple Account; fails_when=1 occurrence of another form fails its
  // whole slice; why_new=make-source-imports-resilient 13.2; seam=createIcloudCalendarBrowserClient.eventsInRange
  it('sets aside 1 occurrence of another form in a range, and reads the others', async () => {
    stub.range = { Event: [occurrence('evt-1'), occurrence('evt-2', { title: 42 })] };
    stub.detail = { Event: [occurrence('evt-1', { description: 'Agenda' })] };
    expect(await read()).toMatchObject({
      events: [{ eventIdentifier: 'evt-1' }],
      setAside: [
        { kind: 'event', key: JSON.stringify(['evt-2', '2026-12-05']), code: 'apple-calendar-event-unreadable' },
      ],
    });
  });

  // Value: protects=a few odd occurrences among many good ones do not stop the Apple Account; fails_when=the tally
  // counts only the bad occurrences before it checks, so 4 bad of 50 read as a changed page; why_new=review M1;
  // seam=createIcloudCalendarBrowserClient.eventsInRange
  it('keeps the account going when 4 of 50 occurrences of a range have another form', async () => {
    stub.range = {
      Event: [
        ...Array.from({ length: 46 }, (_, n) => occurrence(`good-${n}`)),
        ...Array.from({ length: 4 }, (_, n) => occurrence(`bad-${n}`, { title: 42 })),
      ],
    };
    stub.detailOf = ownDetail;
    try {
      const range = await read();
      expect(range.events).toHaveLength(46);
      expect(range.setAside.map((entry) => entry.key)).toEqual(
        Array.from({ length: 4 }, (_, n) => JSON.stringify([`bad-${n}`, '2026-12-05'])),
      );
      // Most occurrences of another form still stop the account.
      stub.range = { Event: Array.from({ length: 5 }, (_, n) => occurrence(`bad-${n}`, { title: 42 })) };
      await expect(read()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    } finally {
      stub.detailOf = null;
    }
  });

  // Value: protects=a held occurrence whose range entry has no usable start or no guid keeps its record; fails_when=
  // the entry gets a key that the completion pass cannot read, or a key that changes at each run; why_new=review M5,
  // S5; seam=createIcloudCalendarBrowserClient.eventsInRange
  it('keys an occurrence of another form by its guid, and else by a key that is the same at each run', async () => {
    const noStart = { guid: 'evt-9', pGuid: 'home', startDate: 'soon', endDate: later };
    const noGuid = { pGuid: 'home', startDate: day, endDate: later, title: 42 };
    stub.range = { Event: [noStart, noGuid] };
    const first = await read();
    expect(first.setAside).toEqual([
      {
        kind: 'event',
        key: JSON.stringify(['evt-9', null]),
        containerKey: 'home',
        code: 'apple-calendar-event-unreadable',
      },
      {
        kind: 'event',
        key: expect.stringMatching(/^page:home:[0-9a-f]{16}$/),
        containerKey: 'home',
        code: 'apple-calendar-event-unreadable',
      },
    ]);
    // Another slice of another walk gives the same keys.
    const again = await read({ start: START - 7 * 86_400_000, end: END + 7 * 86_400_000 });
    expect(again.setAside.map((entry) => entry.key)).toEqual(first.setAside.map((entry) => entry.key));
  });

  // Value: protects=1 repeating event whose details iCloud does not give does not end the run as an outage, and does
  // not hold the walk; fails_when=each occurrence of the series is read and counted as 1 transport failure, so 5
  // occurrences trip the 5-in-a-row rule; why_new=review S3; seam=createIcloudCalendarBrowserClient.eventsInRange
  it('reads a series that answers 5xx once, sets all its occurrences aside, and counts 1 failure', async () => {
    const weekly = Array.from({ length: 6 }, (_, n) =>
      occurrence(`series-1*2026120${n + 1}T090000Z`, {
        recurrence: 'series-1',
        startDate: [20261201 + n, 2026, 12, 1 + n, 9, 0, 540],
        endDate: [20261201 + n, 2026, 12, 1 + n, 10, 0, 600],
      }),
    );
    stub.range = { Event: [occurrence('evt-1'), ...weekly] };
    stub.detailCalls = [];
    stub.detailOf = (path) => {
      if (path.includes('series-1')) throw new IcloudUnavailableError(503);
      return ownDetail(path);
    };
    try {
      const tally = new ItemFaultTally();
      const range = await read({ tally });
      expect(range.events.map((e) => e.eventIdentifier)).toEqual(['evt-1']);
      expect(range.setAside).toHaveLength(6);
      expect(new Set(range.setAside.map((entry) => entry.code))).toEqual(new Set(['apple-calendar-event-unavailable']));
      // The series is read twice (the guard's retry), not once for each occurrence.
      expect(stub.detailCalls.filter((path) => path.includes('series-1'))).toHaveLength(2);
      // The first series counted 1 failure, not 6: 3 more dead series in a row are not an outage, a 5th one is.
      for (let n = 0; n < 3; n++) {
        stub.range = { Event: [occurrence(`other-${n}*20261205T090000Z`, { recurrence: `other-${n}` })] };
        stub.detailOf = () => {
          throw new IcloudUnavailableError(503);
        };
        await read({ tally });
      }
      await expect(read({ tally })).rejects.toMatchObject({ code: 'icloud-unavailable' });
    } finally {
      stub.detailOf = null;
    }
  });
});
