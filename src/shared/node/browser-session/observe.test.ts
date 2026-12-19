import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachBrowser, type AttachedBrowser, type Page } from './attach';
import {
  callInPage,
  ensureObserver,
  fetchBytesInPage,
  InPageCallTimeoutError,
  observeRequest,
  ObservedBodyUnchangeableError,
} from './observe';
import { startTestChromium, type TestChromium } from './testing/chromium';
import { startFixturePageServer, type FixturePageServer } from './testing/fixturePageServer';

const SECRET = 'fixture-secret-7c1d9e';
const PAGES = join(__dirname, 'testing', 'pages', 'observe');

/** The requests to `/api/hang` and `/bytes/hang`, and whether the page gave each up. */
const hangs: Array<{ path: string; closed: boolean }> = [];

/** A request that the server never answers: it ends only when the client closes it. */
function hang(path: string, closed: AbortSignal | undefined): Promise<undefined> {
  const seen = { path, closed: false };
  hangs.push(seen);
  return new Promise((resolve) => {
    const done = (): void => {
      seen.closed = true;
      resolve(undefined);
    };
    if (closed?.aborted) done();
    else closed?.addEventListener('abort', done, { once: true });
  });
}

/** The fixture API: it answers only a request that carries the page's own secret. */
function route(req: {
  path: string;
  method: string;
  headers: Record<string, unknown>;
  body: string;
  closed?: AbortSignal;
}) {
  const url = new URL(req.path, 'http://fixture.invalid');
  if (url.pathname === '/api/hang' || url.pathname === '/bytes/hang') return hang(url.pathname, req.closed);
  if (url.pathname === '/bytes/ok') return { status: 200, type: 'image/png', body: Buffer.from([1, 2, 3]) };
  if (url.pathname === '/api/list') {
    if (req.headers['x-token'] !== SECRET) return { status: 401, type: 'application/json', body: '{"ok":false}' };
    const items = [`item-${url.searchParams.get('page')}-a`, `item-${url.searchParams.get('page')}-b`];
    return {
      status: 200,
      type: 'application/json',
      body: JSON.stringify({ ok: true, page: url.searchParams.get('page'), items }),
    };
  }
  if (url.pathname === '/api/history' && req.method === 'POST') {
    const form = new URLSearchParams(req.body);
    if (form.get('token') !== SECRET)
      return { status: 200, type: 'application/json', body: '{"ok":false,"error":"invalid_auth"}' };
    return {
      status: 200,
      type: 'application/json',
      body: JSON.stringify({
        ok: true,
        channel: form.get('channel'),
        cursor: form.get('cursor') ?? null,
        routed: url.searchParams.get('_x_id'),
      }),
    };
  }
  if (url.pathname === '/api/echo') {
    if (req.headers['x-token'] !== SECRET) return { status: 401, type: 'application/json', body: '{"ok":false}' };
    if (url.searchParams.get('throttle') === '1')
      return { status: 429, type: 'application/json', headers: { 'retry-after': '7' }, body: '{"ok":false}' };
    return {
      status: 200,
      type: 'application/json',
      body: JSON.stringify({ ok: true, echo: req.headers['x-echo'] ?? null, body: req.body, method: req.method }),
    };
  }
  if (url.pathname === '/api/other') {
    // Another origin that takes the page's session header, as Google's APIs host does.
    const cors = {
      'access-control-allow-origin': String(req.headers.origin ?? '*'),
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'x-token',
    };
    if (req.method === 'OPTIONS') return { status: 204, headers: cors, body: '' };
    if (req.headers['x-token'] !== SECRET) return { status: 401, headers: cors, type: 'application/json', body: '{}' };
    const host = String(req.headers.host ?? '').split('.')[0];
    return { status: 200, headers: cors, type: 'application/json', body: JSON.stringify({ ok: true, host }) };
  }
  if (url.pathname === '/api/batch' && req.method === 'POST') {
    const form = new URLSearchParams(req.body);
    if (form.get('token') !== SECRET) return { status: 401, type: 'application/json', body: '{}' };
    const call = JSON.parse(form.get('f.req') ?? 'null') as [[[string, string]]];
    return {
      status: 200,
      type: 'application/json',
      body: JSON.stringify({ rpc: call[0][0][0], args: JSON.parse(call[0][0][1]) as unknown }),
    };
  }
  if (url.pathname === '/plain') return { status: 200, type: 'text/plain', body: 'plain text' };
  return undefined;
}

