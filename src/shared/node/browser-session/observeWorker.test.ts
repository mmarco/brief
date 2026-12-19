import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachBrowser, type AttachedBrowser, type Page } from './attach';
import {
  armWorkerObserver,
  callInWorker,
  callInWorkerWithRetry,
  disarmWorkerObserver,
  observeWorkerRequest,
  WORKER_MARKER,
  WorkerCallRefusedError,
  WorkerGoneError,
  WorkerObserveTimeoutError,
  WorkerRequestNotObservableError,
  workerArming,
  workerStats,
  type ObservedWorkerRequest,
} from './observeWorker';
import { startTestChromium, type TestChromium } from './testing/chromium';
import { startFixturePageServer, type FixturePageServer } from './testing/fixturePageServer';

/** The worker's own header value and the session cookie. Neither may reach Node. */
const SECRET = 'worker-secret-4b8e1f';
const COOKIE = 'cookie-secret-91d2c7';
const PAGES = join(__dirname, 'testing', 'pages', 'observe-worker');
const INDEX = join(PAGES, 'microsoft', 'teams', 'index.html');
const HISTORY = /^\/api\/chatsvc\/[a-z]+\/v1\/users\/ME\/conversations\/([^/]+)\/messages$/;

/** What the fixture service saw of each history request: whether it carried the worker's header and the cookie. */
let seen: Array<{ conversation: string; method: string; auth: boolean; cookie: boolean }> = [];

function route(req: { path: string; method: string; headers: Record<string, unknown> }) {
  const url = new URL(req.path, 'http://fixture.invalid');
  if (url.pathname === '/' || url.pathname === '/index.html') {
    const tt = url.searchParams.get('variant') === 'trusted-types';
    // A strict policy: no inline script and no eval in the page; workers from the origin and from blobs only.
    const csp = [
      "default-src 'self'",
      "script-src 'self'",
      "worker-src 'self' blob:",
      ...(tt ? ["require-trusted-types-for 'script'", 'trusted-types teams'] : []),
    ].join('; ');
    return {
      status: 200,
      type: 'text/html; charset=utf-8',
      headers: { 'content-security-policy': csp, 'set-cookie': `sess=${COOKIE}; HttpOnly; Path=/` },
      body: readFileSync(INDEX),
    };
  }
  const m = HISTORY.exec(url.pathname);
  if (!m) return undefined;
  const cors = {
    'access-control-allow-origin': String(req.headers.origin ?? '*'),
    'access-control-allow-headers': 'authorization',
  };
  if (req.method === 'OPTIONS') return { status: 204, headers: cors, body: '' };
  const auth = req.headers.authorization === `Bearer ${SECRET}`;
  const cookie = String(req.headers.cookie ?? '').includes(`sess=${COOKIE}`);
  const conversation = decodeURIComponent(m[1]!);
  seen.push({ conversation, method: req.method, auth, cookie });
  if (!auth || !cookie) return { status: 401, headers: cors, type: 'application/json', body: '{"ok":false}' };
  return {
    status: 200,
    headers: cors,
    type: 'application/json',
    body: JSON.stringify({
      ok: true,
      conversation,
      pageSize: url.searchParams.get('pageSize'),
      startTime: url.searchParams.get('startTime'),
    }),
  };
}

let server: FixturePageServer;
let chromium: TestChromium;
let profileDir: string;
let browser: AttachedBrowser;
let teams: string;
let other: string;
beforeAll(async () => {
  server = await startFixturePageServer(PAGES, { route });
  teams = server.origins('microsoft').app.teams!;
  other = server.origins('microsoft').app.mail!;
  profileDir = mkdtempSync(join(tmpdir(), 'brief-observe-worker-'));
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
  seen = [];
  logged = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : String(a))).join(' '));
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  expect(logged.join('\n')).not.toContain(SECRET);
  expect(logged.join('\n')).not.toContain(COOKIE);
});

