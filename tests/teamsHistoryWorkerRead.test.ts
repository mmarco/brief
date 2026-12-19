// import-full-teams-history: the history diagnosis observes a chat-service lookup that a dedicated worker of the Teams
// client sends, and repeats it in that worker as a messages read. Loopback fixture pages and the test Chromium only.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CHAT_SERVICE_MATCH,
  clearTeamsClientStores,
  COLD_STORAGE_TYPES,
  guardHistoryRead,
  HISTORY_QUERY,
  historyRequestChange,
  PAGE_CHAT_SERVICE_MATCH,
} from '../scripts/lib/browserSessionCheck/teamsHistoryDiagnose';
import { attachBrowser, type AttachedBrowser, type Page } from '../src/shared/node/browser-session/attach';
import { callInPage, ensureObserver, observedStatus, observeRequest } from '../src/shared/node/browser-session/observe';
import {
  armWorkerObserver,
  callInWorker,
  disarmWorkerObserver,
  observeWorkerRequest,
  WorkerObserveTimeoutError,
  type ObservedClientRequest,
  type ObservedWorkerRequest,
} from '../src/shared/node/browser-session/observeWorker';
import { startTestChromium, type TestChromium } from '../src/shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../src/shared/node/browser-session/testing/fixturePageServer';

/** The worker's own header value and the session cookie of the fixture client. */
const SECRET = 'worker-secret-4b8e1f';
const COOKIE = 'cookie-secret-91d2c7';
const PAGES = join(__dirname, '..', 'src', 'shared', 'node', 'browser-session', 'testing', 'pages', 'observe-worker');
const INDEX = join(PAGES, 'microsoft', 'teams', 'index.html');
const API = /^\/api\/(chatsvc|mt)\/[a-z]+\/(v1|beta)\/users\/ME\/conversations\/([^/]+)(\/messages)?$/;
const PROPERTIES = /^\/api\/chatsvc\/[a-z]+\/v1\/users\/ME\/properties$/;

/** What the fixture service saw of each conversation request: its kind, whether it carried the header and the cookie. */
let seen: Array<{
  kind: 'lookup' | 'messages' | 'other-root' | 'properties';
  conversation: string;
  query: string[];
  auth: boolean;
  cookie: boolean;
}> = [];

function route(req: { path: string; method: string; headers: Record<string, unknown> }) {
  const url = new URL(req.path, 'http://fixture.invalid');
  if (url.pathname === '/' || url.pathname === '/index.html')
    return {
      status: 200,
      type: 'text/html; charset=utf-8',
      headers: {
        'content-security-policy': "default-src 'self'; script-src 'self'; worker-src 'self' blob:",
        'set-cookie': `sess=${COOKIE}; HttpOnly; Path=/`,
      },
      body: readFileSync(INDEX),
    };
  // The fixture service worker, on each host: the cold census test registers it on the Teams and the mail origin.
  if (url.pathname === '/sw.js')
    return { status: 200, type: 'text/javascript', body: readFileSync(join(PAGES, 'microsoft', 'teams', 'sw.js')) };
  // The other page calls of the `early-properties` client.
  if (url.pathname.startsWith('/api/other/')) return { status: 204, body: '' };
  if (PROPERTIES.test(url.pathname)) {
    const auth = req.headers.authorization === `Bearer ${SECRET}`;
    const cookie = String(req.headers.cookie ?? '').includes(`sess=${COOKIE}`);
    seen.push({ kind: 'properties', conversation: '', query: [...url.searchParams.keys()].sort(), auth, cookie });
    return { status: auth && cookie ? 200 : 401, type: 'application/json', body: '{}' };
  }
  const m = API.exec(url.pathname);
  if (!m) return undefined;
  const cors = {
    'access-control-allow-origin': String(req.headers.origin ?? '*'),
    'access-control-allow-headers': 'authorization',
  };
  if (req.method === 'OPTIONS') return { status: 204, headers: cors, body: '' };
  const kind = m[1] === 'mt' ? 'other-root' : m[4] ? 'messages' : 'lookup';
  const auth = req.headers.authorization === `Bearer ${SECRET}`;
  const cookie = String(req.headers.cookie ?? '').includes(`sess=${COOKIE}`);
  seen.push({
    kind,
    conversation: decodeURIComponent(m[3]!),
    query: [...url.searchParams.keys()].sort(),
    auth,
    cookie,
  });
  if (!auth || !cookie) return { status: 401, headers: cors, type: 'application/json', body: '{}' };
  // The client's direct-conversation lookup answers 404, as on the real client for a chat that does not exist.
  if (kind !== 'messages') return { status: 404, headers: cors, type: 'application/json', body: '{}' };
  return {
    status: 200,
    headers: cors,
    type: 'application/json',
    body: JSON.stringify({ messages: [], _metadata: {} }),
  };
}