let server: FixturePageServer;
let chromium: TestChromium;
let profileDir: string;
let browser: AttachedBrowser;
beforeAll(async () => {
  server = await startFixturePageServer(PAGES, { route });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-observe-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

/** Everything Node logs during a test, to prove that no secret reaches a log. */
let logged: string[];
beforeEach(() => {
  logged = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : String(a))).join(' '));
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  expect(logged.join('\n')).not.toContain(SECRET);
});

async function openMail(): Promise<Page> {
  const { page } = await browser.newPage();
  await page.goto(`${server.origins('google').app.mail!}/`);
  return page;
}

describe.skipIf(process.platform === 'win32')('observe then reuse, on the test Chromium', () => {
  it('observes a fetch call and calls it again with a changed query, with the header kept in the page', async () => {
    const page = await openMail();
    const signal = new AbortController().signal;
    const observed = await observeRequest(
      page,
      { method: 'GET', path: '/api/list' },
      () => page.click('#load-fetch'),
      signal,
    );
    expect(observed.method).toBe('GET');
    expect(new URL(observed.url).searchParams.get('page')).toBe('1');
    expect(observed.headerNames).toContain('x-token');
    expect(JSON.stringify(observed)).not.toContain(SECRET);

    const response = await callInPage(page, observed, { query: { page: '2' } });
    expect(response.status).toBe(200);
    expect(response.json).toEqual({ ok: true, page: '2', items: ['item-2-a', 'item-2-b'] });
    expect(response.text).toBeNull();
    expect(JSON.stringify(response)).not.toContain(SECRET);
    await page.close();
  }, 30_000);

  it('sets a request header from Node, drops the body and keeps the page header in the page', async () => {
    const page = await openMail();
    const observed = await observeRequest(
      page,
      { method: 'GET', path: '/api/list' },
      () => page.click('#load-fetch'),
      new AbortController().signal,
    );
    const response = await callInPage(page, observed, {
      path: '/api/echo',
      method: 'POST',
      headers: { 'x-echo': 'payload%20one' },
      dropBody: true,
    });
    expect(response.json).toEqual({ ok: true, echo: 'payload%20one', body: '', method: 'POST' });
    expect(JSON.stringify(response)).not.toContain(SECRET);
    await page.close();
  }, 30_000);

  it('observes only a request with the named header, and calls it again on another origin', async () => {
    const page = await openMail();
    const signal = new AbortController().signal;
    await expect(
      observeRequest(
        page,
        { method: 'GET', path: '/api/list', withHeader: 'authorization', timeoutMs: 1_000 },
        () => page.click('#load-fetch'),
        signal,
      ),
    ).rejects.toThrow('not observed');
    const observed = await observeRequest(
      page,
      { method: 'GET', path: '/api/list', withHeader: 'X-Token' },
      () => page.click('#load-fetch'),
      signal,
    );
    const response = await callInPage(page, observed, {
      origin: server.origins('google').app.calendar!,
      path: '/api/other',
    });
    expect(response.json).toEqual({ ok: true, host: 'calendar' });
    expect(JSON.stringify(response)).not.toContain(SECRET);
    await page.close();
  }, 30_000);

  it('sets values in JSON that a JSON form field holds, in the page', async () => {
    const page = await openMail();
    const observed = await observeRequest(
      page,
      { method: 'POST', path: '/api/batch' },
      async () => {
        // The page's own call: `f.req` holds `[[[rpc, "<arguments as JSON>", null, "generic"]]]`.
        await page.evaluate(
          `fetch('/api/batch?rpcids=X', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ 'f.req': JSON.stringify([[['X', JSON.stringify([null, 1, 'keep']), null, 'generic']]]), token: ${JSON.stringify(SECRET)} }).toString() })`,
        );
      },
      new AbortController().signal,
    );
    const response = await callInPage(page, observed, {
      formJsonSet: { field: 'f.req', set: [{ path: [0, 0, 1, 0], value: 'page-2' }] },
    });
    expect(response.json).toEqual({ rpc: 'X', args: ['page-2', 1, 'keep'] });
    await expect(
      callInPage(page, observed, { formJsonSet: { field: 'token', set: [{ path: [0], value: 1 }] } }),
    ).rejects.toThrow('cannot take the change');
    await page.close();
  }, 30_000);

  it('gives the retry time of a throttle answer', async () => {
    const page = await openMail();
    const observed = await observeRequest(
      page,
      { method: 'GET', path: '/api/list' },
      () => page.click('#load-fetch'),
      new AbortController().signal,
    );
    const response = await callInPage(page, observed, { path: '/api/echo', query: { throttle: '1' } });
    expect(response.status).toBe(429);
    expect(response.retryAfterMs).toBe(7_000);
    await page.close();
  }, 30_000);

  it('observes an XMLHttpRequest call in the same way', async () => {
    const page = await openMail();
    const observed = await observeRequest(
      page,
      { path: '/api/list' },
      () => page.click('#load-xhr'),
      new AbortController().signal,
    );
    expect(observed.headerNames).toContain('x-token');
    const response = await callInPage(page, observed, { query: { page: '3', size: null } });
    expect(response.json).toMatchObject({ ok: true, page: '3' });
    expect(JSON.stringify(observed)).not.toContain(SECRET);
    await page.close();
  }, 30_000);

  it('reuses a form body that holds the token, with changed fields and the routing query kept', async () => {
    const page = await openMail();
    const observed = await observeRequest(
      page,
      { method: 'POST', path: '/api/history' },
      () => page.click('#load-form'),
      new AbortController().signal,
    );
    expect(JSON.stringify(observed)).not.toContain(SECRET);
    const response = await callInPage(page, observed, { form: { cursor: 'next-1', limit: null } });
    expect(response.json).toEqual({ ok: true, channel: 'C1', cursor: 'next-1', routed: 'abc' });
    await page.close();
  }, 30_000);

  it('sets values at index paths of an observed array body, in the page', async () => {
    const page = await openMail();
    const observed = await observeRequest(
      page,
      { method: 'POST', path: '/api/echo' },
      () => page.click('#load-array'),
      new AbortController().signal,
    );
    const response = await callInPage(page, observed, {
      jsonSet: [
        { path: [0, 3], value: 'is:muted' },
        { path: [0, 9], value: 2 },
        { path: [2, 1], value: 7 },
      ],
    });
    const echo = response.json as { body: string; method: string };
    expect(echo.method).toBe('POST');
    expect(JSON.parse(echo.body)).toEqual([[79, 51, null, 'is:muted', [0], 'view', 1, null, null, 2], null, [0, 7]]);
    // A path that does not reach into an array sends nothing.
    await expect(callInPage(page, observed, { jsonSet: [{ path: [1, 0], value: 1 }] })).rejects.toBeInstanceOf(
      ObservedBodyUnchangeableError,
    );
    await page.close();
  }, 30_000);

  it('gives the body as text when it is not JSON', async () => {
    const page = await openMail();
    const observed = await observeRequest(
      page,
      { path: '/api/list' },
      () => page.click('#load-fetch'),
      new AbortController().signal,
    );
    const response = await callInPage(page, observed, { path: '/plain' });
    expect(response).toEqual({ status: 200, json: null, text: 'plain text' });
    await page.close();
  }, 30_000);

  it('observes a call that a navigation makes', async () => {
    const page = await openMail();
    const observed = await observeRequest(
      page,
      { path: '/api/list' },
      async () => {
        await page.reload();
        await page.click('#load-fetch');
      },
      new AbortController().signal,
    );
    expect((await callInPage(page, observed, { query: { page: '4' } })).json).toMatchObject({ page: '4' });
    await page.close();
  }, 30_000);

  it('throws errors that hold no header value', async () => {
    const page = await openMail();
    const observed = await observeRequest(
      page,
      { path: '/api/list' },
      () => page.click('#load-fetch'),
      new AbortController().signal,
    );
    await page.reload();
    const stale = await callInPage(page, observed, {}).catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(Error);
    expect((stale as Error).message).toMatch(/no longer/);
    expect(`${(stale as Error).message}${(stale as Error).stack}`).not.toContain(SECRET);

    const controller = new AbortController();
    const waiting = observeRequest(page, { path: '/never' }, async () => undefined, controller.signal);
    controller.abort();
    const aborted = await waiting.catch((error: unknown) => error);
    expect(aborted).toMatchObject({ name: 'AbortError' });

    const timedOut = await observeRequest(
      page,
      { path: '/never', timeoutMs: 300 },
      async () => undefined,
      new AbortController().signal,
    ).catch((error: unknown) => error);
    expect((timedOut as Error).message).toMatch(/not observed/);
    expect(`${(timedOut as Error).message}${(timedOut as Error).stack}`).not.toContain(SECRET);
    await page.close();
  }, 30_000);

  it('records no header value where Node can read it through the page', async () => {
    const page = await openMail();
    await observeRequest(page, { path: '/api/list' }, () => page.click('#load-fetch'), new AbortController().signal);
    // The page store is not reachable as a plain property of the page's global object.
    const exposed = await page.evaluate(() =>
      JSON.stringify(
        Object.getOwnPropertyNames(globalThis).map((name) => {
          try {
            return JSON.stringify((globalThis as unknown as Record<string, unknown>)[name]) ?? '';
          } catch {
            return '';
          }
        }),
      ),
    );
    expect(exposed).not.toContain(SECRET);
    await page.close();
  }, 30_000);
});

