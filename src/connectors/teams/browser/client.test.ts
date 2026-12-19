// import-full-teams-history, design decision 8: the Teams history client clears the Teams client stores, loads the
// client cold, observes the page's own `GET …/users/ME/properties` and repeats it in the page as a messages read.
// Loopback fixture pages and the test Chromium only.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import type { ObservedRequest } from '../../../shared/node/browser-session/observe';
import type { Clock } from '../../../shared/node/browser-session/clock';
import { createPacer, PACING, type Pacer } from '../../../shared/node/browser-session/pacing';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import {
  FIXTURE_CHAT,
  FIXTURE_TENANT,
  OTHER_CHAT,
  teamsHistoryFixture,
  type FixtureAnswer,
  type TeamsHistoryFixture,
} from './__fixtures__/teamsHistory';
import {
  guardHistoryRead,
  HISTORY_QUERY,
  openTeamsHistoryClient,
  TeamsHistoryNotObservedError,
  TeamsHistoryStopError,
  type TeamsHistoryClient,
} from './client';

/** The fixture client's own header value and session cookie. No value of Brief may hold either. */
const SECRET = 'worker-secret-4b8e1f';
const COOKIE = 'cookie-secret-91d2c7';
const PAGES = join(
  __dirname,
  '..',
  '..',
  '..',
  'shared',
  'node',
  'browser-session',
  'testing',
  'pages',
  'observe-worker',
);
const PROPERTIES = /^\/api\/chatsvc\/[a-z]+\/v1\/users\/ME\/properties$/;
const MESSAGES = /^\/api\/chatsvc\/([a-z]+)\/v1\/users\/ME\/conversations\/([^/]+)\/messages$/;

/** What the fixture service saw of each chat-service request. */
interface Seen {
  kind: 'properties' | 'messages';
  method: string;
  conversation: string;
  query: Record<string, string>;
  auth: boolean;
  cookie: boolean;
}
let seen: Seen[] = [];
/** An answer that never comes: the request ends only when the page gives it up. */
const HANG = 'hang' as const;
/** The answers of the fixture service for a messages request, by conversation: each request takes the next one. */
let answers: Map<string, Array<FixtureAnswer | typeof HANG | ((query: URLSearchParams) => FixtureAnswer)>> = new Map();
let fixture: TeamsHistoryFixture;

function route(req: {
  app: string | null;
  path: string;
  method: string;
  headers: Record<string, unknown>;
  closed?: AbortSignal;
}) {
  if (req.app !== 'teams') return undefined;
  const url = new URL(req.path, 'http://fixture.invalid');
  if (url.pathname === '/' || url.pathname === '/index.html')
    return {
      status: 200,
      type: 'text/html; charset=utf-8',
      headers: {
        'content-security-policy': "default-src 'self'; script-src 'self'; worker-src 'self' blob:",
        'set-cookie': `sess=${COOKIE}; HttpOnly; Path=/`,
      },
      body: readFileSync(join(PAGES, 'microsoft', 'teams', 'index.html')),
    };
  if (url.pathname === '/sw.js')
    return { status: 200, type: 'text/javascript', body: readFileSync(join(PAGES, 'microsoft', 'teams', 'sw.js')) };
  if (url.pathname.startsWith('/api/other/')) return { status: 204, body: '' };
  const auth = req.headers.authorization === `Bearer ${SECRET}`;
  const cookie = String(req.headers.cookie ?? '').includes(`sess=${COOKIE}`);
  const query = Object.fromEntries(url.searchParams);
  if (PROPERTIES.test(url.pathname)) {
    seen.push({ kind: 'properties', method: req.method, conversation: '', query, auth, cookie });
    return { status: auth && cookie ? 200 : 401, type: 'application/json', body: '{}' };
  }
  const m = MESSAGES.exec(url.pathname);
  if (!m) return undefined;
  const conversation = decodeURIComponent(m[2]!);
  seen.push({ kind: 'messages', method: req.method, conversation, query, auth, cookie });
  if (!auth || !cookie) return { status: 401, type: 'application/json', body: '{}' };
  const next = answers.get(conversation)?.shift();
  if (!next) return { status: 404, type: 'application/json', body: '{}' };
  if (next === HANG)
    return new Promise<undefined>((resolve) => {
      if (req.closed?.aborted) resolve(undefined);
      else req.closed?.addEventListener('abort', () => resolve(undefined), { once: true });
    });
  const answer = typeof next === 'function' ? next(url.searchParams) : next;
  return {
    status: answer.status,
    type: 'application/json',
    headers: answer.headers ?? {},
    body: JSON.stringify(answer.json),
  };
}

