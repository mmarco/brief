/**
 * The iCloud Calendar service of the Vitest pages (add-browser-session-sources D10, task 11.3): `ca/allcollections/`,
 * `ca/events/` and `ca/eventdetail/`, in the form of the real answers (2026-12-06). Apple Calendar has no fixture switch
 * (`no-fixture.test.ts`): only Vitest serves these answers. All values are invented.
 */
import type { FixtureReply, FixtureRoute } from '../../../../shared/node/browser-session/testing/fixturePageServer';

export interface WebEvent {
  guid: string;
  title: string;
  /** The start, UTC. */
  start: Date;
  minutes: number;
  allDay?: boolean;
  recurrence?: string;
  description?: string;
  invitees?: Array<{ email: string; name?: string; status?: string; organizer?: boolean; me?: boolean }>;
}

export interface IcloudCalendarWeb {
  route: FixtureRoute;
  events: WebEvent[];
  calls(): string[];
  /**
   * Fault hooks of the item resilience suite (make-source-imports-resilient 13.1). `eventdetail` of the occurrence
   * answers `status` (for example 404, or 500 for ever).
   */
  setDetailStatus(guid: string, status: number): void;
  /** The detail answer of the occurrence holds `count` `Event` entries: other events first, the occurrence last. */
  setDetailEntries(guid: string, count: number): void;
  /** The range answers give the occurrence in another form (a title that is not text). */
  setEventFault(guid: string): void;
  /** The range answers have another form (an `Event` that is not a list). */
  setMalformedRange(on: boolean): void;
  /** Removes every fault. */
  heal(): void;
}

const date = (d: Date): number[] => [
  d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate(),
  d.getUTCFullYear(),
  d.getUTCMonth() + 1,
  d.getUTCDate(),
  d.getUTCHours(),
  d.getUTCMinutes(),
  d.getUTCHours() * 60 + d.getUTCMinutes(),
];

export function createIcloudCalendarWeb(): IcloudCalendarWeb {
  const events: WebEvent[] = [];
  const calls: string[] = [];
  const detailStatus = new Map<string, number>();
  const detailEntries = new Map<string, number>();
  const badEvents = new Set<string>();
  let malformedRange = false;
  const json = (body: unknown): FixtureReply => ({ type: 'application/json', body: JSON.stringify(body) });
  const wire = (e: WebEvent) => ({
    guid: e.guid,
    pGuid: 'home',
    etag: 'e1',
    title: badEvents.has(e.guid) ? 42 : e.title,
    tz: 'America/New_York',
    allDay: e.allDay === true,
    duration: e.minutes,
    startDate: date(e.start),
    endDate: date(new Date(e.start.getTime() + e.minutes * 60_000)),
    createdDate: date(new Date(e.start.getTime() - 86_400_000)),
    lastModifiedDate: date(new Date(e.start.getTime() - 3_600_000)),
    ...(e.recurrence ? { recurrence: e.recurrence } : {}),
    alarms: [],
    attachments: [],
  });
  return {
    events,
    calls: () => [...calls],
    setDetailStatus: (guid, status) => void detailStatus.set(guid, status),
    setDetailEntries: (guid, count) => void detailEntries.set(guid, count),
    setEventFault: (guid) => void badEvents.add(guid),
    setMalformedRange: (on) => void (malformedRange = on),
    heal() {
      detailStatus.clear();
      detailEntries.clear();
      badEvents.clear();
      malformedRange = false;
    },
    route(request) {
      if (request.provider !== 'apple' || request.app !== 'icloud') return undefined;
      const url = new URL(request.path, 'http://fixture.invalid');
      if (!url.pathname.startsWith('/ca/')) return undefined;
      calls.push(`${request.method} ${url.pathname}`);
      if (url.searchParams.get('usertz') !== 'UTC') return { status: 400, body: '' };
      if (url.pathname === '/ca/allcollections/')
        return json({ Collection: [{ guid: 'home', title: 'Home', readOnly: false, objectType: 'personal' }] });
      if (url.pathname === '/ca/events/') {
        const from = Date.parse(`${url.searchParams.get('startDate')}T00:00:00Z`);
        const to = Date.parse(`${url.searchParams.get('endDate')}T00:00:00Z`) + 86_400_000;
        const due = events.filter((e) => e.start.getTime() >= from && e.start.getTime() < to);
        const series = [...new Set(due.flatMap((e) => (e.recurrence ? [e.recurrence] : [])))];
        if (malformedRange) return json({ Event: { list: due.map(wire) } });
        return json({
          Event: due.map(wire),
          Recurrence: series.map((guid) => ({ guid, pGuid: 'home', freq: 'weekly', interval: 1, weekStart: 'MO' })),
        });
      }
      const detail = /^\/ca\/eventdetail\/([^/]+)\/(.+)$/.exec(url.pathname);
      if (detail) {
        const e = events.find((x) => x.guid === decodeURIComponent(detail[2]!));
        if (!e) return { status: 404, body: '' };
        const status = detailStatus.get(e.guid);
        if (status !== undefined) return { status, body: '' };
        // Other events of the answer first: an exception of a series, or events that share the occurrence's details.
        const others = Array.from({ length: Math.max(0, (detailEntries.get(e.guid) ?? 1) - 1) }, (_, n) => ({
          ...wire(e),
          guid: `${e.guid}-other-${n + 1}`,
          title: `Other ${n + 1}`,
          description: 'Other details',
        }));
        return json({
          Event: [...others, { ...wire(e), description: e.description ?? '' }],
          Invitee: (e.invitees ?? []).map((i) => ({
            email: i.email,
            commonName: i.name ?? i.email,
            isOrganizer: i.organizer === true,
            isMe: i.me === true,
            inviteeStatus: i.status ?? 'NEEDS-ACTION',
          })),
        });
      }
      return { status: 404, body: '' };
    },
  };
}
