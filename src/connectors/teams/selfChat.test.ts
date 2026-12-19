// import-full-teams-history, design decision 8 and task 1.20: a cold Teams page sends its chat-service request only
// after the self-chat ("You") opens. The self-chat step opens the self-chat through the people search and no other
// conversation. Loopback fixture pages and the test Chromium only.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { attachBrowser, type AttachedBrowser, type Page } from '../../shared/node/browser-session/attach';
import type { Pacer } from '../../shared/node/browser-session/pacing';
import { startTestChromium, type TestChromium } from '../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
  type FixtureRequest,
} from '../../shared/node/browser-session/testing/fixturePageServer';
import { FIXTURE_CHAT, FIXTURE_TENANT, teamsHistoryFixture } from './browser/__fixtures__/teamsHistory';
import { HISTORY_QUERY, openTeamsHistoryClient, TeamsHistoryNotObservedError } from './browser/client';
import { openSelfChat } from './selfChat';

const PAGES = join(__dirname, '..', '..', 'shared', 'node', 'browser-session', 'testing', 'pages', 'observe-worker');
const TEAMS_PAGES = join(PAGES, 'microsoft', 'teams');
const SECRET = 'worker-secret-4b8e1f';
const principal = { address: 'alex@example.org' };
const MESSAGES = /^\/api\/chatsvc\/[a-z]+\/v1\/users\/ME\/conversations\/([^/]+)\/messages$/;
const MARKER = /^\/api\/chatsvc\/[a-z]+\/v1\/users\/ME\/conversations\/([^/]+)\/properties$/;

/** Whether each chat-service request carried the client's own header. */
let auth: boolean[] = [];
let fixture: ReturnType<typeof teamsHistoryFixture>;

function route(req: { app: string | null; path: string; method: string; headers: Record<string, unknown> }) {
  if (req.app !== 'teams' && req.app !== 'mail') return undefined;
  const url = new URL(req.path, 'http://fixture.invalid');
  // The other app serves the same page, so that a page on another origin shows the same search.
  if (url.pathname === '/self-chat.html' || url.pathname === '/self-chat.js')
    return {
      status: 200,
      type: url.pathname.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8',
      body: readFileSync(join(TEAMS_PAGES, url.pathname.slice(1))),
    };
  if (!url.pathname.startsWith('/api/chatsvc/')) return undefined;
  auth.push(req.headers.authorization === `Bearer ${SECRET}`);
  if (MESSAGES.test(url.pathname))
    return { status: 200, type: 'application/json', body: JSON.stringify(fixture.first.json) };
  return { status: 200, type: 'application/json', body: '{}' };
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
  fixture = teamsHistoryFixture(teams);
  profileDir = mkdtempSync(join(tmpdir(), 'brief-teams-self-chat-'));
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
  auth = [];
});

/** The chat-service requests that the fixture service saw since `from`. */
const service = (from: number): FixtureRequest[] =>
  server
    .requests()
    .slice(from)
    .filter((r) => r.path.startsWith('/api/chatsvc/'));
const clicked = (page: Page): Promise<string[]> =>
  page.evaluate(() => (globalThis as unknown as { __clicked: string[] }).__clicked);
/** The conversation of each read marker among `requests`. */
const markers = (requests: FixtureRequest[]): string[] =>
  requests.flatMap((r) => {
    const m = MARKER.exec(new URL(r.path, 'http://fixture.invalid').pathname);
    return m ? [decodeURIComponent(m[1]!)] : [];
  });

async function withPage(run: (page: Page) => Promise<void>): Promise<void> {
  const { page } = await browser.newPage();
  try {
    await run(page);
  } finally {
    await page.close();
  }
}

