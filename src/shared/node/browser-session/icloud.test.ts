/**
 * The time limit and the abort of the iCloud session's in-page calls (second review pass 2026-12-07, open row "Shared
 * in-page calls (iCloud)"): a read that never answers ends with the retryable `IcloudUnavailableError` and the page
 * aborts its fetch; an abort ends a call at once.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { attachBrowser, type AttachedBrowser, type Page } from './attach';
import { systemClock } from './clock';
import { createIcloudSession, icloudContextOf, IcloudUnavailableError, type IcloudSessionOptions } from './icloud';
import { createPacer } from './pacing';
import { startTestChromium, type TestChromium } from './testing/chromium';
import { startFixturePageServer, type FixturePageServer } from './testing/fixturePageServer';
import { createIcloudSessionFixture } from './testing/icloudFixture';

const ME = 'ada@icloud.example';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let page: Page;

/** The requests to a `/hang` path, and whether the page gave each up. */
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

beforeAll(async () => {
  const session = createIcloudSessionFixture({ account: () => ME });
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: async (request) => {
      const own = await session.route(request);
      if (own) return own;
      const path = new URL(request.path, 'http://fixture.invalid').pathname;
      if (path.endsWith('/hang')) return hang(path, request.closed);
      if (path === '/service/ok') return { status: 200, type: 'application/json', body: '{"ok":true}' };
      return undefined;
    },
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-icloud-session-'));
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
  page = (await browser.newPage()).page;
  return async () => void (await page.close().catch(() => undefined));
});

const session = (o: Partial<IcloudSessionOptions> = {}) =>
  createIcloudSession(page, {
    origins: server.origins('apple'),
    account: ME,
    pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
    signal: new AbortController().signal,
    assertCall: () => undefined,
    where: 'icloud.test',
    callTimeoutMs: 300,
    ...o,
  });
const last = () => hangs.at(-1);

describe.skipIf(process.platform === 'win32')('the time limit and the abort of an iCloud in-page call', () => {
  // Value: protects=an iCloud read that never answers ends at its time limit with the source's retryable error, so the account's page lease is not held until the worker's progress deadline, and the page aborts its own fetch; fails_when=the session waits for ever, retries the call, or gives needs-update or sign-in-needed; why_new=second review pass 2026-12-07 (open row "Shared in-page calls (iCloud)"); seam=none
  it('ends a service call that never answers at its time limit with a retryable error, once', async () => {
    const s = session();
    await s.open();
    const before = hangs.length;
    const started = Date.now();
    const error = await s.call('contacts', { method: 'GET', path: '/service/hang' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(IcloudUnavailableError);
    expect(error).toMatchObject({ code: 'icloud-unavailable', status: null });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(hangs.length).toBe(before + 1);
    expect(last()?.path).toBe('/service/hang');
    await expect.poll(() => last()?.closed, { timeout: 5_000 }).toBe(true);
    // The page is free: the next call answers.
    expect((await s.call('contacts', { method: 'GET', path: '/service/ok' })).json).toEqual({ ok: true });
  }, 30_000);

  // Value: protects=the byte reads of the iCloud session (Mail attachments, Notes assets) end at their time limit with the retryable error; fails_when=a byte read waits for ever or is repeated; why_new=second review pass 2026-12-07; seam=none
  it('ends a byte read and an asset read that never answer at their time limit', async () => {
    const s = session();
    const origin = server.origins('apple').app.icloud!;
    let before = hangs.length;
    await expect(s.bytes('mccgateway', '/bytes/hang', {})).rejects.toMatchObject({
      name: 'IcloudUnavailableError',
      status: null,
    });
    expect(hangs.length).toBe(before + 1);
    await expect.poll(() => last()?.closed, { timeout: 5_000 }).toBe(true);
    before = hangs.length;
    await expect(s.asset(`${origin}/asset/hang`)).rejects.toMatchObject({ name: 'IcloudUnavailableError' });
    expect(hangs.length).toBe(before + 1);
    await expect.poll(() => last()?.closed, { timeout: 5_000 }).toBe(true);
  }, 30_000);

  // Value: protects=an abort of the run ends an iCloud call at once and the page gives up its fetch; fails_when=the session ignores the run's abort signal during a call; why_new=second review pass 2026-12-07; seam=none
  it('ends a call promptly at an abort, and the page aborts its own fetch', async () => {
    const controller = new AbortController();
    const s = session({ signal: controller.signal, callTimeoutMs: 60_000 });
    await s.open();
    const before = hangs.length;
    const outcome = s.call('contacts', { method: 'GET', path: '/service/hang' }).catch((e: unknown) => e);
    await expect.poll(() => hangs.length, { timeout: 5_000 }).toBe(before + 1);
    const aborted = Date.now();
    controller.abort();
    expect(await outcome).toMatchObject({ name: 'AbortError' });
    expect(Date.now() - aborted).toBeLessThan(1_000);
    await expect.poll(() => last()?.closed, { timeout: 5_000 }).toBe(true);
  }, 30_000);
});

it('distinguishes an incompatible shared identity response from an unreachable service', () => {
  expect(() => icloudContextOf({ status: 200, query: '', body: {} }, ME, [])).toThrowError(
    expect.objectContaining({ code: 'needs-update' }),
  );
  expect(() => icloudContextOf(null, ME, [])).toThrowError(expect.objectContaining({ code: 'icloud-unavailable' }));
});