/** A page of the variant with the observer armed before the client loads. */
async function open(variant: string, o: { bootstrap?: boolean; query?: string } = {}): Promise<Page> {
  const { page } = await browser.newPage();
  await armWorkerObserver(page, { origin: teams, ...(o.bootstrap === undefined ? {} : { bootstrap: o.bootstrap }) });
  await page.goto(`${teams}/?variant=${variant}${o.query ?? ''}`);
  return page;
}

async function close(page: Page): Promise<void> {
  await disarmWorkerObserver(page);
  await page.close();
}

const signal = (): AbortSignal => new AbortController().signal;
const MESSAGES = { method: 'GET', urlIncludes: '/messages', timeoutMs: 10_000 } as const;
const OTHER_CONVERSATION = '/api/chatsvc/emea/v1/users/ME/conversations/19%3Aother%40thread.v2/messages';

/** Whatever could hold a secret: the value, its JSON, an error's message and stack. */
function text(value: unknown): string {
  if (value instanceof Error) return `${value.name} ${value.message} ${value.stack ?? ''}`;
  return JSON.stringify(value) ?? String(value);
}

/** The service worker container of a page; the Node program has no DOM types for it. Type-only: no runtime name. */
interface SwNavigator {
  serviceWorker: {
    ready: Promise<unknown>;
    controller: unknown;
    getRegistrations(): Promise<Array<{ unregister(): Promise<boolean> }>>;
  };
}

function asWorker(observed: Awaited<ReturnType<typeof observeWorkerRequest>>): ObservedWorkerRequest {
  if (observed.context !== 'dedicated-worker') throw new Error('expected a worker observation');
  return observed;
}

