/**
 * Test doubles of the browser session in main: a clock that tests advance by hand, a runtime that starts no
 * process, and an attachment whose pages are plain objects.
 */
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { Page } from 'playwright-core';
import type { AttachedBrowser } from '../../../shared/node/browser-session/attach';
import type { Clock } from '../clock';
import { browserProfileDir } from '../profile';
import type { BrowserMode, BrowserRuntime } from '../runtime';
import type { BrowserRuntimePort } from '../index';

export class FakeClock implements Clock {
  private time = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  private next = 1;

  now(): number {
    return this.time;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.time + ms, fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  pending(): number {
    return this.timers.size;
  }
  /** Moves the time forward and runs every timer that is due, in time order. */
  advance(ms: number): void {
    const until = this.time + ms;
    for (;;) {
      const due = [...this.timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.time = due[1].at;
      due[1].fn();
    }
    this.time = until;
  }
}

/**
 * A runtime that counts its starts and stops. Every hidden start gives a new endpoint, as a real Chrome start does. A
 * visible start has no endpoint and runs until `quit` (the user quits Chrome) or `stop`.
 */
export class FakeRuntime {
  starts: BrowserMode[] = [];
  stops = 0;
  /** The tab addresses of each visible start. */
  visibleUrls: Array<readonly string[]> = [];
  private current: { mode: BrowserMode; endpoint: string | null; exit?: () => void } | null = null;

  async start(mode: 'hidden'): Promise<{ endpoint: string }> {
    if (this.current?.mode === mode && this.current.endpoint) return { endpoint: this.current.endpoint };
    this.stopNow();
    const endpoint = `ws://127.0.0.1:1/devtools/browser/${this.starts.length + 1}`;
    this.current = { mode, endpoint };
    this.starts.push(mode);
    return { endpoint };
  }
  async startVisible(urls: readonly string[]): Promise<{ exited: Promise<void> }> {
    this.stopNow();
    let exit!: () => void;
    const exited = new Promise<void>((resolve) => (exit = resolve));
    this.current = { mode: 'visible', endpoint: null, exit };
    this.starts.push('visible');
    this.visibleUrls.push(urls);
    return { exited };
  }
  /** The user quits the visible Chrome. */
  quit(): void {
    const current = this.current;
    if (current?.mode !== 'visible') return;
    this.current = null;
    current.exit?.();
  }
  /** Counts the stops that a caller asked for, not the stop of a change of mode. */
  async stop(): Promise<void> {
    if (this.current) this.stops += 1;
    this.stopNow();
  }
  private stopNow(): void {
    const current = this.current;
    this.current = null;
    current?.exit?.();
  }
  endpoint(): string | null {
    return this.current?.endpoint ?? null;
  }
  mode(): 'stopped' | BrowserMode {
    return this.current?.mode ?? 'stopped';
  }
}

/**
 * A page with `goto`, `url`, `close` and its `close` event. Its in-page reads find a signed-out provider, as the app
 * page of a profile with no session shows.
 */
function fakePage(targetId: string, onClose: () => void): Page {
  const events = new EventEmitter();
  let closed = false;
  let address = 'about:blank';
  const page = {
    targetId,
    goto: async (url: string) => {
      address = url;
      return null;
    },
    url: () => address,
    on: (event: string, listener: () => void) => events.on(event, listener),
    once: (event: string, listener: () => void) => events.once(event, listener),
    isClosed: () => closed,
    evaluate: async () => ({ kind: 'signed-out' }),
    waitForTimeout: async () => undefined,
    close: async () => {
      if (closed) return;
      closed = true;
      onClose();
      events.emit('close');
    },
  };
  return page as unknown as Page;
}

/** Fake attachments: one shared page list for each endpoint, as one Chrome has. */
export class FakeBrowsers {
  readonly pagesByEndpoint = new Map<string, Array<{ page: Page; targetId: string }>>();
  attaches = 0;
  private nextTarget = 1;

  attach = async (endpoint: string): Promise<AttachedBrowser> => {
    this.attaches += 1;
    const list = this.pagesByEndpoint.get(endpoint) ?? [];
    this.pagesByEndpoint.set(endpoint, list);
    return {
      pageByTarget: async (targetId) => {
        const found = list.find((entry) => entry.targetId === targetId);
        if (!found) throw new Error(`the browser has no page with target ${targetId}`);
        return found.page;
      },
      newPage: async () => {
        const targetId = String(this.nextTarget++).padStart(32, '0');
        const page = fakePage(targetId, () => {
          const index = list.findIndex((entry) => entry.targetId === targetId);
          if (index >= 0) list.splice(index, 1);
        });
        list.push({ page, targetId });
        return { page, targetId };
      },
      pages: async () => [...list],
      close: async () => undefined,
      quitBrowser: async () => undefined,
    };
  };

  pageCount(endpoint: string | null): number {
    return endpoint ? (this.pagesByEndpoint.get(endpoint)?.length ?? 0) : 0;
  }
}

/**
 * A real runtime whose visible sessions run headless, so a test opens no window on the screen. The visible Chrome
 * still has no DevTools endpoint: the test plays the user with the fixture's sign-in and `quitVisibleChrome`.
 */
export function headlessOnly(base: BrowserRuntime): BrowserRuntimePort {
  return {
    start: (mode) => base.start(mode),
    startVisible: (urls) => base.startVisible(urls, { headless: true }),
    stop: () => base.stop(),
    endpoint: () => base.endpoint(),
    mode: () => base.mode(),
  };
}

/** The browser process of the Chrome on `<userData>/browser-profile` that has no DevTools endpoint: the visible one. */
export function visibleChromePid(userData: string): number | null {
  const profile = `--user-data-dir=${browserProfileDir(userData)}`;
  if (process.platform === 'win32') {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name = 'chrome.exe'\" | ForEach-Object { if ($_.CommandLine -notmatch '--(type=|remote-debugging-port)' -and ($_.CommandLine -replace '\"','') -match ([regex]::Escape($env:BRIEF_TEST_CHROME_ARGUMENT) + '(?=\\s|$)')) { $_.ProcessId } }",
      ],
      { encoding: 'utf8', windowsHide: true, env: { ...process.env, BRIEF_TEST_CHROME_ARGUMENT: profile } },
    );
    const pid = Number(out.trim());
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  }
  const out = execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' });
  for (const line of out.split('\n')) {
    if (!line.includes(profile) || line.includes('--type=') || line.includes('--remote-debugging-port')) continue;
    const pid = Number(/^\s*(\d+)/.exec(line)?.[1]);
    if (Number.isInteger(pid) && pid > 0) return pid;
  }
  return null;
}