describe.skipIf(process.platform === 'win32')('the self-chat step, on fixture pages', () => {
  it(
    'opens only the self-chat through the people search, and the page then sends its properties request',
    () =>
      withPage(async (page) => {
        const from = server.requests().length;
        await page.goto(`${teams}/self-chat.html`);
        // A cold page sends no chat-service request before the self-chat opens (task 1.20).
        expect(service(from)).toEqual([]);
        expect(await openSelfChat(page, principal, { origin: teams })).toBe(true);
        await expect.poll(() => service(from).some((r) => r.path.endsWith('/users/ME/properties'))).toBe(true);
        expect(await clicked(page)).toEqual(['Search or ask Copilot', 'Person Alex Example (You) Available']);
        // The only read marker is the page's own one for the self-chat.
        expect(markers(service(from))).toEqual(['48:notes']);
        expect(auth.every(Boolean)).toBe(true);
      }),
    30_000,
  );

  for (const [results, label] of [
    ['none', 'no self-chat result'],
    ['two', 'more than 1 self-chat result'],
  ] as const)
    it(
      `clicks no result and sends nothing when the people search shows ${label}`,
      () =>
        withPage(async (page) => {
          const from = server.requests().length;
          await page.goto(`${teams}/self-chat.html?results=${results}`);
          expect(await openSelfChat(page, principal, { origin: teams, resultTimeoutMs: 1_000 })).toBe(false);
          expect(await clicked(page)).toEqual(['Search or ask Copilot']);
          expect(service(from)).toEqual([]);
        }),
      30_000,
    );

  it(
    'clicks nothing on a page that is not on the Teams origin',
    () =>
      withPage(async (page) => {
        const from = server.requests().length;
        await page.goto(`${mail}/self-chat.html?shown=1`);
        expect(await openSelfChat(page, principal, { origin: teams })).toBe(false);
        expect(await clicked(page)).toEqual([]);
        expect(service(from)).toEqual([]);
      }),
    30_000,
  );

  it(
    'clicks no result when the page leaves the Teams origin before the click',
    () =>
      withPage(async (page) => {
        const from = server.requests().length;
        const other = `${mail}/self-chat.html?shown=1`;
        await page.goto(`${teams}/self-chat.html?leave=${encodeURIComponent(other)}`);
        expect(await openSelfChat(page, principal, { origin: teams })).toBe(false);
        expect(new URL(page.url()).origin).toBe(mail);
        expect(await clicked(page)).toEqual([]);
        expect(service(from)).toEqual([]);
      }),
    30_000,
  );
});

describe.skipIf(process.platform === 'win32')('the history client with the self-chat load step', () => {
  /** A pacer that never waits. */
  const pacer: Pacer = { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined };
  /** The load step of the history pass: the cold client, then the self-chat step. */
  const load =
    (page: Page, results = 'one') =>
    async () => {
      await page.goto(`${teams}/self-chat.html?results=${results}`);
      if (!(await openSelfChat(page, principal, { origin: teams, resultTimeoutMs: 1_000 })))
        throw new TeamsHistoryNotObservedError();
    };
  const open = (page: Page, results?: string) =>
    openTeamsHistoryClient(page, {
      origin: teams,
      tenant: FIXTURE_TENANT,
      load: load(page, results),
      pacer,
      signal: new AbortController().signal,
      observeTimeoutMs: 5_000,
    });

  it(
    'observes the properties request after the self-chat opens and reads a conversation with GET only',
    () =>
      withPage(async (page) => {
        const from = server.requests().length;
        const client = await open(page);
        const read = await client.read(FIXTURE_CHAT);
        expect(read.kind).toBe('page');
        const requests = service(from);
        // Brief's own calls are GET reads of the messages path with the history query.
        const reads = requests.filter((r) => MESSAGES.test(new URL(r.path, teams).pathname));
        expect(reads.map((r) => r.method)).toEqual(['GET']);
        expect(Object.fromEntries(new URL(reads[0]!.path, teams).searchParams)).toEqual({ ...HISTORY_QUERY });
        // No read marker for any conversation other than the self-chat, which the page itself sent when it opened.
        expect(markers(requests)).toEqual(['48:notes']);
        expect(requests.filter((r) => r.method !== 'GET').every((r) => markers([r])[0] === '48:notes')).toBe(true);
        expect(await clicked(page)).toEqual(['Search or ask Copilot', 'Person Alex Example (You) Available']);
      }),
    30_000,
  );

  it(
    'gives "no observed request" and sends nothing when the self-chat result is not unique',
    () =>
      withPage(async (page) => {
        const from = server.requests().length;
        const error = await open(page, 'two').catch((e: unknown) => e);
        expect(error).toBeInstanceOf(TeamsHistoryNotObservedError);
        expect(service(from)).toEqual([]);
        expect(await clicked(page)).toEqual(['Search or ask Copilot']);
      }),
    30_000,
  );
});