describe.skipIf(process.platform === 'win32')('observe then reuse in a dedicated worker, on the test Chromium', () => {
  it('observes a classic worker that keeps its own fetch, and repeats the request in that worker', async () => {
    const page = await open('saved');
    const observed = asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal()));
    expect(observed.method).toBe('GET');
    expect(observed.worker.armedAtStart).toBe(true);
    expect(observed.worker.requestsBeforeArm).toBe(0);
    expect(observed.worker.url).toBe(`${teams}/v2/worker/history.js?mode=saved`);
    expect([...new URL(observed.url).searchParams.keys()].sort()).toEqual(['pageSize', 'startTime', 'view']);
    expect(observed.headerNames).toContain('authorization');

    const response = await callInWorker(page, observed, {
      path: OTHER_CONVERSATION,
      query: { pageSize: '50', startTime: null },
    });
    expect(response.status).toBe(200);
    expect(response.json).toEqual({ ok: true, conversation: '19:other@thread.v2', pageSize: '50', startTime: null });
    // The repeat carried the worker's own header and the session cookie, and neither came back.
    expect(seen.at(-1)).toEqual({ conversation: '19:other@thread.v2', method: 'GET', auth: true, cookie: true });
    for (const value of [observed, response]) {
      expect(text(value)).not.toContain(SECRET);
      expect(text(value)).not.toContain(COOKIE);
    }
    // The bootstrap answered from the route: the marked address never reached the service.
    expect(server.requests().some((r) => r.path.includes(WORKER_MARKER))).toBe(false);
    expect(workerStats(page)).toMatchObject({ started: 1, armedAtStart: 1, armedLate: 0, notArmed: 0 });
    await close(page);
  }, 30_000);

  it('observes a module worker that keeps its own fetch before the module runs', async () => {
    const page = await open('module');
    const observed = asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal()));
    expect(observed.worker.armedAtStart).toBe(true);
    expect(observed.worker.url).toBe(`${teams}/v2/worker/history-module.js`);
    const response = await callInWorker(page, observed, { query: { pageSize: '7' } });
    expect(response.json).toMatchObject({ ok: true, conversation: '19:observed@thread.v2', pageSize: '7' });
    await close(page);
  }, 30_000);

  it('observes an XMLHttpRequest of a worker', async () => {
    const page = await open('xhr');
    const observed = asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal()));
    expect(observed.headerNames).toContain('authorization');
    const response = await callInWorker(page, observed, { query: { pageSize: '3' } });
    expect(response.json).toMatchObject({ ok: true, pageSize: '3' });
    await close(page);
  }, 30_000);

  it('installs the observer late in a blob worker and says so', async () => {
    const page = await open('blob');
    const observed = asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal()));
    expect(observed.worker.armedAtStart).toBe(false);
    expect(observed.worker.url.startsWith(`blob:${teams}/`)).toBe(true);
    const response = await callInWorker(page, observed, { query: { pageSize: '9' } });
    expect(response.json).toMatchObject({ ok: true, pageSize: '9' });
    expect(workerStats(page)).toMatchObject({ started: 1, armedAtStart: 0, armedLate: 1 });
    await close(page);
  }, 30_000);

  it('keeps the client working when Trusted Types refuse the marked address, and installs the observer late', async () => {
    const page = await open('trusted-types');
    const observed = asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal()));
    expect(observed.worker.armedAtStart).toBe(false);
    expect(observed.worker.url).toBe(`${teams}/v2/worker/history.js?mode=global`);
    const response = await callInWorker(page, observed, { query: { pageSize: '4' } });
    expect(response.json).toMatchObject({ ok: true, pageSize: '4' });
    await close(page);
  }, 30_000);

  it('stops with a named error, not a time-out, when the browser sent a request that no observer saw', async () => {
    // No bootstrap: the observer comes late, and the worker sends with the fetch it kept before.
    const page = await open('saved', { bootstrap: false });
    const started = Date.now();
    const error = await observeWorkerRequest(
      page,
      { ...MESSAGES, timeoutMs: 20_000 },
      () => page.click('#start'),
      signal(),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkerRequestNotObservableError);
    expect((error as WorkerRequestNotObservableError).code).toBe('worker-request-not-observable');
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(text(error)).not.toContain(SECRET);
    await close(page);
  }, 30_000);

  it('gives a named time-out when no request came at all', async () => {
    const page = await open('classic');
    const error = await observeWorkerRequest(page, { ...MESSAGES, timeoutMs: 1_000 }, async () => {}, signal()).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(WorkerObserveTimeoutError);
    expect((error as WorkerObserveTimeoutError).code).toBe('worker-observe-timeout');
    await close(page);
  }, 30_000);

  it('refuses a worker that ended, and observes again in a new worker, never in the page', async () => {
    const page = await open('ending');
    const first = asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal()));
    await expect.poll(() => page.workers().length, { timeout: 5_000 }).toBe(0);
    await expect(callInWorker(page, first, { query: { pageSize: '5' } })).rejects.toBeInstanceOf(WorkerGoneError);

    const reobserve = vi.fn(async () =>
      asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal())),
    );
    const before = seen.length;
    const result = await callInWorkerWithRetry(page, first, { query: { pageSize: '5' } }, { reobserve });
    expect(reobserve).toHaveBeenCalledTimes(1);
    expect(result.retries).toBe(1);
    expect(result.observed.worker.id).not.toBe(first.worker.id);
    expect(result.response.json).toMatchObject({ ok: true, pageSize: '5' });
    // The client's own request and the repeat, both with the worker's header: nothing came from the page.
    expect(seen.slice(before).every((s) => s.auth)).toBe(true);
    await close(page);
  }, 30_000);

  it('gives up with the named error after the bounded observations again', async () => {
    const page = await open('always-ending');
    const first = asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal()));
    let calls = 0;
    const reobserve = async (): Promise<ObservedWorkerRequest> => {
      calls++;
      const next = asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal()));
      await expect.poll(() => page.workers().length, { timeout: 5_000 }).toBe(0);
      return next;
    };
    await expect.poll(() => page.workers().length, { timeout: 5_000 }).toBe(0);
    await expect(
      callInWorkerWithRetry(page, first, { query: { pageSize: '6' } }, { reobserve, retries: 2 }),
    ).rejects.toBeInstanceOf(WorkerGoneError);
    expect(calls).toBe(2);
    expect(seen.filter((s) => !s.auth)).toEqual([]);
    await close(page);
  }, 60_000);

  it('refuses a change of origin, method, header or body, and a request observed on another origin', async () => {
    const page = await open('cross', { query: `&other=${encodeURIComponent(other)}` });
    const cross = asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal()));
    expect(new URL(cross.url).origin).toBe(other);
    const before = seen.length;
    await expect(callInWorker(page, cross, { query: { pageSize: '1' } })).rejects.toMatchObject({
      code: 'worker-call-refused',
      reason: 'origin',
    });
    await page.goto(`${teams}/?variant=classic`);
    const observed = asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal()));
    const after = seen.length;
    for (const [change, reason] of [
      [{ origin: other }, 'change'],
      [{ method: 'POST' }, 'change'],
      [{ headers: { 'x-extra': '1' } }, 'change'],
      [{ json: { a: 1 } }, 'change'],
      [{ path: '//evil.invalid/api' }, 'change'],
    ] as const) {
      const error = await callInWorker(page, observed, change as never).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(WorkerCallRefusedError);
      expect(error).toMatchObject({ reason });
    }
    // Nothing reached the service for the refused calls.
    expect(seen.length).toBe(after);
    expect(before).toBeLessThanOrEqual(after);
    await close(page);
  }, 30_000);

  it('refuses to repeat a request that is not a GET', async () => {
    const page = await open('post');
    const observed = asWorker(
      await observeWorkerRequest(page, { ...MESSAGES, method: 'POST' }, () => page.click('#start'), signal()),
    );
    expect(observed.method).toBe('POST');
    const count = seen.length;
    await expect(callInWorker(page, observed, {})).rejects.toMatchObject({
      code: 'worker-call-refused',
      reason: 'method',
    });
    expect(seen.length).toBe(count);
    await close(page);
  }, 30_000);

  it('keeps every header value and cookie in the worker: the page and the store API show none', async () => {
    const page = await open('saved');
    const observed = asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal()));
    // The page has no reference to the worker's store.
    const pageView = await page.evaluate(() =>
      JSON.stringify(Object.getOwnPropertyNames(globalThis).filter((name) => name.startsWith('__brief'))),
    );
    expect(pageView).not.toContain('__briefWorkerObserve');
    // The worker's own code reaches only the store's functions, and they return no value of a header.
    const worker = page.workers()[0]!;
    const workerView = await worker.evaluate(() => {
      const store = (globalThis as unknown as Record<string, Record<string, (...a: unknown[]) => unknown>>)
        .__briefWorkerObserve!;
      return JSON.stringify({
        keys: Object.keys(store),
        json: JSON.stringify(store),
        take: store.take!({ method: 'GET' }, {}),
      });
    });
    expect(workerView).not.toContain(SECRET);
    expect(workerView).not.toContain(COOKIE);
    const failed = await callInWorker(page, { ...observed, id: 'stale:1' }, {}).catch((e: unknown) => e);
    expect(text(failed)).not.toContain(SECRET);
    await close(page);
  }, 30_000);

  it('arms a nested worker before its script runs: a worker that starts a worker that fetches', async () => {
    // The nested worker keeps its own reference to `fetch`: only an observer that came first sees its request.
    const page = await open('nested-saved');
    const observed = asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal()));
    expect(observed.worker.armedAtStart).toBe(true);
    expect(observed.worker.url).toBe(`${teams}/v2/worker/history.js?mode=saved`);
    const response = await callInWorker(page, observed, { query: { pageSize: '8' } });
    expect(response.json).toMatchObject({ ok: true, pageSize: '8' });
    expect(seen.at(-1)).toMatchObject({ auth: true, cookie: true });
    expect(workerStats(page)).toMatchObject({ started: 2, armedAtStart: 2, armedLate: 0, notArmed: 0 });
    const arming = await workerArming(page);
    expect(arming?.notArmedAtStart).toEqual({});
    expect(arming?.createdBy).toEqual({ page: 1, subframe: 0, worker: 1, unrecorded: 0 });
    expect(server.requests().some((r) => r.path.includes(WORKER_MARKER))).toBe(false);
    await close(page);
  }, 30_000);

  it('arms a worker that a same-origin subframe starts, and names the subframe as its creator', async () => {
    const page = await open('subframe');
    const observed = asWorker(await observeWorkerRequest(page, MESSAGES, () => page.click('#start'), signal()));
    expect(observed.worker.armedAtStart).toBe(true);
    expect((await workerArming(page))?.createdBy).toEqual({ page: 0, subframe: 1, worker: 0, unrecorded: 0 });
    await close(page);
  }, 30_000);

  it('says why a worker was not armed at start: Trusted Types, a blob worker, a service worker that answered', async () => {
    const tt = await open('trusted-types');
    await observeWorkerRequest(tt, MESSAGES, () => tt.click('#start'), signal());
    expect((await workerArming(tt))?.notArmedAtStart).toEqual({ 'trusted-types-refused': 1 });
    await close(tt);

    const blob = await open('blob');
    await observeWorkerRequest(blob, MESSAGES, () => blob.click('#start'), signal());
    expect((await workerArming(blob))?.notArmedAtStart).toEqual({ blob: 1 });
    await close(blob);

    // The client's service worker answers its worker script, so the route never sees the marked address.
    const sw = await open('service-worker');
    try {
      await sw.evaluate(() => (navigator as unknown as SwNavigator).serviceWorker.ready.then(() => undefined));
      await sw.reload();
      await expect
        .poll(() => sw.evaluate(() => !!(navigator as unknown as SwNavigator).serviceWorker.controller))
        .toBe(true);
      const observed = asWorker(await observeWorkerRequest(sw, MESSAGES, () => sw.click('#start'), signal()));
      expect(observed.worker.armedAtStart).toBe(false);
      const arming = await workerArming(sw);
      expect(arming?.notArmedAtStart).toEqual({ 'route-not-answered': 1 });
      expect(arming?.createdBy).toEqual({ page: 1, subframe: 0, worker: 0, unrecorded: 0 });
    } finally {
      await sw.evaluate(async () => {
        const registrations = await (navigator as unknown as SwNavigator).serviceWorker.getRegistrations();
        for (const registration of registrations) await registration.unregister();
      });
      await close(sw);
    }
  }, 60_000);

  it('measures whether a late observer sees the requests of its worker', async () => {
    // A worker that keeps its own `fetch`: the late observer records nothing, and the worker's timeline has 1 request.
    const saved = await open('saved', { bootstrap: false });
    await saved.click('#start');
    await expect
      .poll(async () => (await workerArming(saved))?.observers.late, { timeout: 10_000 })
      .toEqual({ workers: 1, read: 1, withRecords: 0, recorded: 0, unrecorded: 1, timelineFull: 0 });
    await close(saved);

    // A worker that looks `fetch` up when it sends: the late observer records the request. Brief's own repeat is not
    // counted as a request that the observer missed.
    const global = await open('classic', { bootstrap: false });
    const observed = asWorker(await observeWorkerRequest(global, MESSAGES, () => global.click('#start'), signal()));
    expect(observed.worker.armedAtStart).toBe(false);
    await callInWorker(global, observed, { query: { pageSize: '2' } });
    await expect
      .poll(async () => (await workerArming(global))?.observers.late, { timeout: 10_000 })
      .toEqual({ workers: 1, read: 1, withRecords: 1, recorded: 1, unrecorded: 0, timelineFull: 0 });
    expect((await workerArming(global))?.observers.atStart).toMatchObject({ workers: 0 });
    await close(global);
  }, 60_000);

  it('can also observe a request that the page itself sent, for a client that sends from the page', async () => {
    const page = await open('classic');
    const observed = await observeWorkerRequest(page, MESSAGES, () => page.click('#page-fetch'), signal(), {
      page: true,
    });
    expect(observed.context).toBe('page');
    expect(text(observed)).not.toContain(SECRET);
    await close(page);
  }, 30_000);
});