let server: FixturePageServer;
let chromium: TestChromium;
let profileDir: string;
let browser: AttachedBrowser;
let teams: string;
beforeAll(async () => {
  server = await startFixturePageServer(PAGES, { route });
  teams = server.origins('microsoft').app.teams!;
  fixture = teamsHistoryFixture(teams);
  profileDir = mkdtempSync(join(tmpdir(), 'brief-teams-history-client-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

/** Every console line that the test run writes, to prove that no secret reaches a log. */
let logged: string[] = [];
beforeEach(() => {
  seen = [];
  answers = new Map();
  logged = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** A pacer that never waits and records what the client told it. */
function recordingPacer(): Pacer & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    beforeRequest: async () => {
      calls.push('before');
    },
    throttled: (retryAfterMs?: number) => {
      calls.push(`throttled:${retryAfterMs}`);
    },
    succeeded: () => {
      calls.push('succeeded');
    },
  };
}

/** The caller's load step: a fresh client document that sends the properties request early in its load. */
const loadClient =
  (page: Page, variant = 'early-properties') =>
  async () => {
    await page.goto(`${teams}/?variant=${variant}&flood=20`);
    if (variant === 'early-properties')
      await page.waitForFunction(
        () => (globalThis as unknown as { document: { title: string } }).document.title === 'ready',
      );
  };

/** The client-side stores of the current document's origin: names and flags only. */
async function stores(page: Page) {
  return page.evaluate(async () => {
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
      cookie: g.document.cookie.includes('keep-teams=1'),
    };
  });
}

/** Fills each store of the Teams origin: an IndexedDB database, a cache, a service worker, local storage, a cookie. */
async function fill(page: Page): Promise<void> {
  await page.goto(`${teams}/?variant=classic`);
  await page.evaluate(async () => {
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
      const request = g.indexedDB.open('teams-db');
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(new Error('idb'));
    });
    await (await g.caches.open('teams-cache')).put('/cached', new Response('x'));
    await g.navigator.serviceWorker.register('/sw.js');
    await g.navigator.serviceWorker.ready;
    g.localStorage.setItem('msal.keep', 'teams');
    g.document.cookie = 'keep-teams=1; path=/';
  });
}

async function unregisterServiceWorkers(page: Page): Promise<void> {
  await page
    .evaluate(async () => {
      const sw = (
        globalThis as unknown as {
          navigator: { serviceWorker: { getRegistrations(): Promise<Array<{ unregister(): Promise<boolean> }>> } };
        }
      ).navigator.serviceWorker;
      for (const registration of await sw.getRegistrations()) await registration.unregister();
    })
    .catch(() => undefined);
}

/** Everything that the client returned to Node or threw, as text. */
const text = (...values: unknown[]): string =>
  JSON.stringify(values, (_, v: unknown) => (v instanceof Error ? { name: v.name, message: v.message } : v));

async function open(
  page: Page,
  o: { pacer?: Pacer; observeTimeoutMs?: number; variant?: string; callTimeoutMs?: number } = {},
) {
  return openTeamsHistoryClient(page, {
    origin: teams,
    tenant: FIXTURE_TENANT,
    load: loadClient(page, o.variant),
    pacer: o.pacer ?? recordingPacer(),
    signal: new AbortController().signal,
    observeTimeoutMs: o.observeTimeoutMs ?? 5_000,
    ...(o.callTimeoutMs ? { callTimeoutMs: o.callTimeoutMs } : {}),
  });
}

describe.skipIf(process.platform === 'win32')('the Teams history client, on fixture pages', () => {
  it('clears the client stores, observes the cold properties request and reads a conversation in the page', async () => {
    const { page } = await browser.newPage();
    let client: TeamsHistoryClient | undefined;
    try {
      await fill(page);
      answers.set(FIXTURE_CHAT, [fixture.first]);
      client = await open(page);
      // The 3 client stores of the Teams origin are empty; local storage and the cookies, the sign-in, stay.
      expect(client.cleared).toEqual(['indexeddb', 'cache_storage', 'service_workers']);
      expect(await stores(page)).toEqual({
        databases: [],
        caches: [],
        serviceWorkers: 0,
        localStorage: 'teams',
        cookie: true,
      });
      expect((await page.context().cookies(teams)).some((c) => c.name === 'sess' && c.value === COOKIE)).toBe(true);

      const read = await client.read(FIXTURE_CHAT);
      expect(read.kind).toBe('page');
      if (read.kind !== 'page') throw new Error('expected a page');
      expect(read.messages.map((m) => m.conversation)).toEqual([FIXTURE_CHAT, FIXTURE_CHAT, FIXTURE_CHAT]);
      expect(read.unsupported).toBe(0);
      // The client's own request and Brief's repeat with a changed path and query carried the same header and cookie.
      expect(seen).toEqual([
        { kind: 'properties', method: 'GET', conversation: '', query: {}, auth: true, cookie: true },
        {
          kind: 'messages',
          method: 'GET',
          conversation: FIXTURE_CHAT,
          query: { ...HISTORY_QUERY },
          auth: true,
          cookie: true,
        },
      ]);
      // No header value or cookie reached a return value, an error message or a log line.
      const refused = await client.read('19:fixture-unanswered@unq.gbl.spaces').catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(TeamsHistoryStopError);
      const all = text(client, read, refused, logged);
      expect(all).not.toContain(SECRET);
      expect(all).not.toContain(COOKIE);
    } finally {
      await unregisterServiceWorkers(page);
      await page.close();
    }
  }, 30_000);

  /** The chat's 3 pages, chosen by the `syncState` of the link, as the service chooses by the page position. */
  const chatPages = (q: URLSearchParams): FixtureAnswer =>
    q.get('syncState') === 'fixture-sync-state-older'
      ? fixture.older
      : q.get('syncState') === 'fixture-sync-state-last'
        ? fixture.last
        : fixture.first;
  const collect = async (client: TeamsHistoryClient, since: number, from?: string) => {
    const pages = [];
    for await (const page of client.pages(FIXTURE_CHAT, { since, ...(from ? { from } : {}) })) pages.push(page);
    return pages;
  };
  const withLink = (answer: FixtureAnswer, link: string): FixtureAnswer => {
    const body = answer.json as { _metadata: Record<string, unknown> };
    return { ...answer, json: { ...body, _metadata: { ...body._metadata, backwardLink: link } } };
  };

  it('pages back through backwardLink to the origin, with the query of each link', async () => {
    const { page } = await browser.newPage();
    try {
      answers.set(FIXTURE_CHAT, [chatPages, chatPages, chatPages]);
      const client = await open(page);
      const pages = await collect(client, 0);
      expect(pages.map((p) => (p.kind === 'page' ? [p.messages.length, p.done ?? null] : p.kind))).toEqual([
        [3, null],
        [3, null],
        [2, 'origin'],
      ]);
      const reads = seen.filter((s) => s.kind === 'messages');
      expect(reads.map((s) => s.query.syncState ?? null)).toEqual([
        null,
        'fixture-sync-state-older',
        'fixture-sync-state-last',
      ]);
      expect(Object.keys(reads[1]!.query).sort()).toEqual(['pageSize', 'startTime', 'syncState', 'view']);
      expect(reads.every((s) => s.method === 'GET' && s.auth && s.cookie)).toBe(true);
    } finally {
      await page.close();
    }
  }, 30_000);

  it('stops at the page that reaches the window start, and resumes from a saved link', async () => {
    const { page } = await browser.newPage();
    try {
      answers.set(FIXTURE_CHAT, [chatPages, chatPages, chatPages]);
      const client = await open(page);
      // The window starts between the first page's oldest message and the older page's newest one.
      const pages = await collect(client, Date.parse('2026-11-25T00:00:00.000Z'));
      expect(pages.map((p) => (p.kind === 'page' ? (p.done ?? null) : p.kind))).toEqual([null, 'window']);
      expect(seen.filter((s) => s.kind === 'messages')).toHaveLength(2);
      // A saved link continues the conversation: only the last page is read.
      const resumed = await collect(client, 0, fixture.links.toLast);
      expect(resumed.map((p) => (p.kind === 'page' ? (p.done ?? null) : p.kind))).toEqual(['origin']);
      expect(seen.filter((s) => s.kind === 'messages').map((s) => s.query.syncState ?? null)).toEqual([
        null,
        'fixture-sync-state-older',
        'fixture-sync-state-last',
      ]);
    } finally {
      await page.close();
    }
  }, 30_000);

  it('does not request a link to another conversation or origin, or a repeated link', async () => {
    const { page } = await browser.newPage();
    try {
      const otherConversation = fixture.links.toOlder.replace(
        encodeURIComponent(FIXTURE_CHAT),
        encodeURIComponent(OTHER_CHAT),
      );
      const otherOrigin = fixture.links.toOlder.replace(teams, 'https://example.org');
      answers.set(FIXTURE_CHAT, [
        withLink(fixture.first, otherConversation),
        withLink(fixture.first, otherOrigin),
        fixture.first,
        withLink(fixture.older, fixture.links.toOlder),
      ]);
      const client = await open(page);
      for (const expected of [1, 2]) {
        const stopped = await collect(client, 0).catch((e: unknown) => e);
        expect(stopped).toBeInstanceOf(TeamsHistoryStopError);
        expect((stopped as TeamsHistoryStopError).reason).toBe('link');
        expect(seen.filter((s) => s.kind === 'messages')).toHaveLength(expected);
      }
      // A saved link is checked before it is requested.
      for (const saved of [otherConversation, otherOrigin]) {
        const refused = await collect(client, 0, saved).catch((e: unknown) => e);
        expect((refused as TeamsHistoryStopError).reason).toBe('link');
      }
      expect(seen.filter((s) => s.kind === 'messages')).toHaveLength(2);
      // The older page names the link that brought it: the conversation stops before a third request of it.
      const repeated = await collect(client, 0).catch((e: unknown) => e);
      expect((repeated as TeamsHistoryStopError).reason).toBe('link');
      expect(seen.filter((s) => s.kind === 'messages')).toHaveLength(4);
      expect(seen.filter((s) => s.conversation === OTHER_CHAT)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 30_000);

  it('stops a conversation whose links come back to an earlier link, before it requests that link again', async () => {
    const { page } = await browser.newPage();
    try {
      answers.set(FIXTURE_CHAT, [
        withLink(fixture.first, fixture.links.toOlder),
        withLink(fixture.older, fixture.links.toLast),
        withLink(fixture.last, fixture.links.toOlder),
      ]);
      const client = await open(page);
      const stopped = await collect(client, 0).catch((e: unknown) => e);
      expect(stopped).toBeInstanceOf(TeamsHistoryStopError);
      expect((stopped as TeamsHistoryStopError).reason).toBe('link');
      expect(seen.filter((s) => s.kind === 'messages')).toHaveLength(3);
    } finally {
      await page.close();
    }
  }, 30_000);

  it('stops a conversation at the time limit of 1 call, and reports a lost observation as no observed request', async () => {
    const { page } = await browser.newPage();
    try {
      answers.set(FIXTURE_CHAT, [HANG, fixture.first]);
      const client = await open(page, { callTimeoutMs: 300 });
      const stopped = await client.read(FIXTURE_CHAT).catch((e: unknown) => e);
      expect(stopped).toBeInstanceOf(TeamsHistoryStopError);
      expect((stopped as TeamsHistoryStopError).reason).toBe('timeout');
      // A new Teams document drops the observed request: the pass cannot read on without a new cold load.
      await page.reload();
      const lost = await client.read(FIXTURE_CHAT).catch((e: unknown) => e);
      expect(lost).toBeInstanceOf(TeamsHistoryNotObservedError);
      expect(text(stopped, lost, logged)).not.toContain(SECRET);
    } finally {
      await unregisterServiceWorkers(page);
      await page.close();
    }
  }, 30_000);

  it('does not request or return a link with a query name other than view, pageSize, startTime and syncState', async () => {
    const { page } = await browser.newPage();
    try {
      const extra = `${fixture.links.toOlder}&redirect=${encodeURIComponent('https://example.org/')}`;
      answers.set(FIXTURE_CHAT, [withLink(fixture.first, extra)]);
      const client = await open(page);
      // The answer's link is refused before the page returns, so no caller can save it as a position.
      const stopped = await client.read(FIXTURE_CHAT).catch((e: unknown) => e);
      expect(stopped).toBeInstanceOf(TeamsHistoryStopError);
      expect((stopped as TeamsHistoryStopError).reason).toBe('link');
      // A saved link with another name is refused before it is requested.
      const refused = await collect(client, 0, extra).catch((e: unknown) => e);
      expect((refused as TeamsHistoryStopError).reason).toBe('link');
      expect(seen.filter((s) => s.kind === 'messages')).toHaveLength(1);
    } finally {
      await page.close();
    }
  }, 30_000);

  it('returns the older-page link, and stops on another tenant, another conversation or a malformed answer', async () => {
    const { page } = await browser.newPage();
    try {
      answers.set(FIXTURE_CHAT, [fixture.first, fixture.otherTenant, fixture.otherConversation, fixture.malformed]);
      const client = await open(page);
      const first = await client.read(FIXTURE_CHAT);
      expect(first).toMatchObject({ kind: 'page', older: fixture.links.toOlder });
      for (let i = 0; i < 3; i++) {
        const stopped = await client.read(FIXTURE_CHAT).catch((e: unknown) => e);
        expect(stopped).toBeInstanceOf(TeamsHistoryStopError);
        expect((stopped as TeamsHistoryStopError).reason).toBe('shape');
      }
    } finally {
      await page.close();
    }
  }, 30_000);

  it('waits for the retry time of a 429 answer through the pacer, then reads the same page again', async () => {
    const { page } = await browser.newPage();
    try {
      // The real pacer of the Microsoft entry of PACING, on a clock that records each wait and does not sleep.
      let now = 1_000_000;
      const waits: number[] = [];
      const clock: Clock = {
        now: () => now,
        setTimeout: (fn, ms) => {
          waits.push(ms);
          now += ms;
          return setImmediate(fn);
        },
        clearTimeout: (handle) => clearImmediate(handle as ReturnType<typeof setImmediate>),
      };
      answers.set(FIXTURE_CHAT, [fixture.throttled, fixture.first]);
      const client = await open(page, { pacer: createPacer({ ...PACING.microsoft, clock }) });
      const read = await client.read(FIXTURE_CHAT);
      expect(read).toMatchObject({ kind: 'page', older: fixture.links.toOlder });
      // The answer named 7 s, more than the doubled delay of 2 s: the pacer waited the named time before the read.
      expect(waits).toEqual([7_000]);
      const reads = seen.filter((s) => s.kind === 'messages');
      expect(reads).toHaveLength(2);
      expect(reads[1]!.query).toEqual(reads[0]!.query);
    } finally {
      await page.close();
    }
  }, 30_000);

  it('stops a conversation after 5 consecutive 429 answers', async () => {
    const { page } = await browser.newPage();
    try {
      const pacer = recordingPacer();
      answers.set(
        FIXTURE_CHAT,
        Array.from({ length: 6 }, () => fixture.throttled),
      );
      const client = await open(page, { pacer });
      const stopped = await client.read(FIXTURE_CHAT).catch((e: unknown) => e);
      expect((stopped as TeamsHistoryStopError).reason).toBe('throttled');
      expect(seen.filter((s) => s.kind === 'messages')).toHaveLength(5);
      expect(pacer.calls.filter((c) => c === 'throttled:7000')).toHaveLength(5);
      expect(pacer.calls.filter((c) => c === 'before')).toHaveLength(5);
    } finally {
      await page.close();
    }
  }, 30_000);

  it('gives the access-denied result for a 403 answer, and ends the paging there', async () => {
    const { page } = await browser.newPage();
    try {
      answers.set(FIXTURE_CHAT, [fixture.accessDenied, fixture.first, fixture.accessDenied]);
      const client = await open(page);
      expect(await client.read(FIXTURE_CHAT)).toEqual({ kind: 'access-denied' });
      const steps = [];
      for await (const step of client.pages(FIXTURE_CHAT, { since: 0 })) steps.push(step.kind);
      expect(steps).toEqual(['page', 'access-denied']);
      expect(seen.filter((s) => s.kind === 'messages')).toHaveLength(3);
    } finally {
      await page.close();
    }
  }, 30_000);

  it('gives "no observed request" when the cold load sends no properties request, and sends nothing', async () => {
    const { page } = await browser.newPage();
    try {
      const error = await open(page, { variant: 'classic', observeTimeoutMs: 1_000 }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TeamsHistoryNotObservedError);
      expect(seen).toEqual([]);
      expect(text(error, logged)).not.toContain(SECRET);
    } finally {
      await page.close();
    }
  }, 30_000);

  it('sends only GET requests, clicks nothing and sends no read marker', async () => {
    const { page } = await browser.newPage();
    try {
      await page.addInitScript(() => {
        const g = globalThis as unknown as {
          __clicks: number;
          document: { addEventListener(type: string, fn: () => void, capture: boolean): void };
        };
        g.__clicks = 0;
        g.document.addEventListener('click', () => g.__clicks++, true);
      });
      const before = server.requests().length;
      answers.set(FIXTURE_CHAT, [chatPages, chatPages, chatPages]);
      const client = await open(page);
      const steps = await collect(client, 0);
      expect(steps).toHaveLength(3);
      const sent = server
        .requests()
        .slice(before)
        .filter((r) => r.app === 'teams');
      expect(sent.filter((r) => r.method !== 'GET')).toEqual([]);
      // The only chat-service request that is not a messages read is the page's own properties request.
      const service = sent.filter((r) => r.path.startsWith('/api/chatsvc/'));
      expect(service.filter((r) => !MESSAGES.test(new URL(r.path, teams).pathname)).map((r) => r.path)).toEqual([
        '/api/chatsvc/emea/v1/users/ME/properties',
      ]);
      expect(await page.evaluate(() => (globalThis as unknown as { __clicks: number }).__clicks)).toBe(0);
    } finally {
      await page.close();
    }
  }, 30_000);
});

describe('the history read guard', () => {
  const origin = 'https://teams.cloud.microsoft';
  const properties: ObservedRequest = {
    id: '1:1',
    url: `${origin}/api/chatsvc/emea/v1/users/ME/properties`,
    method: 'GET',
    headerNames: ['authorization'],
  };
  const messages = '/api/chatsvc/emea/v1/users/ME/conversations/19%3Afixture%40thread.v2/messages';

  it('accepts a GET of the messages path under the same root and region', () => {
    expect(() => guardHistoryRead(properties, { path: messages, query: { ...HISTORY_QUERY } }, origin)).not.toThrow();
  });

  it('refuses a non-GET, another origin, another region, a target that is not a messages path and a header change', () => {
    const refused = 'not-a-history-read';
    expect(() => guardHistoryRead({ ...properties, method: 'POST' }, { path: messages }, origin)).toThrow(refused);
    expect(() => guardHistoryRead(properties, { path: messages, method: 'PUT' }, origin)).toThrow(refused);
    expect(() =>
      guardHistoryRead(
        { ...properties, url: properties.url.replace(origin, 'https://example.org') },
        { path: messages },
        origin,
      ),
    ).toThrow(refused);
    expect(() => guardHistoryRead(properties, { path: messages, origin: 'https://example.org' }, origin)).toThrow(
      refused,
    );
    expect(() => guardHistoryRead(properties, { path: messages.replace('/emea/', '/amer/') }, origin)).toThrow(refused);
    expect(() =>
      guardHistoryRead(
        properties,
        { path: '/api/chatsvc/emea/v1/users/ME/conversations/19%3Afixture%40thread.v2/properties' },
        origin,
      ),
    ).toThrow(refused);
    expect(() => guardHistoryRead(properties, { path: messages, headers: { authorization: null } }, origin)).toThrow(
      refused,
    );
  });
});
