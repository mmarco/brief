import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import { assertOutlookStarCall, createOutlookBrowserStarWriter } from './starWriter';
import { createOwaWebFixture, type OwaWebFixture } from './__fixtures__/owaWeb';

const EMAIL = 'fixture-user@outlook.com';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let fixture: OwaWebFixture;
let signedIn: Array<{ email: string }>;
let page: Page;
/** While set, the fixture never answers the flag change. */
let holdUpdate = false;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) =>
      holdUpdate && request.path.includes('action=UpdateItem') ? new Promise(() => {}) : fixture.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-outlook-stars-'));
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
  signedIn = [{ email: EMAIL }];
  holdUpdate = false;
  fixture = createOwaWebFixture({ accounts: () => signedIn });
  page = (await browser.newPage()).page;
  return async () => {
    await page.close().catch(() => undefined);
  };
});

const write = (id: string, starred: boolean) =>
  createOutlookBrowserStarWriter(page, {
    origins: server.origins('microsoft'),
    clock: systemClock,
    account: EMAIL,
  }).write({ nativeMessageId: id }, starred, new AbortController().signal);
const flagWrites = () => fixture.writes(EMAIL).filter((w) => w.startsWith('UpdateItem'));

describe('Outlook browser star writer (D6; message-stars)', () => {
  it('flags and unflags 1 message and confirms each from the message state', async () => {
    expect(await write('fx-p-in-2', true)).toEqual({ ok: true });
    expect(fixture.message(EMAIL, 'fx-p-in-2')?.flag.flagStatus).toBe('flagged');
    expect(await write('fx-p-in-2', false)).toEqual({ ok: true });
    expect(fixture.message(EMAIL, 'fx-p-in-2')?.flag.flagStatus).toBe('notFlagged');
    expect(flagWrites()).toEqual(['UpdateItem fx-p-in-2 Flag', 'UpdateItem fx-p-in-2 Flag']);
    // Nothing else of the message changed.
    expect(fixture.message(EMAIL, 'fx-p-in-2')?.isRead).toBe(true);
  });

  it('a missing confirmation reports interrupted and does not write again', async () => {
    fixture.setFlagOutcome('ignored');
    expect(await write('fx-p-in-2', true)).toEqual({ ok: false, failure: 'interrupted' });
    expect(fixture.actionsOf(EMAIL).filter((a) => a === 'UpdateItem')).toHaveLength(1);
  });

  it('a flag change that gets no answer before a quit reports interrupted, never refused', async () => {
    // A quit or a lost page while Outlook holds the change: it may have applied.
    holdUpdate = true;
    const quit = new AbortController();
    const pending = createOutlookBrowserStarWriter(page, {
      origins: server.origins('microsoft'),
      clock: systemClock,
      account: EMAIL,
    }).write({ nativeMessageId: 'fx-p-in-2' }, true, quit.signal);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    quit.abort();
    expect(await pending).toEqual({ ok: false, failure: 'interrupted' });
  });

  it('maps each failure to the existing codes', async () => {
    fixture.setFlagOutcome('gone');
    expect(await write('fx-p-in-2', true)).toEqual({ ok: false, failure: 'gone' });
    fixture.setFlagOutcome('fail');
    expect(await write('fx-p-in-2', true)).toEqual({ ok: false, failure: 'refused' });
    fixture.setFlagOutcome('offline');
    expect(await write('fx-p-in-2', true)).toEqual({ ok: false, failure: 'interrupted' });
    signedIn = [];
    expect(await write('fx-p-in-2', true)).toEqual({ ok: false, failure: 'consent' });
    signedIn = [{ email: EMAIL }];
    expect(await write('bad id', true)).toEqual({ ok: false, failure: 'refused' });
    expect(flagWrites()).toEqual([]);
  });

  it('allows only the flag change and the read of the same message', () => {
    expect(() => assertOutlookStarCall('POST', '/owa/service.svc?action=UpdateItem&app=Mail')).not.toThrow();
    expect(() => assertOutlookStarCall('POST', '/owa/service.svc?action=GetItem&app=Mail')).not.toThrow();
    for (const action of ['SendItem', 'DeleteItem', 'MoveItem', 'CreateItem'])
      expect(() => assertOutlookStarCall('POST', `/owa/service.svc?action=${action}&app=Mail`)).toThrow();
  });
});
