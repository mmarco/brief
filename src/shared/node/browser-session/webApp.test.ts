import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { attachBrowser, type AttachedBrowser, type Page } from './attach';
import type { Pacer } from './pacing';
import { startTestChromium, type TestChromium } from './testing/chromium';
import { startFixturePageServer, type FixturePageServer, type FixtureReply } from './testing/fixturePageServer';
import { createWebAppSession, type WebAppErrors } from './webApp';

const PAGES = join(__dirname, 'testing', 'pages', 'observe');

/** The app page makes its own data call when it loads, as a provider's web app does. */
const APP_PAGE = `<!doctype html><html><body><script>
  fetch('/api/list?page=1', { headers: { accept: 'application/json' } });
</script></body></html>`;

let server: FixturePageServer;
let chromium: TestChromium;
let profileDir: string;
let browser: AttachedBrowser;
/** The page whose next calls the page drops, and the calls still to drop. */
let current: { page: Page | null; drops: number } = { page: null, drops: 0 };
/** The requests that the server never answered, and whether the page gave each up. */
const hangs: Array<{ path: string; closed: boolean }> = [];

const html = (body: string): FixtureReply => ({ status: 200, type: 'text/html; charset=utf-8', body });
const json = (value: unknown): FixtureReply => ({ status: 200, type: 'application/json', body: JSON.stringify(value) });

