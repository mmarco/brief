/**
 * An orphan Chrome on the Brief-owned profile (add-browser-session-sources D4). The hidden Chrome ends with Brief's
 * process (its lifetime pipe, `runtime.ts`), but it can still hold the profile for a short time after a crash, and a
 * new start then fails. Before a start, the runtime finds the process that holds the profile in 2 places: Chrome's own
 * `SingletonLock` link in the profile (`<host>-<pid>`, macOS and Linux), and the process id that the runtime records
 * beside the profile at each hidden start (`hiddenChromePidFile`, all platforms; Windows has no `SingletonLock`).
 *
 * It stops a holder only when all 3 checks agree: the process runs now, its command line names exactly this profile
 * with `--user-data-dir`, and its command line has a debugging switch, so it is Brief's hidden Chrome. It first asks
 * Chrome to quit through the endpoint in the profile's `DevToolsActivePort` file, then sends SIGTERM, then SIGKILL.
 * The start that follows closes every restored page, as every start does.
 *
 * It never stops the visible sign-in window (no debugging switch), a process whose command line it cannot read, or
 * any other Chrome. When such a process holds the profile, the start fails with a plain error, which the source
 * reports as a transient failure and tries again later.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { devToolsEndpointFromPortFile, type AttachedBrowser } from '../../shared/node/browser-session/attach';
import { sleep, type Clock } from './clock';

export type OrphanSignal = 'SIGTERM' | 'SIGKILL';

/** The file system and process table that the orphan check uses. Tests replace it. */
export interface ProfileLockSystem {
  /** The target of a symbolic link, or null when `path` is not a link. */
  readLink(path: string): string | null;
  /** The text of a file, or null when it cannot be read. */
  readText(path: string): string | null;
  remove(path: string): void;
  /** True while a process with the id `pid` runs. */
  isRunning(pid: number): boolean;
  /** The command line of the running process `pid`, or null when no such process runs or it cannot be read. */
  commandLine(pid: number): string | null;
  kill(pid: number, signal: OrphanSignal): void;
}

export interface OrphanChromeDeps {
  profileDir: string;
  system: ProfileLockSystem;
  attach(endpoint: string): Promise<AttachedBrowser>;
  clock: Clock;
  /** How long a quit through DevTools can take before SIGTERM. */
  quitTimeoutMs?: number;
  /** How long each signal can take before the next. */
  killTimeoutMs?: number;
}

export type OrphanChromeResult =
  { kind: 'none' } | { kind: 'stale-lock' } | { kind: 'stopped'; pid: number; by: 'devtools' | OrphanSignal };

const SINGLETON_FILES = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'] as const;
const POLL_MS = 100;

/** Reads Chrome's lock target `<host>-<pid>`. The host can contain hyphens; the process id is after the last. */
export function parseSingletonLock(target: string): { host: string; pid: number } | null {
  const match = /^(.*)-(\d+)$/.exec(target);
  if (!match) return null;
  const pid = Number(match[2]);
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  return { host: match[1] ?? '', pid };
}

/**
 * The file in which the runtime records the process id of the hidden Chrome while it runs: beside the profile, not
 * in Chrome's own files.
 */
export function hiddenChromePidFile(profileDir: string): string {
  return `${profileDir}.pid`;
}

/** True when the command line names exactly `profileDir` as its user data folder. Windows quotes an argument. */
export function usesProfile(commandLine: string, profileDir: string): boolean {
  const flag = `--user-data-dir=${profileDir}`;
  let at = commandLine.indexOf(flag);
  while (at >= 0) {
    const after = commandLine[at + flag.length];
    if (after === undefined || after === ' ' || after === '"') return true;
    at = commandLine.indexOf(flag, at + 1);
  }
  return false;
}

/**
 * True when the command line has a debugging switch, as only Brief's hidden Chrome has. The visible sign-in window
 * has none (D3).
 */
export function isHiddenChrome(commandLine: string): boolean {
  return /(^|[\s"])--remote-debugging-(port=\d+|pipe)(?=$|[\s"])/.test(commandLine);
}

