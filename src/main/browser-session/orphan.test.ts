import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AttachedBrowser } from '../../shared/node/browser-session/attach';
import { safeSyncError } from '../sourceSyncErrors';
import type { Clock } from './clock';
import {
  commandLineQuery,
  hiddenChromePidFile,
  isHiddenChrome,
  parseSingletonLock,
  stopOrphanChrome,
  usesProfile,
  type ProfileLockSystem,
} from './orphan';

const PROFILE = '/Users/u/Library/Application Support/Brief/browser-profile';
const HOST = 'brief-mac.local';
const PORT_FILE_TEXT = '9222\n/devtools/browser/5e1b2c3d-0000-4000-8000-000000000001\n';

/** A clock whose waits end at once and move the time forward by their length. */
function instantClock(): Clock {
  let time = 0;
  return {
    now: () => time,
    setTimeout: (fn, ms) => {
      time += ms;
      setImmediate(fn);
      return 0;
    },
    clearTimeout: () => undefined,
  };
}

interface FakeProcess {
  /** Null: the process runs, but its command line cannot be read. */
  commandLine: string | null;
  /** The signals after which this process exits. */
  exitsOn: ReadonlySet<'SIGTERM' | 'SIGKILL'>;
}

class FakeLockSystem implements ProfileLockSystem {
  links = new Map<string, string>();
  files = new Map<string, string>();
  processes = new Map<number, FakeProcess>();
  signals: Array<{ pid: number; signal: 'SIGTERM' | 'SIGKILL' }> = [];
  removed: string[] = [];

  readLink(path: string): string | null {
    return this.links.get(path) ?? null;
  }
  readText(path: string): string | null {
    return this.files.get(path) ?? null;
  }
  remove(path: string): void {
    this.removed.push(path);
    this.links.delete(path);
    this.files.delete(path);
  }
  isRunning(pid: number): boolean {
    return this.processes.has(pid);
  }
  commandLine(pid: number): string | null {
    return this.processes.get(pid)?.commandLine ?? null;
  }
  kill(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void {
    this.signals.push({ pid, signal });
    if (this.processes.get(pid)?.exitsOn.has(signal)) this.processes.delete(pid);
  }
}

/** Plants the files of a Chrome with `pid` that holds `PROFILE`. */
function holdProfile(system: FakeLockSystem, pid: number, process: FakeProcess, host = HOST): void {
  system.links.set(join(PROFILE, 'SingletonLock'), `${host}-${pid}`);
  system.links.set(join(PROFILE, 'SingletonSocket'), '/tmp/.org.chromium.Chromium.x/SingletonSocket');
  system.links.set(join(PROFILE, 'SingletonCookie'), '1234567890');
  system.files.set(join(PROFILE, 'DevToolsActivePort'), PORT_FILE_TEXT);
  system.processes.set(pid, process);
}

const briefChrome = (exitsOn: Array<'SIGTERM' | 'SIGKILL'> = ['SIGTERM', 'SIGKILL']): FakeProcess => ({
  commandLine: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=0 --user-data-dir=${PROFILE} --headless=new`,
  exitsOn: new Set(exitsOn),
});

/** An attachment that quits the process `pid` when asked, or an attach that fails. */
function fakeAttach(system: FakeLockSystem, pid: number, o: { answers: boolean }) {
  const calls: { attach: string[]; quit: number } = { attach: [], quit: 0 };
  const attach = async (endpoint: string): Promise<AttachedBrowser> => {
    calls.attach.push(endpoint);
    if (!o.answers) throw new Error('connect ECONNREFUSED');
    return {
      pageByTarget: async () => {
        throw new Error('no page');
      },
      newPage: async () => {
        throw new Error('no page');
      },
      pages: async () => [],
      close: async () => undefined,
      quitBrowser: async () => {
        calls.quit += 1;
        system.processes.delete(pid);
        system.links.delete(join(PROFILE, 'SingletonLock'));
      },
    };
  };
  return { attach, calls };
}

const singletonFiles = ['SingletonLock', 'SingletonSocket', 'SingletonCookie'].map((name) => join(PROFILE, name));

/** The Brief-owned visible sign-in window: the profile with no debugging switch. */
const visibleChrome = (): FakeProcess => ({
  commandLine: `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=${PROFILE} --no-first-run https://accounts.google.com/`,
  exitsOn: new Set(['SIGTERM', 'SIGKILL']),
});

describe('isHiddenChrome', () => {
  it('accepts a command line with a DevTools port or pipe, and refuses one without', () => {
    expect(isHiddenChrome(briefChrome().commandLine!)).toBe(true);
    expect(isHiddenChrome(`chrome --remote-debugging-pipe --user-data-dir=${PROFILE}`)).toBe(true);
    expect(isHiddenChrome(visibleChrome().commandLine!)).toBe(false);
    // A visible session that a test runs headless still has no debugging switch.
    expect(isHiddenChrome(`chrome --headless=new --user-data-dir=${PROFILE} about:blank`)).toBe(false);
    // A switch must be a whole argument, not a part of a path.
    expect(isHiddenChrome('chrome --user-data-dir=/tmp/--remote-debugging-pipe-x')).toBe(false);
  });
});

describe('commandLineQuery', () => {
  it('reads the whole command line with ps on macOS and Linux, and with PowerShell on Windows', () => {
    expect(commandLineQuery('darwin', 42)).toEqual({ file: 'ps', args: ['-ww', '-p', '42', '-o', 'command='] });
    expect(commandLineQuery('linux', 42)).toEqual({ file: 'ps', args: ['-ww', '-p', '42', '-o', 'command='] });
    expect(commandLineQuery('win32', 42)).toEqual({
      file: 'powershell.exe',
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "(Get-CimInstance Win32_Process -Filter 'ProcessId=42').CommandLine",
      ],
    });
  });
});

