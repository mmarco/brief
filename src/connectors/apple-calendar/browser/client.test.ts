/**
 * iCloud Calendar through the browser client (add-browser-session-sources task 11.3), in Vitest only: Apple Calendar
 * has no fixture switch (`no-fixture.test.ts`). The client on the Vitest iCloud pages, and the Calendar driver's walk,
 * catch-up and keep-and-mark pass through it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../../db';
import { activateIcloudCalendarAccount } from '../../../db/apple/appleCalendarAccounts';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createPacer } from '../../../shared/node/browser-session/pacing';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import { createIcloudSessionFixture } from '../../../shared/node/browser-session/testing/icloudFixture';
import { runAppleCalendarSource } from '../../../main/appleCalendarSourceDriver';
import { createIcloudCalendarBrowserClient, ICLOUD_CALENDAR_CALLS, icloudInstant } from './client';
import { createIcloudCalendarWeb, type IcloudCalendarWeb } from './__fixtures__/calendarWeb';

const ME = 'ada@icloud.example';
const NOW = Date.UTC(2026, 11, 6, 12, 0);
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let web: IcloudCalendarWeb;
let signedIn: string | null;
let page: Page;
let dir: string;
let db: Db;

beforeAll(async () => {
  const session = createIcloudSessionFixture({ account: () => signedIn });
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: async (request) => (await session.route(request)) ?? web.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-icloud-calendar-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

beforeEach(async () => {
  signedIn = ME;
  web = createIcloudCalendarWeb();
  web.events.push(
    {
      guid: 'evt-1',
      title: 'Planning',
      start: new Date(NOW - 10 * 86_400_000),
      minutes: 60,
      description: 'Agenda',
      invitees: [
        { email: ME, me: true, organizer: true, status: 'ACCEPTED' },
        { email: 'dee@example.com', name: 'Dee', status: 'TENTATIVE' },
      ],
    },
    {
      guid: 'series-1*20261208T150000Z',
      title: 'Weekly',
      start: new Date(NOW + 2 * 86_400_000),
      minutes: 30,
      recurrence: 'series-1',
    },
    {
      guid: 'series-1*20261215T150000Z',
      title: 'Weekly',
      start: new Date(NOW + 9 * 86_400_000),
      minutes: 30,
      recurrence: 'series-1',
    },
  );
  page = (await browser.newPage()).page;
  dir = mkdtempSync(join(tmpdir(), 'brief-icloud-calendar-db-'));
  db = open(join(dir, 'brief.db'));
  return async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
    await page.close().catch(() => undefined);
  };
});

const run = (extra: object = {}) =>
  runAppleCalendarSource(db, activateIcloudCalendarAccount(db, ME), {
    client: createIcloudCalendarBrowserClient(page, {
      origins: server.origins('apple'),
      pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
      signal: new AbortController().signal,
      account: ME,
    }),
    workDomains: [],
    signal: new AbortController().signal,
    now: () => NOW,
    zone: 'UTC',
    log: () => undefined,
    ...extra,
  });
const rows = () =>
  db
    .prepare(
      "SELECT e.external_id series,e.removed_at removed FROM apple_calendar_events e JOIN source_records r ON r.id=e.record_id WHERE r.state='live' ORDER BY e.start_ms",
    )
    .all() as Array<{ series: string; removed: number | null }>;

describe('iCloud Calendar browser client', () => {
  it('reads each occurrence of the window once, with its details, and makes only its read calls', async () => {
    await run();
    expect(rows()).toEqual([
      { series: 'evt-1', removed: null },
      { series: 'series-1', removed: null },
      { series: 'series-1', removed: null },
    ]);
    expect(db.prepare("SELECT title,body FROM apple_calendar_events WHERE external_id='evt-1'").get()).toMatchObject({
      title: 'Planning',
      body: expect.stringContaining('Agenda'),
    });
    expect(
      db
        .prepare(
          "SELECT count(*) n FROM apple_calendar_event_participants p JOIN apple_calendar_events e ON e.record_id=p.record_id WHERE e.external_id='evt-1'",
        )
        .pluck()
        .get(),
    ).toBe(2);
    for (const call of web.calls()) expect(ICLOUD_CALENDAR_CALLS.some((c) => call.startsWith(c))).toBe(true);
  });

  it('a later walk catches up, and marks a missing occurrence removed without deleting it', async () => {
    await run();
    web.events.splice(0, 1);
    web.events.push({ guid: 'evt-2', title: 'New', start: new Date(NOW + 20 * 86_400_000), minutes: 15 });
    await run();
    const all = rows();
    expect(all).toHaveLength(4);
    expect(all.find((r) => r.series === 'evt-1')?.removed).toBe(NOW);
  });

  it('an empty read stores nothing and removes nothing', async () => {
    await run();
    web.events.splice(0);
    await run();
    expect(rows().every((r) => r.removed === null)).toBe(true);
  });

  it('a lost session reads nothing', async () => {
    signedIn = null;
    await expect(run()).rejects.toBeInstanceOf(BrowserSignInNeededError);
    expect(rows()).toEqual([]);
  });

  it('reads an iCloud date array as a UTC instant', () => {
    expect(icloudInstant([20261206, 2026, 12, 6, 9, 30, 570])).toBe(Date.UTC(2026, 11, 6, 9, 30));
  });
});