describe.skipIf(process.platform === 'win32')('the time limit and the abort of an in-page call', () => {
  async function observed(page: Page) {
    return observeRequest(
      page,
      { method: 'GET', path: '/api/list' },
      () => page.click('#load-fetch'),
      new AbortController().signal,
    );
  }
  const last = () => hangs.at(-1);

  // Value: protects=a request that never completes ends at its time limit, so the account's page lease is not held until the worker's progress deadline, and the page aborts its own fetch so a late answer cannot act; fails_when=callInPage waits for ever, or leaves the page's fetch running; why_new=second review pass 2026-12-07 (in-page calls have no timeout); seam=none
  it('ends a call that never answers at its time limit, and the page aborts its own fetch', async () => {
    const page = await openMail();
    const request = await observed(page);
    const started = Date.now();
    await expect(callInPage(page, request, { path: '/api/hang' }, { timeoutMs: 300 })).rejects.toBeInstanceOf(
      InPageCallTimeoutError,
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(last()?.path).toBe('/api/hang');
    await expect.poll(() => last()?.closed, { timeout: 5_000 }).toBe(true);
    // The page stays usable: the next call answers.
    expect((await callInPage(page, request, { query: { page: '3' } })).status).toBe(200);
    await page.close();
  }, 30_000);

  // Value: protects=an abort of the run ends an in-page call at once and the page gives up its fetch; fails_when=callInPage ignores the run's abort signal; why_new=second review pass 2026-12-07; seam=none
  it('ends a call promptly at an abort, and the page aborts its own fetch', async () => {
    const page = await openMail();
    const request = await observed(page);
    const before = hangs.length;
    const controller = new AbortController();
    const call = callInPage(page, request, { path: '/api/hang' }, { signal: controller.signal });
    const outcome = call.catch((error: unknown) => error);
    await expect.poll(() => hangs.length, { timeout: 5_000 }).toBe(before + 1);
    const aborted = Date.now();
    controller.abort();
    expect(await outcome).toMatchObject({ name: 'AbortError' });
    expect(Date.now() - aborted).toBeLessThan(1_000);
    await expect.poll(() => last()?.closed, { timeout: 5_000 }).toBe(true);
    await page.close();
  }, 30_000);

  // Value: protects=the byte reads of Slack files and Drive thumbnails end at their time limit and abort their fetch in the page; fails_when=a byte read waits for ever; why_new=second review pass 2026-12-07; seam=none
  it('reads bytes in the page, and ends a byte read that never answers at its time limit', async () => {
    const page = await openMail();
    const origin = server.origins('google').app.mail!;
    const read = await fetchBytesInPage(page, `${origin}/bytes/ok`, {});
    expect(read).toMatchObject({ status: 200, type: 'image/png', url: `${origin}/bytes/ok` });
    expect(read?.bytes).toEqual(Buffer.from([1, 2, 3]));
    await expect(fetchBytesInPage(page, `${origin}/bytes/hang`, { timeoutMs: 300 })).rejects.toBeInstanceOf(
      InPageCallTimeoutError,
    );
    await expect.poll(() => last()?.closed, { timeout: 5_000 }).toBe(true);
    expect(last()?.path).toBe('/bytes/hang');
    await page.close();
  }, 30_000);
});

describe('the retention of the page store', () => {
  it('adds the retention script to a page once, however often the long-lived page is armed again', async () => {
    const page = { addInitScript: vi.fn(async () => undefined), evaluate: vi.fn(async () => undefined) };
    const retain = { method: 'GET', pathPattern: '^/api/properties$' };
    for (let pass = 0; pass < 3; pass++) await ensureObserver(page as unknown as Page, { retain });
    // 1 retention script and 1 observer script for the life of the page; each call still arms the current document.
    expect(page.addInitScript).toHaveBeenCalledTimes(2);
    expect(page.evaluate).toHaveBeenCalledTimes(6);
    // Another page gets its own scripts.
    const other = { addInitScript: vi.fn(async () => undefined), evaluate: vi.fn(async () => undefined) };
    await ensureObserver(other as unknown as Page, { retain });
    expect(other.addInitScript).toHaveBeenCalledTimes(2);
  });
});