let server: FixturePageServer;
let chromium: TestChromium;
let profileDir: string;
let browser: AttachedBrowser;
let teams: string;
let mail: string;
beforeAll(async () => {
  server = await startFixturePageServer(PAGES, { route });
  teams = server.origins('microsoft').app.teams!;
  mail = server.origins('microsoft').app.mail!;
  profileDir = mkdtempSync(join(tmpdir(), 'brief-teams-worker-read-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});
beforeEach(() => {
  seen = [];
});

async function open(variant: string): Promise<Page> {
  const { page } = await browser.newPage();
  await armWorkerObserver(page, { origin: teams });
  await page.goto(`${teams}/?variant=${variant}`);
  return page;
}

async function close(page: Page): Promise<void> {
  await disarmWorkerObserver(page);
  await page.close();
}

function asWorker(observed: ObservedClientRequest): ObservedWorkerRequest {
  if (observed.context !== 'dedicated-worker') throw new Error('expected a worker observation');
  return observed;
}

const signal = (): AbortSignal => new AbortController().signal;

describe.skipIf(process.platform === 'win32')(
  'the Teams history read from a chat-service lookup, on fixture pages',
  () => {
    it('observes the lookup in its worker and repeats it there as a messages read with the same header', async () => {
      const page = await open('lookup');
      const observed = asWorker(
        await observeWorkerRequest(
          page,
          { ...CHAT_SERVICE_MATCH, timeoutMs: 10_000 },
          () => page.click('#start'),
          signal(),
        ),
      );
      expect(new URL(observed.url).pathname).toBe(
        '/api/chatsvc/emea/v1/users/ME/conversations/19%3Aperson%40unq.gbl.spaces',
      );
      expect(observed.worker.armedAtStart).toBe(true);
      const { change, kind } = historyRequestChange(observed.url, '48:notes');
      expect(kind).toBe('lookup');
      expect(() => guardHistoryRead(observed, change, teams)).not.toThrow();
      const response = await callInWorker(page, observed, change);
      expect(response.status).toBe(200);
      expect(response.json).toEqual({ messages: [], _metadata: {} });
      // The client's lookup and Brief's messages read carried the same header and the cookie of the worker.
      expect(seen).toEqual([
        { kind: 'lookup', conversation: '19:person@unq.gbl.spaces', query: ['view'], auth: true, cookie: true },
        {
          kind: 'messages',
          conversation: '48:notes',
          query: Object.keys(HISTORY_QUERY).sort(),
          auth: true,
          cookie: true,
        },
      ]);
      await close(page);
    }, 30_000);

    it('does not observe a lookup under another API root, and refuses to repeat one', async () => {
      const page = await open('other-root');
      const error = await observeWorkerRequest(
        page,
        { ...CHAT_SERVICE_MATCH, timeoutMs: 1_500 },
        () => page.click('#start'),
        signal(),
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(WorkerObserveTimeoutError);

      // A wider match sees it; the guard refuses it before anything reaches the worker.
      await page.goto(`${teams}/?variant=other-root`);
      const observed = asWorker(
        await observeWorkerRequest(
          page,
          { method: 'GET', urlIncludes: '/users/ME/conversations/', timeoutMs: 10_000 },
          () => page.click('#start'),
          signal(),
        ),
      );
      const change = {
        path: '/api/chatsvc/emea/v1/users/ME/conversations/48%3Anotes/messages',
        query: { ...HISTORY_QUERY },
      };
      expect(() => guardHistoryRead(observed, change, teams)).toThrow('not-a-history-read');
      expect(() => historyRequestChange(observed.url, '48:notes')).toThrow('not-a-history-read');
      expect(seen.filter((s) => s.kind === 'messages')).toEqual([]);
      await close(page);
    }, 30_000);
  },
);

describe.skipIf(process.platform === 'win32')('the Teams history read through the page, on fixture pages', () => {
  /** The trigger: a fresh client document that sends the properties request early, then `count` other page calls. */
  const load = (page: Page, count: number) => async () => {
    await page.goto(`${teams}/?variant=early-properties&flood=${count}`);
    await page.waitForFunction(
      () => (globalThis as unknown as { document: { title: string } }).document.title === 'ready',
    );
  };
  const PROPERTIES_PATH = '/api/chatsvc/emea/v1/users/ME/properties';

  it('finds an early page request after the trigger returned, and loses it after more than 200 later page calls', async () => {
    const { page } = await browser.newPage();
    try {
      // The page store keeps the last 200 calls of the document: 250 later calls push the early request out.
      await ensureObserver(page);
      const lost = await observeRequest(
        page,
        { ...PAGE_CHAT_SERVICE_MATCH, timeoutMs: 1_000 },
        load(page, 250),
        signal(),
      ).catch((e: unknown) => e);
      expect(lost).toBeInstanceOf(Error);
      expect((lost as Error).message).toBe('the expected request was not observed in time');
      // Fewer later calls: a request sent before the trigger returned is still found.
      const found = await observeRequest(
        page,
        { ...PAGE_CHAT_SERVICE_MATCH, timeoutMs: 5_000 },
        load(page, 50),
        signal(),
      );
      expect(new URL(found.url).pathname).toBe(PROPERTIES_PATH);
    } finally {
      await page.close();
    }
  }, 30_000);

  it('keeps the early properties request past 250 later page calls and repeats it in the page with the same header', async () => {
    const { page } = await browser.newPage();
    try {
      await page.goto('about:blank');
      // Armed before the client document loads, with the retention for the chat-service match.
      await ensureObserver(page, { retain: PAGE_CHAT_SERVICE_MATCH });
      const observed = await observeRequest(
        page,
        { ...PAGE_CHAT_SERVICE_MATCH, timeoutMs: 5_000 },
        load(page, 250),
        signal(),
      );
      expect(new URL(observed.url).pathname).toBe(PROPERTIES_PATH);
      expect(observed.headerNames).toContain('authorization');
      const status = await observedStatus(page, observed);
      expect(status).toBe(200);
      // 250 more page calls after the observation: the record stays for the repeats.
      await page.click('#flood');
      await page.waitForFunction(
        () => (globalThis as unknown as { document: { title: string } }).document.title === 'flooded',
      );
      const { change, kind } = historyRequestChange(observed.url, '48:notes');
      expect(kind).toBe('properties');
      expect(() => guardHistoryRead(observed, change, teams)).not.toThrow();
      const response = await callInPage(page, observed, change);
      expect(response.status).toBe(200);
      expect(response.json).toEqual({ messages: [], _metadata: {} });
      // The client's request and Brief's repeat with a changed path carried the same header and the cookie.
      expect(seen).toEqual([
        { kind: 'properties', conversation: '', query: [], auth: true, cookie: true },
        {
          kind: 'messages',
          conversation: '48:notes',
          query: Object.keys(HISTORY_QUERY).sort(),
          auth: true,
          cookie: true,
        },
      ]);
      // No header value or cookie returned to Node.
      const text = JSON.stringify({ observed, status, response });
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(COOKIE);
    } finally {
      await page.close();
    }
  }, 30_000);
});

/** The client-side stores of the current document's origin: names and flags only. */
interface Stores {
  databases: string[];
  caches: string[];
  serviceWorkers: number;
  localStorage: string | null;
  cookie: boolean;
}

/** Fills each store of the page's origin: an IndexedDB database, a cache, a service worker, local storage, a cookie. */
async function fill(page: Page, name: string): Promise<void> {
  await page.evaluate(async (n) => {
    const g = globalThis as unknown as {
      indexedDB: {
        open(name: string): { onsuccess: (() => void) | null; onerror: (() => void) | null; result: { close(): void } };
      };
      caches: { open(name: string): Promise<{ put(url: string, response: Response): Promise<void> }> };
      navigator: { serviceWorker: { register(url: string): Promise<unknown>; ready: Promise<unknown> } };
      localStorage: { setItem(key: string, value: string): void };
      document: { cookie: string };
    };
    await new Promise<void>((resolve, reject) => {
      const request = g.indexedDB.open(`${n}-db`);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(new Error('idb'));
    });
    await (await g.caches.open(`${n}-cache`)).put('/cached', new Response('x'));
    await g.navigator.serviceWorker.register('/sw.js');
    await g.navigator.serviceWorker.ready;
    g.localStorage.setItem('msal.keep', n);
    g.document.cookie = `keep-${n}=1; path=/`;
  }, name);
}

async function stores(page: Page, name: string): Promise<Stores> {
  return page.evaluate(async (n) => {
    const g = globalThis as unknown as {
      indexedDB: { databases(): Promise<Array<{ name?: string }>> };
      caches: { keys(): Promise<string[]> };
      navigator: { serviceWorker: { getRegistrations(): Promise<unknown[]> } };
      localStorage: { getItem(key: string): string | null };
      document: { cookie: string };
    };
    return {
      databases: (await g.indexedDB.databases()).map((d) => d.name ?? '').sort(),
      caches: (await g.caches.keys()).sort(),
      serviceWorkers: (await g.navigator.serviceWorker.getRegistrations()).length,
      localStorage: g.localStorage.getItem('msal.keep'),
      cookie: g.document.cookie.includes(`keep-${n}=1`),
    };
  }, name);
}

describe.skipIf(process.platform === 'win32')('the cold census store clearing, on fixture pages', () => {
  it('clears IndexedDB, Cache Storage and the service worker of the Teams origin only', async () => {
    const { page: teamsPage } = await browser.newPage();
    const { page: mailPage } = await browser.newPage();
    try {
      await teamsPage.goto(`${teams}/?variant=classic`);
      await mailPage.goto(`${mail}/?variant=classic`);
      await fill(teamsPage, 'teams');
      await fill(mailPage, 'mail');
      expect(await stores(teamsPage, 'teams')).toEqual({
        databases: ['teams-db'],
        caches: ['teams-cache'],
        serviceWorkers: 1,
        localStorage: 'teams',
        cookie: true,
      });
      const sessionCookie = async () =>
        (await teamsPage.context().cookies(teams)).some((c) => c.name === 'sess' && c.value === COOKIE);
      expect(await sessionCookie()).toBe(true);

      const cleared = await clearTeamsClientStores(teamsPage, teams);
      expect(cleared).toEqual([...COLD_STORAGE_TYPES]);
      await teamsPage.reload();
      // The listed stores of the Teams origin are empty; its local storage and cookies, the sign-in, stay.
      expect(await stores(teamsPage, 'teams')).toEqual({
        databases: [],
        caches: [],
        serviceWorkers: 0,
        localStorage: 'teams',
        cookie: true,
      });
      expect(await sessionCookie()).toBe(true);
      // Nothing of another origin changes.
      expect(await stores(mailPage, 'mail')).toEqual({
        databases: ['mail-db'],
        caches: ['mail-cache'],
        serviceWorkers: 1,
        localStorage: 'mail',
        cookie: true,
      });
    } finally {
      for (const page of [teamsPage, mailPage]) {
        await page
          .evaluate(async () => {
            const sw = (
              globalThis as unknown as {
                navigator: {
                  serviceWorker: { getRegistrations(): Promise<Array<{ unregister(): Promise<boolean> }>> };
                };
              }
            ).navigator.serviceWorker;
            for (const registration of await sw.getRegistrations()) await registration.unregister();
          })
          .catch(() => undefined);
        await page.close();
      }
    }
  }, 30_000);

  it('refuses an origin that is not an http or https origin, and clears nothing', async () => {
    const { page } = await browser.newPage();
    try {
      await expect(clearTeamsClientStores(page, 'not an origin')).rejects.toThrow('teams-cold-origin');
      await expect(clearTeamsClientStores(page, `${teams}/path`)).rejects.toThrow('teams-cold-origin');
    } finally {
      await page.close();
    }
  });
});