/** Waits until the visible Chrome runs on `<userData>/browser-profile`, and returns its process id. */
export async function waitForVisibleChrome(userData: string, timeoutMs = 30_000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const pid = visibleChromePid(userData);
    if (pid !== null) return pid;
    if (Date.now() > deadline) throw new Error('no visible Chrome runs on the profile');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * The user quits the visible Chrome: its browser process gets SIGTERM, which quits Chrome as the user's quit does.
 * Waits until the visible Chrome runs and until it ended, up to `timeoutMs`. A Chrome that is still starting can miss
 * the signal, so it gets it again every second.
 */
export async function quitVisibleChrome(userData: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const wait = () => new Promise((resolve) => setTimeout(resolve, 50));
  const pid = await waitForVisibleChrome(userData, timeoutMs);
  let sent = 0;
  while (alive(pid)) {
    if (Date.now() > deadline) throw new Error('the visible Chrome did not quit');
    if (Date.now() - sent >= 1_000) {
      try {
        if (process.platform === 'win32') {
          if (visibleChromePid(userData) !== pid) return;
          execFileSync(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process -Id ' + pid + ').CloseMainWindow()'],
            { windowsHide: true },
          );
        } else process.kill(pid, 'SIGTERM');
      } catch {
        // It ended just now.
      }
      sent = Date.now();
    }
    await wait();
  }
}