describe('parseSingletonLock', () => {
  it('reads the host and the process id, with a host that has hyphens', () => {
    expect(parseSingletonLock('brief-mac.local-4242')).toEqual({ host: 'brief-mac.local', pid: 4242 });
  });

  it('refuses a target without a process id', () => {
    expect(parseSingletonLock('brief-mac.local')).toBeNull();
    expect(parseSingletonLock('host-0')).toBeNull();
    expect(parseSingletonLock('')).toBeNull();
  });
});

describe('usesProfile', () => {
  it('accepts only the exact profile path', () => {
    expect(usesProfile(`chrome --user-data-dir=${PROFILE} --headless=new`, PROFILE)).toBe(true);
    expect(usesProfile(`chrome --user-data-dir=${PROFILE}`, PROFILE)).toBe(true);
    expect(usesProfile(`chrome --user-data-dir=${PROFILE}-other --headless=new`, PROFILE)).toBe(false);
    expect(usesProfile(`chrome --user-data-dir=${PROFILE}/nested`, PROFILE)).toBe(false);
    expect(usesProfile('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', PROFILE)).toBe(false);
  });

  it('accepts the quoted argument of a Windows command line', () => {
    const profile = 'C:\\Users\\A B\\AppData\\Roaming\\Brief\\browser-profile';
    expect(usesProfile(`"C:\\chrome.exe" "--user-data-dir=${profile}" --headless=new`, profile)).toBe(true);
    expect(usesProfile(`"C:\\chrome.exe" "--user-data-dir=${profile}-other" --headless=new`, profile)).toBe(false);
  });
});