beforeAll(async () => {
  server = await startFixturePageServer(PAGES, {
    route: async (req) => {
      const path = new URL(req.path, 'http://fixture.invalid').pathname;
      if (path === '/app') return html(APP_PAGE);
      // A signed-out app page that sends the visitor to the sign-in origin from its own script, after the page loaded
      // and before its data call, as Outlook on the web does.
      if (path === '/app-to-sign-in')
        return html(`<!doctype html><html><body><script>
          setTimeout(() => { location.href = ${JSON.stringify(`${server.origins('google').signIn}/signin`)}; }, 200);
        </script></body></html>`);
      if (path === '/api/hang' || path === '/bytes/hang') {
        // The server never answers: the request ends only when the page gives it up.
        const seen = { path, closed: false };
        hangs.push(seen);
        await new Promise<void>((resolve) => {
          if (req.closed?.aborted) resolve();
          else req.closed?.addEventListener('abort', () => resolve(), { once: true });
        });
        seen.closed = true;
        return undefined;
      }
      if (path === '/api/list') return json({ ok: true });
      if (path === '/api/call') {
        if (current.drops > 0 && current.page) {
          current.drops--;
          // The request reached the server. The page now stops it before the answer, so the in-page dispatch throws.
          await current.page.evaluate('window.stop()').catch(() => undefined);
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
        return json({ ok: true, done: true });
      }
      return undefined;
    },
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-webapp-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

const pacer: Pacer = { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined };

const errors: WebAppErrors = {
  throttled: (status) => new Error(`throttled ${status}`),
  unavailable: (status) => new Error(`unavailable ${String(status)}`),
};

const callRequests = (): number => server.requests().filter((r) => r.path.startsWith('/api/call')).length;

async function sessionOn(maxAttempts: number | undefined) {
  const { page } = await browser.newPage();
  current = { page, drops: 1 };
  const session = createWebAppSession(page, {
    origin: server.origins('google').app.mail,
    entry: '/app',
    observe: { method: 'GET', path: '/api/list' },
    pacer,
    signal: new AbortController().signal,
    assertCall: () => undefined,
    where: 'fixture.app',
    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
  });
  await session.open();
  return { page, session };
}

it('allows a slow first document without navigating the import tab twice', async () => {
  const { page } = await browser.newPage();
  try {
    const go = vi.spyOn(page, 'goto');
    const session = createWebAppSession(page, {
      origin: server.origins('google').app.mail,
      entry: '/app',
      observe: { method: 'GET', path: '/api/list' },
      pacer,
      signal: new AbortController().signal,
      assertCall: () => {},
      where: 'fixture.app',
    });
    await session.open();
    expect(go).toHaveBeenCalledTimes(1);
    expect(go.mock.calls[0]?.[1]?.timeout).toBe(45_000);
  } finally {
    await page.close();
  }
}, 30000);

it('treats an unobserved startup request as temporary without issuing a service call', async () => {
  const { page } = await browser.newPage();
  try {
    const session = createWebAppSession(page, {
      origin: server.origins('google').app.mail,
      entry: '/app',
      observe: { method: 'GET', path: '/never' },
      observeTimeoutMs: 400,
      pacer,
      signal: new AbortController().signal,
      assertCall: () => {},
      where: 'fixture.app',
    });
    await expect(session.open()).rejects.toMatchObject({ code: 'source-check-failed' });
  } finally {
    await page.close();
  }
}, 30000);

describe.skipIf(process.platform === 'win32')('createWebAppSession().call after a dropped page', () => {
  it('with maxAttempts 1, sends the call once and throws when the page drops it after the request left', async () => {
    const before = callRequests();
    const { page, session } = await sessionOn(1);
    await expect(session.call({ path: '/api/call', method: 'POST', json: { text: 'once' } }, errors)).rejects.toThrow(
      'unavailable null',
    );
    // Give a repeat, if any, the time to reach the server.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(callRequests() - before).toBe(1);
    await page.close();
  }, 30_000);

  it('with the default attempts, loads the app again and repeats a read once', async () => {
    const before = callRequests();
    const { page, session } = await sessionOn(undefined);
    const response = await session.call({ path: '/api/call', method: 'GET' }, errors);
    expect(response.status).toBe(200);
    expect(response.json).toEqual({ ok: true, done: true });
    expect(callRequests() - before).toBe(2);
    await page.close();
  }, 30_000);
});

describe.skipIf(process.platform === 'win32')('createWebAppSession() reads that never answer', () => {
  async function session(signal = new AbortController().signal) {
    const { page } = await browser.newPage();
    const s = createWebAppSession(page, {
      origin: server.origins('google').app.mail,
      entry: '/app',
      observe: { method: 'GET', path: '/api/list' },
      pacer,
      signal,
      assertCall: () => undefined,
      where: 'fixture.app',
      callTimeoutMs: 300,
    });
    await s.open();
    return { page, s };
  }
  /** The account's page lease as `withAccountPage` holds it: released when the run settles. */
  function lease() {
    const held = { now: false };
    const run = async <T>(work: () => Promise<T>): Promise<T> => {
      held.now = true;
      try {
        return await work();
      } finally {
        held.now = false;
      }
    };
    return { held, run };
  }

  // Value: protects=a read that never completes ends as the caller's retryable error (not needs-update, not sign-in-needed) at its time limit, sent once, and the account's page lease is released; fails_when=the read holds the lease until the worker's progress deadline, or reads as a changed app; why_new=second review pass 2026-12-07 (in-page calls have no timeout); seam=none
  it('ends a read that never answers with the retryable error, once, and frees the lease', async () => {
    const { page, s } = await session();
    const l = lease();
    const before = hangs.length;
    const outcome = (await l
      .run(() => s.call({ path: '/api/hang', method: 'GET' }, errors))
      .catch((error: unknown) => error)) as Error;
    expect(outcome.message).toBe('unavailable null');
    expect(l.held.now).toBe(false);
    expect(hangs.length - before).toBe(1);
    await expect.poll(() => hangs.at(-1)?.closed, { timeout: 5_000 }).toBe(true);

    const bytes = (await l.run(() => s.fetchBytes('/bytes/hang', errors)).catch((error: unknown) => error)) as Error;
    expect(bytes.message).toBe('unavailable null');
    expect(l.held.now).toBe(false);
    expect(hangs.length - before).toBe(2);
    await page.close();
  }, 30_000);

  // Value: protects=an abort of the run ends an in-flight read promptly with the abort, not with a provider error; fails_when=the read ignores the run's signal; why_new=second review pass 2026-12-07; seam=none
  it('ends a read promptly at an abort of the run', async () => {
    const controller = new AbortController();
    const { page, s } = await session(controller.signal);
    const before = hangs.length;
    const outcome = s.call({ path: '/api/hang', method: 'GET' }, errors).catch((error: unknown) => error as Error);
    await expect.poll(() => hangs.length, { timeout: 5_000 }).toBe(before + 1);
    const aborted = Date.now();
    controller.abort();
    expect(((await outcome) as Error).name).toBe('AbortError');
    expect(Date.now() - aborted).toBeLessThan(1_000);
    await page.close();
  }, 30_000);
});

describe.skipIf(process.platform === 'win32')('createWebAppSession().open with an account read', () => {
  async function openWith(shown: string | null | Array<string | null>, offline = false) {
    const { page } = await browser.newPage();
    if (offline) await page.route('**/app', (route) => route.abort('internetdisconnected'));
    const answers = Array.isArray(shown) ? [...shown] : null;
    const session = createWebAppSession(page, {
      origin: server.origins('google').app.mail,
      entry: '/app',
      observe: { method: 'GET', path: '/api/list' },
      account: {
        address: 'Owner@Example.com',
        read: async () => (answers ? (answers.shift() ?? null) : (shown as string | null)),
      },
      pacer,
      signal: new AbortController().signal,
      assertCall: () => undefined,
      where: 'fixture.app',
    });
    try {
      return await session.open().then(
        () => 'opened',
        (error: unknown) => (error instanceof Error ? error.name : 'Error'),
      );
    } finally {
      await page.close();
    }
  }

  it('opens when the read gives the account address, in any case', async () => {
    expect(await openWith('owner@example.COM')).toBe('opened');
  }, 30_000);

  it('refuses a sibling account without declaring the expected account signed out', async () => {
    expect(await openWith('other@example.com')).toBe('OtherAccountShownError');
  }, 30_000);

  it('keeps a failed first navigation eligible for a retry', async () => {
    expect(await openWith(null, true)).toBe('AppPageUnavailableError');
  }, 30_000);

  it('throws BrowserNeedsUpdateError when the read gives no address', async () => {
    expect(await openWith(null)).toBe('BrowserNeedsUpdateError');
  }, 30_000);

  // Value: protects=the 4 apps of a Google account: 1 load of the app page that did not finish (no account shown yet, a
  // navigation that failed, a call not seen in time) loads the page again before the account goes to "Brief needs an
  // update"; fails_when=1 slow load stops every app of the account until the next check; why_new=real app re-run
  // 2026-12-07 (Google account 0 went to needs-update at gdrive.app, and the runner read the same app at once); seam=none
  it('loads the app page again once before a page that did not finish is a changed app', async () => {
    expect(await openWith([null, 'owner@example.com'])).toBe('opened');
  }, 30_000);
});

describe.skipIf(process.platform === 'win32')('createWebAppSession().open on a signed-out app', () => {
  // Value: protects=a signed-out Outlook account shows "sign in again", and a send stops as reconnect-needed;
  // fails_when=a script redirect to the sign-in origin after the page loaded reads as "App did not load" (a passing
  // failure that the scheduler repeats) and a draft save ends as an unknown outcome; why_new=live send run 2026-12-17
  // (Outlook on the web went to login.microsoftonline.com while Brief waited for the app's call); seam=none
  it('throws BrowserSignInNeededError when the page goes to the sign-in origin before the app call', async () => {
    const { page } = await browser.newPage();
    const session = createWebAppSession(page, {
      origin: server.origins('google').app.mail,
      signInOrigin: server.origins('google').signIn,
      entry: '/app-to-sign-in',
      observe: { method: 'GET', path: '/api/list' },
      observeTimeoutMs: 3_000,
      pacer,
      signal: new AbortController().signal,
      assertCall: () => undefined,
      where: 'fixture.app',
    });
    try {
      const outcome = await session.open().then(
        () => 'opened',
        (error: unknown) => (error instanceof Error ? error.name : 'Error'),
      );
      expect(outcome).toBe('BrowserSignInNeededError');
    } finally {
      await page.close();
    }
  }, 30_000);
});
