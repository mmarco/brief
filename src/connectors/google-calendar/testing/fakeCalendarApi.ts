/**
 * TEST-ONLY fake of the four Calendar API reads, for unit tests. Google
 * Calendar has no dev or e2e fixture (user decision, design decision 9): no
 * production module may import this file, and a unit test enforces it.
 *
 * Behaviour copied from the 2026-09-19 read-only probe
 * (docs/validation/google-calendar-source-storage.md): `timeMin`/`timeMax`
 * select by overlap, `updatedMin` combines with them and returns cancelled
 * entries, a too-old `updatedMin` answers 410 `updatedMinTooLongAgo`, a
 * rejected page token answers 400 `invalid`, and every reply carries a `Date`
 * header. Tests expand recurring series themselves, as Google does for
 * `singleEvents=true`.
 */
import type { GcalCalendarEntry, GcalEvent } from '../source-mapper';

export interface FakeCalendarApiOptions {
  account: string;
  calendars: GcalCalendarEntry[];
  /** Events per calendar id, as Google stores them now. Tests mutate these between runs. */
  events: Map<string, GcalEvent[]>;
  masters?: Map<string, { recurrence: string[]; updated?: string }>;
  now: () => number;
  /** How far back `updatedMin` may reach before 410; the probe saw a limit between 25 and 40 days. */
  updatedMinLimitMs?: number;
  /** Caps every page below the client's own page size, to force paging in tests. */
  pageSize?: number;
  /** Per-request override: return a reply to replace the normal answer. */
  intercept?: (url: URL) => { status: number; body?: unknown } | undefined;
}
export interface FakeCalendarApi {
  fetchImpl: typeof fetch;
  calls: URL[];
}

function eventBounds(e: GcalEvent): [number, number] {
  const at = (t: GcalEvent['start']) => Date.parse(t?.dateTime ?? `${t?.date}T00:00:00Z`);
  const start = at(e.start);
  const end = e.end ? at(e.end) : start;
  return [start, Math.max(end, start + 1)];
}

export function fakeCalendarApi(opts: FakeCalendarApiOptions): FakeCalendarApi {
  const calls: URL[] = [];
  const limit = opts.updatedMinLimitMs ?? 30 * 86_400_000;
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', date: new Date(opts.now()).toUTCString() },
    });
  const error = (status: number, reason: string) =>
    json(status, { error: { code: status, errors: [{ reason, domain: 'global' }] } });
  const page = <T>(items: T[], url: URL, key: string) => {
    const max = Math.min(Number(url.searchParams.get('maxResults') ?? 250), opts.pageSize ?? Infinity);
    const token = url.searchParams.get('pageToken');
    let offset = 0;
    if (token !== null) {
      const m = /^fake:(\d+):(.*)$/.exec(token);
      if (!m || m[2] !== key) return error(400, 'invalid');
      offset = Number(m[1]);
    }
    const slice = items.slice(offset, offset + max);
    const next = offset + max < items.length ? `fake:${offset + max}:${key}` : undefined;
    return json(200, { items: slice, ...(next ? { nextPageToken: next } : {}) });
  };
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push(url);
    const override = opts.intercept?.(url);
    if (override) return json(override.status, override.body ?? {});
    const path = decodeURIComponent(url.pathname.replace(/^\/calendar\/v3/, ''));
    if (path === '/users/me/calendarList') return page(opts.calendars, url, 'list');
    if (path === '/calendars/primary') return json(200, { id: opts.account });
    const events = /^\/calendars\/([^/]+)\/events$/.exec(url.pathname.replace(/^\/calendar\/v3/, ''));
    if (events) {
      const calendarId = decodeURIComponent(events[1]!);
      const stored = opts.events.get(calendarId);
      if (!stored) return error(404, 'notFound');
      const min = Date.parse(url.searchParams.get('timeMin') ?? '1970-01-01T00:00:00Z');
      const max = Date.parse(url.searchParams.get('timeMax') ?? '2999-01-01T00:00:00Z');
      const updatedMin = url.searchParams.get('updatedMin');
      if (updatedMin !== null && Date.parse(updatedMin) < opts.now() - limit) return error(410, 'updatedMinTooLongAgo');
      const items = stored.filter((e) => {
        const [start, end] = eventBounds(e);
        if (!(end > min && start < max)) return false;
        return updatedMin === null || Date.parse(e.updated ?? '1970-01-01T00:00:00Z') >= Date.parse(updatedMin);
      });
      return page(
        items,
        url,
        `${calendarId}|${url.searchParams.get('timeMin')}|${url.searchParams.get('timeMax')}|${updatedMin ?? ''}`,
      );
    }
    const master = /^\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(url.pathname.replace(/^\/calendar\/v3/, ''));
    if (master) {
      const id = decodeURIComponent(master[2]!);
      const m = opts.masters?.get(id);
      return m
        ? json(200, { id, recurrence: m.recurrence, ...(m.updated ? { updated: m.updated } : {}) })
        : error(404, 'notFound');
    }
    return error(404, 'notFound');
  }) as typeof fetch;
  return { fetchImpl, calls };
}
