import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { attachBrowser, type AttachedBrowser } from '../../shared/node/browser-session/attach';
import { TEST_CHROMIUM_ARGS, testChromiumPath } from '../../shared/node/browser-session/testing/chromium';
import { systemClock } from './clock';
import { browserProfileDir } from './profile';
import { closeAllTabs, restoreOnStartupIsOn } from './restore';
import { BrowserRuntime, type BrowserProcess } from './runtime';

/** A fixture page that sets a session-only cookie (no Expires, no Max-Age) and shows the cookies it receives. */
let server: Server;
let origin: string;
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/set') {
      res.setHeader('Set-Cookie', 'brief_session=kept; Path=/; HttpOnly');
      res.end('<title>set</title>');
      return;
    }
    res.setHeader('Content-Type', 'text/plain');
    res.end(`cookie=${req.headers.cookie ?? ''}`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  origin = `http://127.0.0.1:${address.port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe.skipIf(process.platform === 'win32')('restore on startup with the test Chromium', () => {
  let userData: string;
  let runtime: BrowserRuntime;
  let processes: BrowserProcess[];
  const attachments: AttachedBrowser[] = [];

  const newRuntime = (): BrowserRuntime =>
    new BrowserRuntime({
      executablePath: testChromiumPath(),
      userData,
      spawn: (command, args, options) => {
        const child = spawn(command, args, options);
        processes.push(child);
        return child;
      },
      clock: systemClock,
      extraArgs: TEST_CHROMIUM_ARGS,
    });

  const attach = async (): Promise<AttachedBrowser> => {
    const endpoint = runtime.endpoint();
    if (!endpoint) throw new Error('Chrome is not running');
    const attached = await attachBrowser(endpoint);
    attachments.push(attached);
    return attached;
  };

  afterEach(async () => {
    for (const attached of attachments.splice(0)) await attached.close().catch(() => undefined);
    await runtime?.stop();
    rmSync(userData, { recursive: true, force: true });
  });

  it('turns restore-on-startup on in a new profile', async () => {
    userData = mkdtempSync(join(tmpdir(), 'brief-restore-'));
    processes = [];
    runtime = newRuntime();
    await runtime.start('hidden');
    await runtime.stop();
    expect(restoreOnStartupIsOn(browserProfileDir(userData))).toBe(true);
  }, 90_000);

  it('keeps a session-only cookie over a stop and a start, and restores no page', async () => {
    // Spec: scenario "No pages are restored".
    userData = mkdtempSync(join(tmpdir(), 'brief-restore-'));
    processes = [];
    runtime = newRuntime();
    await runtime.start('hidden');
    const first = await attach();
    const { page } = await first.newPage();
    await page.goto(`${origin}/set`);
    await page.goto(`${origin}/read`);
    expect(await page.textContent('body')).toBe('cookie=brief_session=kept');
    await first.close();

    await runtime.stop();
    await runtime.start('hidden');
    const second = await attach();
    expect(await second.pages()).toEqual([]);

    const { page: again } = await second.newPage();
    await again.goto(`${origin}/read`);
    expect(await again.textContent('body')).toBe('cookie=brief_session=kept');
  }, 90_000);

  it('closes the pages a crashed run left before it returns from start', async () => {
    userData = mkdtempSync(join(tmpdir(), 'brief-restore-'));
    processes = [];
    runtime = newRuntime();
    await runtime.start('hidden');
    const first = await attach();
    for (let i = 0; i < 2; i++) {
      const { page } = await first.newPage();
      await page.goto(`${origin}/read?tab=${i}`);
    }
    await first.close();
    const crashed = processes[0];
    if (!crashed) throw new Error('no process');
    const gone = new Promise<void>((resolve) => crashed.once('exit', () => resolve()));
    crashed.kill('SIGKILL');
    await gone;
    expect(runtime.mode()).toBe('stopped');

    await runtime.start('hidden');
    const second = await attach();
    expect(await second.pages()).toEqual([]);
  }, 90_000);

  it('closeAllTabs closes every page and counts them', async () => {
    userData = mkdtempSync(join(tmpdir(), 'brief-restore-'));
    processes = [];
    runtime = newRuntime();
    await runtime.start('hidden');
    const attached = await attach();
    await attached.newPage();
    await attached.newPage();
    expect(await closeAllTabs(attached)).toBe(2);
    expect(await attached.pages()).toEqual([]);
  }, 90_000);
});

describe('closeAllTabs on a fake browser', () => {
  const fakeBrowser = (urls: string[]) => {
    const open = urls.map((url) => ({ url, closed: false }));
    const pageOf = (entry: { url: string; closed: boolean }) => ({
      page: {
        url: () => entry.url,
        close: async () => void (entry.closed = true),
      } as never,
      targetId: entry.url,
    });
    return {
      open,
      browser: {
        pages: async () => open.filter((e) => !e.closed).map(pageOf),
        newPage: async () => {
          const entry = { url: 'about:blank', closed: false };
          open.push(entry);
          return pageOf(entry);
        },
      } as unknown as AttachedBrowser,
    };
  };
  it('closes every page for a hidden start, also the tabs that a visible session left', async () => {
    const { open, browser } = fakeBrowser(['https://mail.example/a']);
    expect(await closeAllTabs(browser)).toBe(1);
    expect(open.filter((e) => !e.closed)).toEqual([]);
  });
});
