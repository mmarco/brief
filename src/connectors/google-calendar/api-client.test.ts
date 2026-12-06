import { describe, expect, it } from 'vitest';
import { GoogleCalendarClient, MAX_ATTEMPTS } from './api-client';
import { GoogleCalendarError } from './errors';
import { GmailAuthRevokedError, type GmailTokens } from '../gmail/auth';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
interface Call {
  url: string;
  method: string;
  auth: string | null;
}
type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | Error;
function harness(replies: Reply[], tokenReplies: Array<{ status: number; body: unknown }> = []) {
  const calls: Call[] = [];
  const tokenCalls: string[] = [];
  const logs: string[] = [];
  const waits: number[] = [];
  const refreshed: GmailTokens[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === TOKEN_URL) {
      tokenCalls.push(String(init?.body));
      const r = tokenReplies.shift() ?? { status: 200, body: { access_token: 'at-new', expires_in: 3600 } };
      return new Response(JSON.stringify(r.body), { status: r.status });
    }
    calls.push({ url, method: init?.method ?? 'GET', auth: new Headers(init?.headers).get('authorization') });
    const r = replies.shift() ?? { status: 500 };
    if (r instanceof Error) throw r;
    return new Response(r.body === undefined ? '' : JSON.stringify(r.body), {
      status: r.status,
      headers: r.headers ?? {},
    });
  }) as typeof fetch;
  const client = (signal?: AbortSignal) =>
    new GoogleCalendarClient({
      credentials: { clientId: 'c', clientSecret: 's' },
      tokens: {
        accessToken: 'at-old',
        refreshToken: 'rt',
        expiresAtMs: 9e15,
        refreshTokenExpiresAtMs: null,
        scope: 'x',
      },
      fetchImpl,
      now: () => 0,
      sleep: async (ms) => {
        waits.push(ms);
      },
      log: (l) => logs.push(l),
      onTokens: (t) => refreshed.push(t),
      ...(signal ? { signal } : {}),
    });
  return { calls, tokenCalls, logs, waits, refreshed, client };
}
const err = (reason: string, status = 403) => ({ status, body: { error: { code: status, errors: [{ reason }] } } });