describe('stopOrphanChrome', () => {
  it('gives none when the profile has no lock', async () => {
    const system = new FakeLockSystem();
    const { attach, calls } = fakeAttach(system, 1, { answers: true });
    const result = await stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() });
    expect(result).toEqual({ kind: 'none' });
    expect(calls.attach).toEqual([]);
    expect(system.signals).toEqual([]);
    expect(system.removed).toEqual([]);
  });

  it('asks an orphan Chrome on the Brief profile to quit through its DevTools endpoint', async () => {
    const system = new FakeLockSystem();
    holdProfile(system, 4242, briefChrome());
    const { attach, calls } = fakeAttach(system, 4242, { answers: true });
    const result = await stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() });
    expect(result).toEqual({ kind: 'stopped', pid: 4242, by: 'devtools' });
    expect(calls.attach).toEqual(['ws://127.0.0.1:9222/devtools/browser/5e1b2c3d-0000-4000-8000-000000000001']);
    expect(calls.quit).toBe(1);
    expect(system.signals).toEqual([]);
    for (const file of singletonFiles) expect(system.readLink(file)).toBeNull();
  });

  it('sends SIGTERM when the DevTools endpoint does not answer', async () => {
    const system = new FakeLockSystem();
    holdProfile(system, 4242, briefChrome());
    const { attach } = fakeAttach(system, 4242, { answers: false });
    const result = await stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() });
    expect(result).toEqual({ kind: 'stopped', pid: 4242, by: 'SIGTERM' });
    expect(system.signals).toEqual([{ pid: 4242, signal: 'SIGTERM' }]);
    for (const file of singletonFiles) expect(system.readLink(file)).toBeNull();
  });

  it('sends SIGKILL when the orphan ignores SIGTERM', async () => {
    const system = new FakeLockSystem();
    holdProfile(system, 4242, briefChrome(['SIGKILL']));
    const { attach } = fakeAttach(system, 4242, { answers: false });
    const result = await stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() });
    expect(result).toEqual({ kind: 'stopped', pid: 4242, by: 'SIGKILL' });
    expect(system.signals).toEqual([
      { pid: 4242, signal: 'SIGTERM' },
      { pid: 4242, signal: 'SIGKILL' },
    ]);
    expect(system.processes.has(4242)).toBe(false);
  });

  it('throws when the orphan survives SIGKILL, and removes no lock of a running process', async () => {
    const system = new FakeLockSystem();
    holdProfile(system, 4242, briefChrome([]));
    const { attach } = fakeAttach(system, 4242, { answers: false });
    await expect(stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() })).rejects.toThrow(
      /did not stop/,
    );
    expect(system.readLink(join(PROFILE, 'SingletonLock'))).toBe(`${HOST}-4242`);
  });

  it.each([
    [
      'the user’s own Chrome profile',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --user-data-dir=/Users/u/Library/Application Support/Google/Chrome',
    ],
    ['a profile path that starts with the Brief path', `chrome --user-data-dir=${PROFILE}-copy --headless=new`],
    ['no user data folder', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    ['a process that is not Chrome', '/usr/sbin/cupsd -l'],
  ])('never stops a process on %s, and removes the stale lock', async (_name, commandLine) => {
    const system = new FakeLockSystem();
    holdProfile(system, 777, { commandLine, exitsOn: new Set(['SIGTERM', 'SIGKILL']) });
    const { attach, calls } = fakeAttach(system, 777, { answers: true });
    const result = await stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() });
    expect(result).toEqual({ kind: 'stale-lock' });
    expect(system.signals).toEqual([]);
    expect(calls.attach).toEqual([]);
    expect(system.processes.has(777)).toBe(true);
    for (const file of singletonFiles) expect(system.readLink(file)).toBeNull();
  });

  it('removes the lock of a process that no longer runs', async () => {
    const system = new FakeLockSystem();
    holdProfile(system, 4242, briefChrome());
    system.processes.delete(4242);
    const { attach, calls } = fakeAttach(system, 4242, { answers: true });
    const result = await stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() });
    expect(result).toEqual({ kind: 'stale-lock' });
    expect(calls.attach).toEqual([]);
    expect(system.signals).toEqual([]);
    for (const file of singletonFiles) expect(system.readLink(file)).toBeNull();
  });

  it('stops the orphan when the host name changed after Chrome wrote its lock', async () => {
    // macOS changes the host name with the network, so the command line, not the host, decides.
    const system = new FakeLockSystem();
    holdProfile(system, 4242, briefChrome(), 'brief-mac');
    const { attach } = fakeAttach(system, 4242, { answers: true });
    const result = await stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() });
    expect(result).toEqual({ kind: 'stopped', pid: 4242, by: 'devtools' });
  });

  it.each<[string, FakeProcess]>([
    ['the visible sign-in window', visibleChrome()],
    ['a process whose command line cannot be read', { commandLine: null, exitsOn: new Set(['SIGTERM', 'SIGKILL']) }],
  ])('never stops %s that holds the profile, and fails the start with a retryable error', async (_name, holder) => {
    const system = new FakeLockSystem();
    holdProfile(system, 4242, holder);
    const { attach, calls } = fakeAttach(system, 4242, { answers: true });
    const error = await stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() }).then(
      () => null,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/in use/);
    // A plain error: the source reports a transient failure and tries again later. No new account state.
    expect(safeSyncError(error).category).toBe('transient');
    expect(system.signals).toEqual([]);
    expect(calls.attach).toEqual([]);
    expect(system.processes.has(4242)).toBe(true);
    expect(system.readLink(join(PROFILE, 'SingletonLock'))).toBe(`${HOST}-4242`);
  });

  it('stops the hidden Chrome that the recorded process id names when Chrome wrote no SingletonLock', async () => {
    // Windows: Chrome holds the profile with a `lockfile` that names no process.
    const system = new FakeLockSystem();
    system.files.set(hiddenChromePidFile(PROFILE), '4242\n');
    system.files.set(join(PROFILE, 'DevToolsActivePort'), PORT_FILE_TEXT);
    system.processes.set(4242, briefChrome());
    const { attach, calls } = fakeAttach(system, 4242, { answers: false });
    const result = await stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() });
    expect(result).toEqual({ kind: 'stopped', pid: 4242, by: 'SIGTERM' });
    expect(calls.attach).toHaveLength(1);
    expect(system.signals).toEqual([{ pid: 4242, signal: 'SIGTERM' }]);
    expect(system.readText(hiddenChromePidFile(PROFILE))).toBeNull();
  });

  it('stops the hidden Chrome once when the lock and the recorded process id name it, and removes both', async () => {
    const system = new FakeLockSystem();
    holdProfile(system, 4242, briefChrome());
    system.files.set(hiddenChromePidFile(PROFILE), '4242');
    const { attach, calls } = fakeAttach(system, 4242, { answers: true });
    const result = await stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() });
    expect(result).toEqual({ kind: 'stopped', pid: 4242, by: 'devtools' });
    expect(calls.quit).toBe(1);
    expect(system.readText(hiddenChromePidFile(PROFILE))).toBeNull();
    for (const file of singletonFiles) expect(system.readLink(file)).toBeNull();
  });

  it.each<[string, FakeProcess | null]>([
    ['a process that no longer runs', null],
    ['another process', { commandLine: '/usr/sbin/cupsd -l', exitsOn: new Set(['SIGTERM', 'SIGKILL']) }],
  ])('removes a recorded process id of %s and stops nothing', async (_name, process) => {
    const system = new FakeLockSystem();
    system.files.set(hiddenChromePidFile(PROFILE), '4242');
    if (process) system.processes.set(4242, process);
    const { attach, calls } = fakeAttach(system, 4242, { answers: true });
    const result = await stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() });
    expect(result).toEqual({ kind: 'stale-lock' });
    expect(calls.attach).toEqual([]);
    expect(system.signals).toEqual([]);
    expect(system.readText(hiddenChromePidFile(PROFILE))).toBeNull();
  });

  it('never stops the visible window that the recorded process id names', async () => {
    const system = new FakeLockSystem();
    system.files.set(hiddenChromePidFile(PROFILE), '4242');
    system.processes.set(4242, visibleChrome());
    const { attach } = fakeAttach(system, 4242, { answers: true });
    await expect(stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() })).rejects.toThrow(
      /in use/,
    );
    expect(system.signals).toEqual([]);
    expect(system.processes.has(4242)).toBe(true);
  });

  it('removes a lock of another host whose id runs another process here', async () => {
    const system = new FakeLockSystem();
    holdProfile(system, 4242, { commandLine: '/usr/sbin/cupsd -l', exitsOn: new Set(['SIGTERM']) }, 'other-mac');
    const { attach, calls } = fakeAttach(system, 4242, { answers: true });
    const result = await stopOrphanChrome({ profileDir: PROFILE, system, attach, clock: instantClock() });
    expect(result).toEqual({ kind: 'stale-lock' });
    expect(calls.attach).toEqual([]);
    expect(system.signals).toEqual([]);
    expect(system.processes.has(4242)).toBe(true);
  });
});