/** The command that prints the whole command line of the process `pid`. */
export function commandLineQuery(platform: NodeJS.Platform, pid: number): { file: string; args: string[] } {
  if (platform === 'win32')
    return {
      file: 'powershell.exe',
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`,
      ],
    };
  // `-ww` keeps the whole command line; the profile path is long and has spaces on macOS.
  return { file: 'ps', args: ['-ww', '-p', String(pid), '-o', 'command='] };
}

/**
 * What the process `pid` is to the profile. `gone`: no such process. `other`: a process that does not use the
 * profile, so the id is stale. `unknown`: it runs, but its command line cannot be read.
 */
type Holder = 'gone' | 'other' | 'hidden' | 'visible' | 'unknown';

function holderOf(deps: OrphanChromeDeps, pid: number): Holder {
  if (!deps.system.isRunning(pid)) return 'gone';
  const commandLine = deps.system.commandLine(pid);
  // The process can end between the 2 reads.
  if (commandLine === null) return deps.system.isRunning(pid) ? 'unknown' : 'gone';
  if (!usesProfile(commandLine, deps.profileDir)) return 'other';
  return isHiddenChrome(commandLine) ? 'hidden' : 'visible';
}

/** The process ids that the profile's `SingletonLock` and the recorded process id name, each once. */
function recordedHolders(deps: OrphanChromeDeps): { pids: number[]; found: boolean } {
  const target = deps.system.readLink(join(deps.profileDir, 'SingletonLock'));
  const recorded = deps.system.readText(hiddenChromePidFile(deps.profileDir));
  const pids = new Set<number>();
  const fromLock = target === null ? null : parseSingletonLock(target);
  if (fromLock) pids.add(fromLock.pid);
  const fromFile = recorded === null ? NaN : Number(recorded.trim());
  if (Number.isSafeInteger(fromFile) && fromFile > 0) pids.add(fromFile);
  return { pids: [...pids], found: target !== null || recorded !== null };
}

function removeRecords(deps: OrphanChromeDeps): void {
  for (const name of SINGLETON_FILES) deps.system.remove(join(deps.profileDir, name));
  deps.system.remove(hiddenChromePidFile(deps.profileDir));
}

async function waitUntilGone(deps: OrphanChromeDeps, pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = deps.clock.now() + timeoutMs;
  for (;;) {
    if (holderOf(deps, pid) !== 'hidden') return true;
    if (deps.clock.now() >= deadline) return false;
    await sleep(deps.clock, POLL_MS);
  }
}

/** Asks Chrome to quit through the endpoint in the profile's port file. False when the endpoint does not answer. */
async function quitThroughDevTools(deps: OrphanChromeDeps): Promise<boolean> {
  const text = deps.system.readText(join(deps.profileDir, 'DevToolsActivePort'));
  const endpoint = text === null ? null : devToolsEndpointFromPortFile(text);
  // The endpoint path carries the browser's own random id, so only the Chrome that wrote this file accepts it.
  if (!endpoint) return false;
  let browser: AttachedBrowser | null = null;
  try {
    browser = await deps.attach(endpoint);
    await browser.quitBrowser();
    return true;
  } catch {
    return false;
  } finally {
    await browser?.close().catch(() => undefined);
  }
}

/**
 * Stops a hidden Chrome that an earlier run of Brief left on `profileDir`, and removes stale records. Throws when
 * the orphan does not stop, or when a process that is not Brief's hidden Chrome holds the profile, so the start fails
 * instead of starting a second Chrome on the same profile.
 */
export async function stopOrphanChrome(deps: OrphanChromeDeps): Promise<OrphanChromeResult> {
  const { pids, found } = recordedHolders(deps);
  if (!found) return { kind: 'none' };
  let stopped: { pid: number; by: 'devtools' | OrphanSignal } | null = null;
  for (const pid of pids) {
    const holder = holderOf(deps, pid);
    if (holder === 'visible' || holder === 'unknown')
      throw new Error(`the Brief profile is in use by process ${pid}, which is not Brief's hidden Chrome`);
    if (holder === 'hidden') stopped = await stopHiddenChrome(deps, pid);
  }
  removeRecords(deps);
  return stopped ? { kind: 'stopped', ...stopped } : { kind: 'stale-lock' };
}

/** Stops the hidden Chrome `pid`: through DevTools, then SIGTERM, then SIGKILL. Throws when it does not stop. */
async function stopHiddenChrome(
  deps: OrphanChromeDeps,
  pid: number,
): Promise<{ pid: number; by: 'devtools' | OrphanSignal }> {
  const quitTimeoutMs = deps.quitTimeoutMs ?? 10_000;
  const killTimeoutMs = deps.killTimeoutMs ?? 10_000;
  const signal = (name: OrphanSignal) => async (): Promise<boolean> => {
    deps.system.kill(pid, name);
    return true;
  };
  const steps = [
    { by: 'devtools' as const, run: () => quitThroughDevTools(deps), timeoutMs: quitTimeoutMs },
    { by: 'SIGTERM' as const, run: signal('SIGTERM'), timeoutMs: killTimeoutMs },
    { by: 'SIGKILL' as const, run: signal('SIGKILL'), timeoutMs: killTimeoutMs },
  ];
  let by: 'devtools' | OrphanSignal | null = null;
  for (const step of steps) {
    // Check again just before each step: the process id must still name the hidden Chrome on this profile.
    if (holderOf(deps, pid) !== 'hidden') break;
    by = step.by;
    if ((await step.run()) && (await waitUntilGone(deps, pid, step.timeoutMs))) break;
  }
  if (!by || holderOf(deps, pid) === 'hidden')
    throw new Error(`the earlier Chrome on the Brief profile (process ${pid}) did not stop`);
  return { pid, by };
}

/** The real file system and process table. */
export function systemProfileLockSystem(): ProfileLockSystem {
  return {
    readLink(path) {
      try {
        return readlinkSync(path);
      } catch {
        return null;
      }
    },
    readText(path) {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return null;
      }
    },
    remove(path) {
      rmSync(path, { force: true });
    },
    isRunning(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        // EPERM: the process runs as another user.
        return (error as NodeJS.ErrnoException).code === 'EPERM';
      }
    },
    commandLine(pid) {
      const { file, args } = commandLineQuery(process.platform, pid);
      try {
        const line = execFileSync(file, args, {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
        }).trim();
        return line === '' ? null : line;
      } catch {
        return null;
      }
    },
    kill(pid, signal) {
      try {
        process.kill(pid, signal);
      } catch {
        // The process ended already.
      }
    },
  };
}
