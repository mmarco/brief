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
import { assertGmailStarCall, createGmailBrowserStarWriter } from './starWriter';
import { createGmailWebFixture, type GmailWebFixture } from './__fixtures__/gmailWeb';

const EMAIL = 'fixture-user@gmail.com';
const ID = '18c0000000000001';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let fixture: GmailWebFixture;
let page: Page;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) => fixture.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-gmail-stars-'));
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
  fixture = createGmailWebFixture({ email: EMAIL });
  page = (await browser.newPage()).page;
  return async () => {
    await page.close().catch(() => undefined);
  };
});

const write = (id: string, starred: boolean) =>
  createGmailBrowserStarWriter(page, {
    origins: server.origins('google'),
    clock: systemClock,
    account: EMAIL,
    timeoutMs: 5_000,
  }).write({ nativeMessageId: id }, starred, new AbortController().signal);

describe('Gmail star writer through the page (D6)', { timeout: 30_000 }, () => {
  it('stars and unstars the last message of its thread through its row, without opening the thread', async () => {
    expect(await write(ID, true)).toEqual({ ok: true });
    expect(fixture.labels(ID)).toContain('STARRED');
    expect(await write(ID, false)).toEqual({ ok: true });
    expect(fixture.labels(ID)).not.toContain('STARRED');
    // The thread stayed closed: the message is still unread.
    expect(fixture.labels(ID)).toEqual(['INBOX', 'UNREAD']);
    expect(fixture.writes()).toEqual(['labels.modify', 'labels.modify']);
  });

  it('stars an earlier message of a read thread through the thread view', async () => {
    // 18c0000000000002 is the first of 2 messages in its thread; the thread has no unread message.
    expect(await write('18c0000000000002', true)).toEqual({ ok: true });
    expect(fixture.labels('18c0000000000002')).toContain('STARRED');
    expect(fixture.labels('18c0000000000003')).not.toContain('STARRED');
    expect(await write('18c0000000000002', false)).toEqual({ ok: true });
    expect(fixture.labels('18c0000000000002')).not.toContain('STARRED');
    expect(fixture.writes()).toEqual(['labels.modify', 'labels.modify']);
  });

  it('refuses an earlier message of a thread with an unread message, before it opens the thread', async () => {
    fixture.add({
      ...fixture.message('18c0000000000003')!,
      id: '18c0000000000009',
      labelIds: ['INBOX', 'UNREAD'],
      internalDate: Date.now(),
    });
    expect(await write('18c0000000000002', true)).toEqual({ ok: false, failure: 'refused' });
    expect(fixture.labels('18c0000000000009')).toContain('UNREAD');
    expect(fixture.writes()).toEqual([]);
  });

  it('reports a missing confirmation as a failure and does not write again', async () => {
    fixture.ignoreNextLabelChange();
    expect(await write(ID, true)).toEqual({ ok: false, failure: 'interrupted' });
    expect(fixture.writes()).toEqual(['labels.modify']);
    expect(fixture.labels(ID)).not.toContain('STARRED');
  });

  it('reports a removed message, a lost session and an invalid id without a label change', async () => {
    expect(await write('18cffffffffffff0', true)).toEqual({ ok: false, failure: 'gone' });
    expect(await write('-flag', true)).toEqual({ ok: false, failure: 'refused' });
    fixture.setSignedIn(false);
    expect(await write(ID, true)).toEqual({ ok: false, failure: 'consent' });
    expect(fixture.labels(ID)).not.toContain('STARRED');
  });

  it('writes nothing when the page shows another identity than the account (review 14.1, finding 2)', async () => {
    fixture = createGmailWebFixture({ email: EMAIL, identity: () => ({ email: 'someone-else@gmail.com' }) });
    expect(await write(ID, true)).toEqual({ ok: false, failure: 'consent' });
    expect(fixture.writes()).toEqual([]);
    expect(fixture.labels(ID)).not.toContain('STARRED');
  });

  it('makes no state-changing request of its own: the reads only', () => {
    expect(() => assertGmailStarCall('POST', '/sync/u/0/i/s')).toThrow();
    expect(() => assertGmailStarCall('GET', '/mail/u/0/?view=om&th=1')).toThrow();
    expect(() => assertGmailStarCall('POST', '/sync/u/0/i/bv')).not.toThrow();
    expect(() => assertGmailStarCall('POST', '/sync/u/0/i/fd')).not.toThrow();
    expect(() => assertGmailStarCall('GET', '/mail/u/0/?ui=2&ik=k&view=att&th=1&attid=0&disp=comp')).not.toThrow();
  });
});
