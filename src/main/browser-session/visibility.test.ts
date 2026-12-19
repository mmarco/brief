import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BrowserAccountKey } from '../../shared/web/browserSession';
import { TEST_CHROMIUM_ARGS, testChromiumPath } from '../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../shared/node/browser-session/testing/fixturePageServer';
import { createBrowserSession } from './index';
import { BrowserPageLeases, type PageLease } from './leases';
import { browserProfileDir } from './profile';
import { FakeBrowsers, FakeClock, FakeRuntime, headlessOnly, quitVisibleChrome } from './testing/fakes';
import { BrowserVisibility, type VisibleSessionEnd } from './visibility';

const google: BrowserAccountKey = { provider: 'google', accountKey: 'a@example.com' };
const slack: BrowserAccountKey = { provider: 'slack', accountKey: 'T0001' };
const outlook: BrowserAccountKey = { provider: 'microsoft', accountKey: 'c@example.com' };

function setup(o: { timeoutMs?: number } = {}) {
  const clock = new FakeClock();
  const runtime = new FakeRuntime();
  const browsers = new FakeBrowsers();
  const leases = new BrowserPageLeases({
    runtime,
    clock,
    idleStopMs: 60_000,
    isUsable: () => true,
    attach: browsers.attach,
  });
  const visibility = new BrowserVisibility({ runtime, leases, attach: browsers.attach, ...o });
  return { clock, runtime, browsers, leases, visibility };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const never = () => new AbortController().signal;

describe('BrowserVisibility.open', () => {
  it('reads hidden, starts Chrome visible on the tab addresses with no endpoint, and reads hidden after the quit', async () => {
    // Spec: "The user signs in manually in a visible window".
    const { runtime, visibility } = setup();
    const modes: string[] = [];
    const shown = visibility.open({
      urls: ['http://signin.google.localhost/a', 'http://signin.slack.localhost/b'],
      before: async () => {
        modes.push(`before:${runtime.mode()}`);
        return 7;
      },
      after: async (_browser, { before, ended }) => {
        modes.push(`after:${runtime.mode()}`);
        return { before, ended };
      },
    });
    await settle();
    expect(runtime.mode()).toBe('visible');
    expect(runtime.endpoint()).toBeNull();
    expect(runtime.visibleUrls).toEqual([['http://signin.google.localhost/a', 'http://signin.slack.localhost/b']]);
    runtime.quit();
    expect(await shown).toEqual({ before: 7, ended: 'closed' });
    expect(modes).toEqual(['before:hidden', 'after:hidden']);
    expect(runtime.starts).toEqual(['hidden', 'visible', 'hidden']);
    expect(runtime.mode()).toBe('hidden');
  });

  it('lets the request in flight settle before Chrome becomes visible', async () => {
    const { runtime, leases, visibility } = setup();
    const inFlight = await leases.acquire(google, never());
    const shown = visibility.open({ urls: ['about:blank'], after: async () => 'done' });
    await settle();
    expect(runtime.mode()).toBe('hidden');
    inFlight.release();
    await settle();
    expect(runtime.mode()).toBe('visible');
    runtime.quit();
    expect(await shown).toBe('done');
  });

  it('keeps a queued read and a queued write waiting while visible, and grants both after the hidden restart', async () => {
    // Spec: scenarios "Hidden work waits during a sign-in" and "Send while another account signs in".
    const { runtime, visibility, leases } = setup();
    const shown = visibility.open({ urls: ['about:blank'], after: async () => 'signed-in' });
    await settle();
    expect(runtime.mode()).toBe('visible');

    const granted: Array<{ account: string; mode: string; lease: PageLease }> = [];
    const failures: unknown[] = [];
    for (const account of [slack, outlook])
      void leases.acquire(account, never()).then(
        (lease) => granted.push({ account: account.provider, mode: runtime.mode(), lease }),
        (error: unknown) => failures.push(error),
      );
    await settle();
    expect(granted).toEqual([]);
    expect(failures).toEqual([]);

    runtime.quit();
    expect(await shown).toBe('signed-in');
    await settle();
    expect(failures).toEqual([]);
    expect(granted.map((entry) => entry.account).sort()).toEqual(['microsoft', 'slack']);
    expect(granted.every((entry) => entry.mode === 'hidden')).toBe(true);
    for (const entry of granted) entry.lease.release();
  });

  it('refuses a second visible session while one is open and lets the first continue', async () => {
    // Spec: scenario "Second sign-in of another provider".
    const { runtime, visibility } = setup();
    const shown = visibility.open({ urls: ['about:blank'], after: async () => 'first' });
    await settle();
    let secondRan = false;
    expect(
      await visibility.open({
        urls: ['about:blank'],
        after: async () => {
          secondRan = true;
        },
      }),
    ).toEqual({ kind: 'busy' });
    expect(secondRan).toBe(false);
    expect(runtime.visibleUrls).toHaveLength(1);
    runtime.quit();
    expect(await shown).toBe('first');
  });

  it('ends the visible Chrome on Cancel and on the timeout, then restarts hidden', async () => {
    // Spec: scenario "Cancel ends the sign-in window".
    const { runtime, visibility } = setup({ timeoutMs: 50 });
    const ended: VisibleSessionEnd[] = [];
    const after = async (_b: unknown, o: { ended: VisibleSessionEnd }) => void ended.push(o.ended);
    const cancel = new AbortController();
    const cancelled = visibility.open({ urls: ['about:blank'], signal: cancel.signal, after });
    await settle();
    cancel.abort();
    await cancelled;
    const byEnd = visibility.open({ urls: ['about:blank'], after });
    await settle();
    visibility.end();
    await byEnd;
    await visibility.open({ urls: ['about:blank'], after });
    expect(ended).toEqual(['cancelled', 'cancelled', 'timeout']);
    expect(runtime.mode()).toBe('hidden');
  });

  it('handles Cancel while Chrome starts before the window opens', async () => {
    const { runtime, visibility } = setup();
    const cancel = new AbortController();
    const start = runtime.startVisible.bind(runtime);
    vi.spyOn(runtime, 'startVisible').mockImplementation(async (urls) => {
      cancel.abort();
      return await start(urls);
    });
    const shown = vi.fn();
    const result = visibility.openSession({
      urls: ['about:blank'],
      signal: cancel.signal,
      shown,
      after: async (_browser, { ended }) => ended,
    });
    await settle();
    if (runtime.mode() === 'visible') runtime.quit();
    expect(shown).toHaveBeenCalledTimes(1);
    expect(await result).toMatchObject({ kind: 'ended', ended: 'cancelled' });
  });

  // Value: protects=the connect block shows the phase that main saw (clarify-source-connection-settings D1);
  // fails_when=`open` or `checking` is not reported, or comes in the wrong order; why_new=task 2.1; seam=none
  it('reports open when the visible Chrome started and checking when it ended, in this order', async () => {
    const { runtime, visibility } = setup();
    const phases: string[] = [];
    const shown = visibility.open({
      urls: ['about:blank'],
      onPhase: (phase) => phases.push(`${phase}:${runtime.mode()}`),
      after: async () => {
        phases.push('after');
        return 'done';
      },
    });
    await settle();
    expect(phases).toEqual(['open:visible']);
    runtime.quit();
    expect(await shown).toBe('done');
    expect(phases).toEqual(['open:visible', 'checking:stopped', 'after']);
  });

  it('returns closed, cancelled or timeout to its caller', async () => {
    const { runtime, visibility } = setup({ timeoutMs: 50 });
    const after = async () => 'value';
    const closed = visibility.openSession({ urls: ['about:blank'], after });
    await settle();
    runtime.quit();
    expect(await closed).toEqual({ kind: 'ended', ended: 'closed', value: 'value' });
    const cancel = new AbortController();
    const cancelled = visibility.openSession({ urls: ['about:blank'], signal: cancel.signal, after });
    await settle();
    cancel.abort();
    expect(await cancelled).toEqual({ kind: 'ended', ended: 'cancelled', value: 'value' });
    expect(await visibility.openSession({ urls: ['about:blank'], after })).toEqual({
      kind: 'ended',
      ended: 'timeout',
      value: 'value',
    });
  });

  it('starts no visible Chrome when the signal aborts while the hold waits, and reads nothing before', async () => {
    const { runtime, leases, visibility } = setup();
    const inFlight = await leases.acquire(google, never());
    const cancel = new AbortController();
    const phases: string[] = [];
    let beforeRan = false;
    const result = visibility.openSession({
      urls: ['about:blank'],
      signal: cancel.signal,
      onPhase: (phase) => phases.push(phase),
      before: async () => {
        beforeRan = true;
      },
      after: async (_b, { ended }) => ended,
    });
    await settle();
    cancel.abort();
    inFlight.release();
    expect(await result).toEqual({ kind: 'ended', ended: 'cancelled', value: 'cancelled' });
    expect(beforeRan).toBe(false);
    expect(runtime.visibleUrls).toEqual([]);
    expect(phases).toEqual([]);
    expect(runtime.mode()).toBe('hidden');
  });

  it('starts no visible Chrome when the signal aborts during the read before the window', async () => {
    const { runtime, visibility } = setup();
    const cancel = new AbortController();
    const phases: string[] = [];
    const result = await visibility.openSession({
      urls: ['about:blank'],
      signal: cancel.signal,
      onPhase: (phase) => phases.push(phase),
      before: async () => void cancel.abort(),
      after: async (_b, { ended }) => ended,
    });
    expect(result).toEqual({ kind: 'ended', ended: 'cancelled', value: 'cancelled' });
    expect(runtime.visibleUrls).toEqual([]);
    expect(phases).toEqual([]);
  });

  it('reports nothing for a busy call', async () => {
    const { runtime, visibility } = setup();
    const shown = visibility.open({ urls: ['about:blank'], after: async () => 'first' });
    await settle();
    const phases: string[] = [];
    expect(
      await visibility.openSession({
        urls: ['about:blank'],
        onPhase: (phase) => phases.push(phase),
        after: async () => 'second',
      }),
    ).toEqual({ kind: 'busy' });
    expect(phases).toEqual([]);
    runtime.quit();
    await shown;
  });

  it('restarts hidden and releases the hold when the reading after the close throws', async () => {
    const { runtime, visibility, leases } = setup();
    const shown = visibility.open({
      urls: ['about:blank'],
      after: async () => {
        throw new Error('read failed');
      },
    });
    await settle();
    runtime.quit();
    await expect(shown).rejects.toThrow('read failed');
    expect(runtime.mode()).toBe('hidden');
    expect(leases.busy()).toBe(false);
    const lease = await leases.acquire(google, never());
    lease.release();
    const again = visibility.open({ urls: ['about:blank'], after: async () => 'again' });
    await settle();
    runtime.quit();
    expect(await again).toBe('again');
  });
});

let server: FixturePageServer;
beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-repair-pages'), {
    route: ({ path }) => ({ type: 'text/html; charset=utf-8', body: `<!doctype html><title>${path}</title>` }),
  });
});
afterAll(() => server.close());

