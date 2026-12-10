/**
 * Starts and stops the one Brief-owned Chrome (add-browser-session-sources D1, D2, D3, D8). Main is the only owner.
 * Start and stop run one at a time. A start first stops an orphan hidden Chrome that an earlier run of Brief left on
 * the profile (`orphan.ts`). It never stops a visible window there: then the start fails and is tried again later. A
 * hidden start records Chrome's process id beside the profile until Chrome exits.
 *
 * - Hidden: the installed Chrome on `<userData>/browser-profile`, headless, with a loopback DevTools endpoint on a
 *   random port. Brief reads that port from the profile's `DevToolsActivePort` file. Every hidden start and every
 *   hidden stop closes all tabs (D4), so a start restores cookies and no pages, also the pages that a visible
 *   session left. Its life is tied to Brief's process (D4): Chrome also gets a DevTools pipe on fds 3 and 4
 *   (`HIDDEN_SPAWN`), which Brief holds and never uses. When Brief's process ends without a clean stop, such as a
 *   crash or SIGKILL, the pipe closes and Chrome quits.
 * - Visible (a sign-in, D3): the same profile with no DevTools endpoint, no pipe and no automation switch, on the tab
 *   addresses of the command line. Brief cannot see inside it. It ends when the user quits it, or when Brief ends the
 *   process (Cancel, a timeout or Brief's quit). On macOS, closing the last window does not quit Chrome, so Brief ends
 *   the process when its last window closed (`watchWindows`). It is the user's window, so it is detached
 *   (`VISIBLE_SPAWN`) and does not end when Brief's process dies.
 *
 * Restore-on-startup (D4) is set through Chrome's settings page in a hidden start. A visible start on a profile that
 * does not have it yet first starts hidden once to set it.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  attachBrowser,
  devToolsEndpointFromPortFile,
  type AttachedBrowser,
} from '../../shared/node/browser-session/attach';
import { chromeArgs } from './chromeArgs';
import { sleep, type Clock } from './clock';
import { hiddenChromePidFile, stopOrphanChrome, systemProfileLockSystem, type ProfileLockSystem } from './orphan';
import { assertBrowserProfilePath, browserProfileDir, ensureBrowserProfile } from './profile';
import { closeAllTabs, prepareNewProfile, restoreOnStartupIsOn } from './restore';
import { systemWindowWatch, type WindowWatch } from './windowWatch';

export type BrowserMode = 'hidden' | 'visible';

/** Brief's end of one pipe to Chrome. A `ChildProcess` stdio stream satisfies it. */
interface PipeEnd {
  on(event: 'error', listener: (error: Error) => void): unknown;
  unref?(): unknown;
}

/** The part of a child process that the runtime uses. A `ChildProcess` satisfies it. */
export interface BrowserProcess {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  /** Brief's ends of the child's stdio; fds 3 and 4 are the lifetime pipe of a hidden Chrome. */
  readonly stdio?: ReadonlyArray<PipeEnd | null | undefined>;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: 'exit', listener: () => void): unknown;
}

/** The `spawn` options of a Chrome start: `HIDDEN_SPAWN` or `VISIBLE_SPAWN`. */
export type BrowserSpawnOptions =
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']; detached: false } | { stdio: 'ignore'; detached: true };

/**
 * Hidden: fds 3 and 4 are Chrome's DevTools pipe (`--remote-debugging-pipe`). Brief keeps its ends open and never
 * uses them. When Brief's process ends, also by a crash or SIGKILL, the system closes them and Chrome quits.
 */
export const HIDDEN_SPAWN: BrowserSpawnOptions = {
  stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
  detached: false,
};

/**
 * Visible (D11): the user's window. It has no pipe and it is detached, so it does not end with Brief's process
 * (on Windows, a child that is not detached ends with its parent).
 */
export const VISIBLE_SPAWN: BrowserSpawnOptions = { stdio: 'ignore', detached: true };

export interface BrowserRuntimeDeps {
  executablePath: string;
  userData: string;
  spawn(command: string, args: string[], options: BrowserSpawnOptions): BrowserProcess;
  clock: Clock;
  /** Attaches to the started Chrome. Defaults to `attachBrowser`. */
  attach?(endpoint: string): Promise<AttachedBrowser>;
  /** More command-line flags. Tests add `--use-mock-keychain`, so the test Chromium never asks for the keychain. */
  extraArgs?: readonly string[];
  startTimeoutMs?: number;
  stopTimeoutMs?: number;
  /** Reads Chrome's lock in the profile and stops an orphan Chrome of an earlier run. Defaults to the real system. */
  lockSystem?: ProfileLockSystem;
  /**
   * Calls `onAllClosed` when the visible Chrome with `pid` had a window and then has none. Defaults to the macOS
   * window list on macOS, and to nothing elsewhere, where closing the last window quits Chrome.
   */
  watchWindows?: WindowWatch;
}

/** How a visible session ends: its process exited. */
export interface VisibleChrome {
  exited: Promise<void>;
}