describe('GoogleCalendarClient', () => {
  it('sends only GET requests on the four fixed paths with their allowed query keys', async () => {
    const h = harness([
      {
        status: 200,
        body: { items: [{ id: 'cal/1#x', accessRole: 'owner' }], nextPageToken: 'p2' },
        headers: { date: 'Sat, 19 Sep 2026 10:00:00 GMT' },
      },
      { status: 200, body: { id: 'me@example.com' } },
      { status: 200, body: { items: [] } },
      { status: 200, body: { id: 's1', recurrence: ['RRULE:FREQ=DAILY'] } },
    ]);
    const c = h.client();
    const list = await c.listCalendars();
    expect(list).toEqual({
      items: [{ id: 'cal/1#x', accessRole: 'owner' }],
      nextPageToken: 'p2',
      serverTime: Date.UTC(2026, 8, 19, 10),
    });
    expect(await c.primaryCalendar()).toEqual({ id: 'me@example.com' });
    await c.listEvents('cal/1#x', { timeMin: 0, timeMax: 1000, updatedMin: 500, pageToken: 'p' });
    await c.getSeries('cal/1#x', 's1');
    expect(h.calls.every((call) => call.method === 'GET' && call.auth === 'Bearer at-old')).toBe(true);
    const urls = h.calls.map((call) => new URL(call.url));
    expect(urls.map((u) => u.pathname)).toEqual([
      '/calendar/v3/users/me/calendarList',
      '/calendar/v3/calendars/primary',
      '/calendar/v3/calendars/cal%2F1%23x/events',
      '/calendar/v3/calendars/cal%2F1%23x/events/s1',
    ]);
    expect(Object.fromEntries(urls[2]!.searchParams)).toEqual({
      singleEvents: 'true',
      showDeleted: 'true',
      timeMin: '1970-01-01T00:00:00.000Z',
      timeMax: '1970-01-01T00:00:01.000Z',
      updatedMin: '1970-01-01T00:00:00.500Z',
      maxResults: '500',
      pageToken: 'p',
    });
    expect(() => GoogleCalendarClient.url('primaryCalendar', {}, { showDeleted: 'true' })).toThrow(/not allowed/);
    expect(() => GoogleCalendarClient.url('listEvents', {}, {})).toThrow(/missing calendarId/);
  });

  it('retries rate limits and server errors with bounded backoff, honoring Retry-After, then fails visibly', async () => {
    const ok = harness([
      { status: 429, headers: { 'retry-after': '120' } },
      err('userRateLimitExceeded'),
      { status: 503 },
      { status: 200, body: { id: 'me' } },
    ]);
    expect(await ok.client().primaryCalendar()).toEqual({ id: 'me' });
    expect(ok.waits).toEqual([30_000, 2_000, 4_000]);
    const limited = harness(Array.from({ length: MAX_ATTEMPTS }, () => ({ status: 429 })));
    await expect(limited.client().primaryCalendar()).rejects.toMatchObject({ code: 'google-calendar-rate-limited' });
    expect(limited.calls).toHaveLength(MAX_ATTEMPTS);
    const down = harness(Array.from({ length: MAX_ATTEMPTS }, () => new TypeError('fetch failed')));
    await expect(down.client().primaryCalendar()).rejects.toMatchObject({ code: 'google-calendar-unavailable' });
  });

  it('refreshes once on 401 and retries, and treats invalid_grant or a second 401 as revoked', async () => {
    const h = harness([{ status: 401 }, { status: 200, body: { id: 'me' } }]);
    expect(await h.client().primaryCalendar()).toEqual({ id: 'me' });
    expect(h.calls.map((c) => c.auth)).toEqual(['Bearer at-old', 'Bearer at-new']);
    expect(h.refreshed.map((t) => t.accessToken)).toEqual(['at-new']);
    const revoked = harness([{ status: 401 }], [{ status: 400, body: { error: 'invalid_grant' } }]);
    await expect(revoked.client().primaryCalendar()).rejects.toBeInstanceOf(GmailAuthRevokedError);
    const twice = harness([{ status: 401 }, { status: 401 }]);
    await expect(twice.client().primaryCalendar()).rejects.toBeInstanceOf(GmailAuthRevokedError);
  });

  it('maps access, calendar, expiry and page-token failures to specific codes', async () => {
    const cases: Array<[Reply, string, 'primary' | 'events' | 'page']> = [
      [err('accessNotConfigured'), 'google-calendar-api-disabled', 'primary'],
      [
        { status: 403, body: { error: { status: 'PERMISSION_DENIED', details: [{ reason: 'SERVICE_DISABLED' }] } } },
        'google-calendar-api-disabled',
        'events',
      ],
      [err('insufficientPermissions'), 'google-calendar-permission-denied', 'primary'],
      [{ status: 404 }, 'google-calendar-calendar-unavailable', 'events'],
      [err('forbidden'), 'google-calendar-calendar-unavailable', 'events'],
      [err('forbidden'), 'google-calendar-permission-denied', 'primary'],
      [
        { status: 410, body: { error: { errors: [{ reason: 'updatedMinTooLongAgo' }] } } },
        'google-calendar-sync-expired',
        'events',
      ],
      [{ status: 400 }, 'google-calendar-bad-page-token', 'page'],
      [{ status: 400 }, 'google-calendar-invalid-response', 'events'],
      [{ status: 200, body: { items: 'nope' } }, 'google-calendar-invalid-response', 'events'],
      [
        { status: 200, body: { items: [{ id: 'x', summary: 3, start: { date: '2026-01-01' } }] } },
        'google-calendar-invalid-response',
        'events',
      ],
    ];
    for (const [reply, code, op] of cases) {
      const c = harness([reply]).client();
      const call =
        op === 'primary'
          ? c.primaryCalendar()
          : c.listEvents('cal', { timeMin: 0, timeMax: 1, ...(op === 'page' ? { pageToken: 'p' } : {}) });
      await expect(call, code).rejects.toSatisfy((e: unknown) => e instanceof GoogleCalendarError && e.code === code);
    }
  });

  it('stops at once when the operation is cancelled', async () => {
    const abort = new AbortController();
    abort.abort();
    const h = harness([{ status: 200, body: { id: 'me' } }]);
    await expect(h.client(abort.signal).primaryCalendar()).rejects.toThrow();
    expect(h.calls).toHaveLength(0);
  });

  it('aborts a request in flight when the operation is cancelled', async () => {
    const abort = new AbortController();
    let sent = 0;
    const hanging = (async (_input: string | URL | Request, init?: RequestInit) => {
      sent++;
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true }),
      );
    }) as typeof fetch;
    const c = new GoogleCalendarClient({
      credentials: { clientId: 'c', clientSecret: 's' },
      fetchImpl: hanging,
      signal: abort.signal,
      tokens: { accessToken: 'a', refreshToken: 'r', expiresAtMs: 9e15, refreshTokenExpiresAtMs: null, scope: 'x' },
    });
    const pending = c.primaryCalendar();
    await new Promise((r) => setTimeout(r, 0));
    abort.abort();
    await expect(pending).rejects.toThrow();
    expect(sent).toBe(1);
  });

  it('logs operations and statuses only, never tokens', async () => {
    const h = harness([{ status: 401 }, { status: 503 }, { status: 200, body: { id: 'me@example.com' } }]);
    await h.client().primaryCalendar();
    const text = h.logs.join('\n');
    expect(text).toContain('primaryCalendar HTTP 503');
    for (const secret of ['at-old', 'at-new', 'rt', 'me@example.com']) expect(text).not.toContain(secret);
  });
});