/** The command lines of the browser processes of `userData`'s profile (no helper process). */
function chromeCommandLines(userData: string): string[] {
  const out = execFileSync('ps', ['-axww', '-o', 'command='], { encoding: 'utf8' });
  return out
    .split('\n')
    .filter((line) => line.includes(`--user-data-dir=${browserProfileDir(userData)}`) && !line.includes('--type='));
}

describe.skipIf(process.platform === 'win32')('BrowserVisibility.open on the test Chromium', () => {
  it('starts 1 Chrome with no DevTools endpoint on the tab addresses, holds hidden work, and closes its tabs at the hidden restart', async () => {
    // Spec: scenarios "One tab for each account", "Hidden work resumes after repair" and "No pages are restored".
    const userData = mkdtempSync(join(tmpdir(), 'brief-repair-visibility-'));
    const visibleUrls: Array<readonly string[]> = [];
    const session = createBrowserSession({
      userData,
      executablePath: testChromiumPath(),
      extraArgs: TEST_CHROMIUM_ARGS,
      isUsable: () => true,
      idleStopMs: 600_000,
      origins: server.origins,
      runtimeAdapter: (base) => {
        const port = headlessOnly(base);
        return { ...port, startVisible: (urls) => (visibleUrls.push(urls), port.startVisible(urls)) };
      },
    });
    const urls = [
      `${server.origins('google').app.mail}/a`,
      `${server.origins('google').app.mail}/b`,
      `${server.origins('slack').app.client}/c`,
    ];
    try {
      const granted: string[] = [];
      const failures: unknown[] = [];
      const queued: Array<Promise<void>> = [];
      const shown = session.visibility.open({
        urls,
        after: async (browser) => (await browser.pages()).map(({ page }) => page.url()),
      });
      await quitVisibleChromeWhen(userData, async () => {
        expect(session.runtime.mode()).toBe('visible');
        expect(session.runtime.endpoint()).toBeNull();
        const lines = chromeCommandLines(userData);
        expect(lines).toHaveLength(1);
        expect(lines[0]).not.toContain('--remote-debugging');
        expect(lines[0]).not.toContain('--enable-automation');
        // 1 visible start for every tab. Headless (tests only) opens the first address only.
        expect(visibleUrls).toEqual([urls]);
        expect(lines[0]).toContain(urls[0]);
        // Hidden work of 2 other accounts waits and does not fail.
        for (const account of [outlook, { provider: 'whatsapp' as const, accountKey: 'whatsapp:+15550001' }])
          queued.push(
            session.leases.acquire(account, never()).then(
              (lease) => {
                granted.push(`${account.provider}:${session.runtime.mode()}`);
                lease.release();
              },
              (error: unknown) => void failures.push(error),
            ),
          );
        await settle();
        expect(granted).toEqual([]);
      });
      // The hidden restart closed the tabs that the visible Chrome left.
      expect(await shown).toEqual([]);
      await Promise.all(queued);
      expect(failures).toEqual([]);
      expect(granted.sort()).toEqual(['microsoft:hidden', 'whatsapp:hidden']);
      expect(session.runtime.mode()).toBe('hidden');
    } finally {
      await session.shutdown();
      rmSync(userData, { recursive: true, force: true });
    }
  }, 90_000);
});

/** Waits until the visible Chrome runs, runs `check`, and then the user quits the visible Chrome. */
async function quitVisibleChromeWhen(userData: string, check: () => Promise<void>): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (chromeCommandLines(userData).every((line) => line.includes('--remote-debugging-port'))) {
    if (Date.now() > deadline) throw new Error('the visible Chrome did not start');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // The visible Chrome loads its tabs, which the restart must close.
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  await check();
  await quitVisibleChrome(userData);
}