export interface VisibleStartOptions {
  /** Tests only: the visible session runs headless, so no window opens on the screen. */
  headless?: boolean;
}

interface Running {
  mode: BrowserMode;
  /** The DevTools endpoint of a hidden Chrome. A visible Chrome has none. */
  endpoint: string | null;
  process: BrowserProcess;
  exited: Promise<void>;
  stopWatch?: () => void;
}

const PORT_FILE = 'DevToolsActivePort';
const POLL_MS = 50;

export class BrowserRuntime {
  private running: Running | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: BrowserRuntimeDeps) {}

  /** The DevTools endpoint of the hidden Chrome. Null while Chrome is stopped or visible. */
  endpoint(): string | null {
    return this.running?.endpoint ?? null;
  }

  mode(): 'stopped' | BrowserMode {
    return this.running?.mode ?? 'stopped';
  }

  /** Starts Chrome hidden. A visible Chrome is stopped first. */
  start(mode: 'hidden'): Promise<{ endpoint: string }> {
    return this.serial(async () => {
      if (this.running?.mode === mode && this.running.endpoint) return { endpoint: this.running.endpoint };
      if (this.running) await this.stopNow();
      return { endpoint: await this.startHiddenNow() };
    });
  }

  /**
   * Starts Chrome visible with 1 tab for each address (D3). A hidden Chrome is stopped first. `exited` settles when
   * the visible Chrome's process ended.
   */
  startVisible(urls: readonly string[], o: VisibleStartOptions = {}): Promise<VisibleChrome> {
    return this.serial(async () => {
      if (this.running) await this.stopNow();
      const profileDir = await this.prepareProfile();
      if (!restoreOnStartupIsOn(profileDir)) {
        // Restore-on-startup is set over DevTools, which a visible Chrome does not have.
        await this.startHiddenNow();
        await this.stopNow();
      }
      return { exited: this.startVisibleNow(profileDir, urls, o) };
    });
  }

  stop(): Promise<void> {
    return this.serial(() => this.stopNow());
  }

  /**
   * Ends the running Chrome at once and does not wait: the last step of a quit that cannot wait, such as a signal or
   * the exit of main. The next hidden start closes the pages that Chrome restores (D4).
   */
  killNow(): void {
    const running = this.running;
    if (!running || running.process.exitCode !== null || running.process.signalCode !== null) return;
    running.stopWatch?.();
    running.process.kill('SIGTERM');
  }

  /**
   * At the start of Brief: ends a Chrome that an earlier run of Brief left on the profile, before any use, so it does
   * not hold the profile. Starts no Chrome and makes no profile folder.
   */
  stopOrphan(): Promise<void> {
    return this.serial(async () => {
      if (this.running) return;
      const profileDir = browserProfileDir(this.deps.userData);
      if (!existsSync(profileDir)) return;
      await stopOrphanChrome({
        profileDir,
        system: this.deps.lockSystem ?? systemProfileLockSystem(),
        attach: (endpoint) => this.attach(endpoint),
        clock: this.deps.clock,
        ...(this.deps.stopTimeoutMs !== undefined
          ? { quitTimeoutMs: this.deps.stopTimeoutMs, killTimeoutMs: this.deps.stopTimeoutMs }
          : {}),
      });
    });
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Makes the profile folder and stops an orphan Chrome on it. */
  private async prepareProfile(): Promise<string> {
    const { userData, clock } = this.deps;
    const profileDir = await ensureBrowserProfile(userData);
    assertBrowserProfilePath(profileDir, userData);
    // A Chrome that an earlier run of Brief left on the profile holds it, and a new Chrome would hand over to it.
    await stopOrphanChrome({
      profileDir,
      system: this.deps.lockSystem ?? systemProfileLockSystem(),
      attach: (endpoint) => this.attach(endpoint),
      clock,
      ...(this.deps.stopTimeoutMs !== undefined
        ? { quitTimeoutMs: this.deps.stopTimeoutMs, killTimeoutMs: this.deps.stopTimeoutMs }
        : {}),
    });
    // A port file of an earlier start names a closed port.
    rmSync(join(profileDir, PORT_FILE), { force: true });
    return profileDir;
  }

  private spawnChrome(
    args: string[],
    options: BrowserSpawnOptions,
  ): { child: BrowserProcess; exited: Promise<void>; hasExited: () => boolean } {
    const child = this.deps.spawn(this.deps.executablePath, args, options);
    if (options === HIDDEN_SPAWN) {
      // `child` keeps the pipe ends open while Chrome runs. A pipe error must not end main, and the pipe alone must not
      // keep main's event loop alive.
      for (const end of child.stdio?.slice(3, 5) ?? []) {
        end?.on('error', () => undefined);
        end?.unref?.();
      }
    }
    let hasExited = child.exitCode !== null || child.signalCode !== null;
    const exited = new Promise<void>((resolve) => {
      if (hasExited) return resolve();
      child.once('exit', () => {
        hasExited = true;
        if (this.running?.process === child) {
          this.running.stopWatch?.();
          this.running = null;
        }
        resolve();
      });
    });
    return { child, exited, hasExited: () => hasExited };
  }

  private startVisibleNow(profileDir: string, urls: readonly string[], o: VisibleStartOptions): Promise<void> {
    const { child, exited } = this.spawnChrome(
      chromeArgs({
        profileDir,
        mode: 'visible',
        urls,
        ...(o.headless ? { headless: true } : {}),
        ...(this.deps.extraArgs ? { extraArgs: this.deps.extraArgs } : {}),
      }),
      VISIBLE_SPAWN,
    );
    const running: Running = { mode: 'visible', endpoint: null, process: child, exited };
    this.running = running;
    const watch = this.deps.watchWindows ?? systemWindowWatch();
    if (child.pid !== undefined && !o.headless) {
      // The user closed the last window of a Chrome that stays open without one: it ends as a quit does.
      running.stopWatch = watch(child.pid, () => void this.stopVisible(running));
    }
    return exited;
  }

  /** Ends the visible Chrome `running` if it still runs. */
  private stopVisible(running: Running): Promise<void> {
    return this.serial(async () => {
      if (this.running === running) await this.stopNow();
    });
  }

  private async startHiddenNow(): Promise<string> {
    const { clock } = this.deps;
    const profileDir = await this.prepareProfile();
    const portFile = join(profileDir, PORT_FILE);
    const { child, exited, hasExited } = this.spawnChrome(
      chromeArgs({ profileDir, mode: 'hidden', ...(this.deps.extraArgs ? { extraArgs: this.deps.extraArgs } : {}) }),
      HIDDEN_SPAWN,
    );
    if (child.pid !== undefined) {
      // The next start finds an orphan by this record, also on Windows, where Chrome writes no `SingletonLock`.
      const pidFile = hiddenChromePidFile(profileDir);
      writeFileSync(pidFile, `${child.pid}\n`);
      child.once('exit', () => rmSync(pidFile, { force: true }));
    }

    const deadline = clock.now() + (this.deps.startTimeoutMs ?? 30_000);
    while (clock.now() < deadline) {
      if (hasExited()) throw new Error('Chrome exited before it opened its DevTools endpoint');
      const endpoint = existsSync(portFile) ? devToolsEndpointFromPortFile(readFileSync(portFile, 'utf8')) : null;
      if (endpoint) {
        try {
          await this.prepareAfterStart(endpoint, profileDir);
        } catch (error) {
          await this.terminate(child, exited);
          throw error;
        }
        this.running = { mode: 'hidden', endpoint, process: child, exited };
        return endpoint;
      }
      await sleep(clock, POLL_MS);
    }
    await this.terminate(child, exited);
    throw new Error('Chrome did not open its DevTools endpoint in time');
  }

  /**
   * Turns restore-on-startup on in a new profile and closes the pages that an earlier run left (D4), also the tabs
   * that the user left open in a visible session.
   */
  private async prepareAfterStart(endpoint: string, profileDir: string): Promise<void> {
    const browser = await this.attach(endpoint);
    try {
      if (!restoreOnStartupIsOn(profileDir)) await prepareNewProfile(browser);
      await closeAllTabs(browser);
    } finally {
      await browser.close().catch(() => undefined);
    }
  }

  private attach(endpoint: string): Promise<AttachedBrowser> {
    return this.deps.attach ? this.deps.attach(endpoint) : attachBrowser(endpoint);
  }

  private async stopNow(): Promise<void> {
    const running = this.running;
    if (!running) return;
    running.stopWatch?.();
    // A visible Chrome has no endpoint: SIGTERM asks it to quit as the user's quit does, and it saves its session.
    if (running.endpoint) await this.quitCleanly(running, running.endpoint);
    await this.terminate(running.process, running.exited);
    if (this.running === running) this.running = null;
  }

  /** Closes every tab and asks Chrome to quit, so the next start restores cookies and no pages (D4). */
  private async quitCleanly(running: Running, endpoint: string): Promise<void> {
    let browser: AttachedBrowser | null = null;
    try {
      browser = await this.attach(endpoint);
      await closeAllTabs(browser);
      await browser.quitBrowser();
    } catch {
      // A Chrome that does not answer is stopped by its process below.
    } finally {
      await browser?.close().catch(() => undefined);
    }
    const timeout = this.deps.stopTimeoutMs ?? 10_000;
    await Promise.race([running.exited, sleep(this.deps.clock, timeout)]);
  }

  private async terminate(child: BrowserProcess, exited: Promise<void>): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const timeout = this.deps.stopTimeoutMs ?? 10_000;
    const stopped = await Promise.race([exited.then(() => true), sleep(this.deps.clock, timeout).then(() => false)]);
    if (stopped) return;
    child.kill('SIGKILL');
    await exited;
  }
}
