import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { connect } from 'node:net';
import { hostname, networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { attachBrowser } from '../../shared/node/browser-session/attach';
import {
  TEST_CHROMIUM_ARGS,
  startTestChromium,
  testChromiumPath,
} from '../../shared/node/browser-session/testing/chromium';
import { CHROME_OFF_FLAGS, chromeArgs } from './chromeArgs';
import { systemClock } from './clock';
import { hiddenChromePidFile } from './orphan';
import { browserProfileDir, ensureBrowserProfile } from './profile';
import { restoreOnStartupIsOn } from './restore';
import { BrowserRuntime, type BrowserProcess, type BrowserSpawnOptions } from './runtime';
import { FakeBrowsers } from './testing/fakes';

describe('chromeArgs', () => {
  const profileDir = '/tmp/u/browser-profile';

  it('listens on loopback only, on a random port, with the Brief profile', () => {
    const args = chromeArgs({ profileDir, mode: 'hidden' });
    expect(args).toContain('--remote-debugging-address=127.0.0.1');
    expect(args).toContain('--remote-debugging-port=0');
    expect(args).toContain(`--user-data-dir=${profileDir}`);
  });

  it('gives the hidden Chrome a DevTools pipe beside its port, and the visible Chrome neither', () => {
    // D4: the pipe closes when Brief's process ends, and Chrome then quits.
    expect(chromeArgs({ profileDir, mode: 'hidden' })).toEqual(
      expect.arrayContaining(['--remote-debugging-pipe', '--remote-debugging-port=0']),
    );
    for (const headless of [false, true])
      expect(
        chromeArgs({ profileDir, mode: 'visible', urls: ['about:blank'], headless }).some((arg) =>
          arg.startsWith('--remote-debugging'),
        ),
      ).toBe(false);
  });

  it('runs headless only in hidden mode', () => {
    expect(chromeArgs({ profileDir, mode: 'hidden' })).toContain('--headless=new');
    expect(chromeArgs({ profileDir, mode: 'visible', urls: [] }).some((arg) => arg.startsWith('--headless'))).toBe(
      false,
    );
  });

  it('starts a visible Chrome with no DevTools endpoint and no automation switch, on the tab addresses', () => {
    // Google refuses a sign-in in a Chrome that listens for DevTools (D3).
    const urls = ['https://accounts.google.com/AddSession', 'https://app.slack.com/signin'];
    const args = chromeArgs({ profileDir, mode: 'visible', urls, extraArgs: ['--use-mock-keychain'] });
    expect(args.some((arg) => arg.startsWith('--remote-debugging'))).toBe(false);
    expect(args.some((arg) => /automation|webdriver/i.test(arg))).toBe(false);
    expect(args).toContain(`--user-data-dir=${profileDir}`);
    expect(args.slice(-2)).toEqual(urls);
    expect(args).toContain('--use-mock-keychain');
    // Headless Chrome (tests only) refuses more than 1 address.
    expect(chromeArgs({ profileDir, mode: 'visible', urls, headless: true }).slice(-1)).toEqual([urls[0]]);
  });

  it.each(Object.entries(CHROME_OFF_FLAGS))('turns off %s in both modes', (_service, flags) => {
    expect(flags.length).toBeGreaterThan(0);
    expect(chromeArgs({ profileDir, mode: 'hidden' })).toEqual(expect.arrayContaining([...flags]));
    expect(chromeArgs({ profileDir, mode: 'visible', urls: [] })).toEqual(expect.arrayContaining([...flags]));
  });

  it('turns off update, sync, metrics and component downloads', () => {
    expect(Object.keys(CHROME_OFF_FLAGS).sort()).toEqual(['componentDownloads', 'metrics', 'sync', 'update']);
    const all = chromeArgs({ profileDir, mode: 'hidden' });
    for (const flag of ['--disable-background-networking', '--disable-sync', '--disable-component-update'])
      expect(all).toContain(flag);
  });
});

/** A pipe end of a fake Chrome process: counts its error listeners and its unrefs. */
class FakePipeEnd {
  errorListeners = 0;
  unrefs = 0;
  on(event: 'error', _listener: (error: Error) => void): this {
    if (event === 'error') this.errorListeners += 1;
    return this;
  }
  unref(): this {
    this.unrefs += 1;
    return this;
  }
}

/** A Chrome process that starts no process. It exits when it gets a signal. */
class FakeChromeProcess extends EventEmitter implements BrowserProcess {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly pipeEnds = [new FakePipeEnd(), new FakePipeEnd()] as const;
  readonly stdio = [null, null, null, ...this.pipeEnds];
  constructor(readonly pid: number) {
    super();
  }
  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    if (this.exitCode !== null || this.signalCode !== null) return false;
    this.signalCode = signal;
    this.emit('exit');
    return true;
  }
}

/**
 * A runtime whose spawn starts no process. Each spawn writes the port file in the profile, as a real hidden Chrome
 * does, and records its arguments and options.
 */
function fakeSpawnRuntime(userData: string) {
  const spawned: Array<{ args: string[]; options: BrowserSpawnOptions; process: FakeChromeProcess }> = [];
  const browsers = new FakeBrowsers();
  const runtime = new BrowserRuntime({
    executablePath: '/fixtures/chrome',
    userData,
    spawn: (_command, args, options) => {
      writeFileSync(join(browserProfileDir(userData), 'DevToolsActivePort'), '9222\n/devtools/browser/fake\n');
      const child = new FakeChromeProcess(900_000 + spawned.length);
      spawned.push({ args, options, process: child });
      return child;
    },
    clock: systemClock,
    attach: browsers.attach,
    stopTimeoutMs: 10,
    watchWindows: () => () => undefined,
  });
  return { runtime, spawned };
}

describe('BrowserRuntime process lifetime', () => {
  let userData: string | undefined;

  afterEach(() => {
    if (userData) rmSync(userData, { recursive: true, force: true });
  });

  it('ties the hidden Chrome to Brief with a DevTools pipe on fds 3 and 4, which Brief keeps open and unused', async () => {
    userData = mkdtempSync(join(tmpdir(), 'brief-runtime-'));
    const { runtime, spawned } = fakeSpawnRuntime(userData);
    await runtime.start('hidden');
    expect(spawned).toHaveLength(1);
    const [hidden] = spawned;
    expect(hidden!.args).toEqual(expect.arrayContaining(['--remote-debugging-pipe', '--remote-debugging-port=0']));
    expect(hidden!.options).toEqual({ stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], detached: false });
    // A pipe error never ends main, and the pipe alone does not keep the event loop of main alive.
    for (const end of hidden!.process.pipeEnds) expect(end).toMatchObject({ errorListeners: 1, unrefs: 1 });
    await runtime.stop();
  });

  it('starts the visible sign-in window with no debugging switch and not tied to Brief', async () => {
    // D11: the user's window. It has no DevTools endpoint and no pipe, and it does not end when Brief dies.
    userData = mkdtempSync(join(tmpdir(), 'brief-runtime-'));
    const { runtime, spawned } = fakeSpawnRuntime(userData);
    await runtime.startVisible(['https://accounts.google.com/']);
    const visible = spawned.at(-1)!;
    expect(visible.args.some((arg) => arg.startsWith('--remote-debugging'))).toBe(false);
    expect(visible.options).toEqual({ stdio: 'ignore', detached: true });
    for (const end of visible.process.pipeEnds) expect(end).toMatchObject({ errorListeners: 0, unrefs: 0 });
    await runtime.stop();
  });

  it('records the process id of the hidden Chrome beside the profile while it runs, and of no visible Chrome', async () => {
    // Windows: Chrome writes no SingletonLock, so the next start finds an orphan by this file.
    userData = mkdtempSync(join(tmpdir(), 'brief-runtime-'));
    const pidFile = hiddenChromePidFile(browserProfileDir(userData));
    const { runtime, spawned } = fakeSpawnRuntime(userData);
    await runtime.start('hidden');
    expect(readFileSync(pidFile, 'utf8').trim()).toBe(String(spawned[0]!.process.pid));
    await runtime.stop();
    expect(existsSync(pidFile)).toBe(false);
    await runtime.startVisible(['https://accounts.google.com/']);
    expect(runtime.mode()).toBe('visible');
    expect(existsSync(pidFile)).toBe(false);
    await runtime.stop();
  });
});

/** The command lines of every running process that uses `profileDir`. */
function processesOfProfile(profileDir: string): string[] {
  const out = execFileSync('ps', ['-ax', '-o', 'command='], { encoding: 'utf8' });
  return out.split('\n').filter((line) => line.includes(`--user-data-dir=${profileDir}`));
}

/** The status of a link itself, or null when there is none. */
function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** The process ids of every running process that uses `profileDir`. */
function pidsOfProfile(profileDir: string): number[] {
  const out = execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' });
  return out
    .split('\n')
    .filter((line) => line.includes(`--user-data-dir=${profileDir}`))
    .map((line) => Number(/^\s*(\d+)/.exec(line)?.[1]))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

function connects(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 1_000 });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

describe.skipIf(process.platform === 'win32')('BrowserRuntime on the test Chromium', () => {
  let userData: string | undefined;
  let runtime: BrowserRuntime | undefined;

  afterEach(async () => {
    await runtime?.stop();
    if (userData) rmSync(userData, { recursive: true, force: true });
  });

  it('starts hidden on a loopback endpoint and leaves no process after stop', async () => {
    userData = mkdtempSync(join(tmpdir(), 'brief-runtime-'));
    runtime = new BrowserRuntime({
      executablePath: testChromiumPath(),
      userData,
      spawn: (command, args, options) => spawn(command, args, options),
      clock: systemClock,
      extraArgs: TEST_CHROMIUM_ARGS,
    });
    expect(runtime.mode()).toBe('stopped');
    expect(runtime.endpoint()).toBeNull();

    const { endpoint } = await runtime.start('hidden');
    expect(runtime.mode()).toBe('hidden');
    expect(runtime.endpoint()).toBe(endpoint);
    const url = new URL(endpoint);
    expect(url.hostname).toBe('127.0.0.1');
    const port = Number(url.port);
    expect(port).toBeGreaterThan(0);

    expect(await connects('127.0.0.1', port)).toBe(true);
    const external = Object.values(networkInterfaces())
      .flat()
      .filter((address) => address && !address.internal)
      .map((address) => address!.address);
    for (const address of external) expect(await connects(address, port)).toBe(false);
    if (process.platform === 'darwin') {
      const listeners = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' })
        .split('\n')
        .slice(1)
        .filter(Boolean);
      expect(listeners.length).toBeGreaterThan(0);
      for (const line of listeners) expect(line).toMatch(/127\.0\.0\.1:\d+ \(LISTEN\)/);
    }

    const profileDir = browserProfileDir(userData);
    expect(processesOfProfile(profileDir).length).toBeGreaterThan(0);
    await runtime.stop();
    expect(runtime.mode()).toBe('stopped');
    expect(runtime.endpoint()).toBeNull();
    // Chrome's helper processes leave just after the browser process. Give them a few seconds.
    const deadline = Date.now() + 5_000;
    while (processesOfProfile(profileDir).length > 0 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 100));
    expect(processesOfProfile(profileDir)).toEqual([]);
  }, 60_000);

  it('returns the running endpoint when started twice in the same mode', async () => {
    userData = mkdtempSync(join(tmpdir(), 'brief-runtime-'));
    let spawned = 0;
    runtime = new BrowserRuntime({
      executablePath: testChromiumPath(),
      userData,
      spawn: (command, args, options) => {
        spawned += 1;
        return spawn(command, args, options);
      },
      clock: systemClock,
      extraArgs: TEST_CHROMIUM_ARGS,
    });
    const [a, b] = await Promise.all([runtime.start('hidden'), runtime.start('hidden')]);
    expect(a.endpoint).toBe(b.endpoint);
    expect(spawned).toBe(1);
  }, 60_000);

  it('stops an orphan Chrome of an earlier run on the Brief profile and starts with 0 pages', async () => {
    // Task 1.10: main crashed and left its Chrome running on the profile.
    userData = mkdtempSync(join(tmpdir(), 'brief-runtime-'));
    const profileDir = await ensureBrowserProfile(userData);
    const orphan = await startTestChromium({ profileDir });
    const orphanExited = new Promise<void>((resolve) => orphan.process.once('exit', () => resolve()));
    try {
      const earlier = await attachBrowser(orphan.endpoint);
      for (let i = 0; i < 2; i++) await earlier.newPage();
      expect((await earlier.pages()).length).toBeGreaterThanOrEqual(2);
      await earlier.close();

      runtime = new BrowserRuntime({
        executablePath: testChromiumPath(),
        userData,
        spawn: (command, args, options) => spawn(command, args, options),
        clock: systemClock,
        extraArgs: TEST_CHROMIUM_ARGS,
      });
      const { endpoint } = await runtime.start('hidden');
      // The orphan exited before or during the start, so this wait ends at once.
      await orphanExited;
      expect(orphan.process.exitCode !== null || orphan.process.signalCode !== null).toBe(true);

      const fresh = await attachBrowser(endpoint);
      try {
        expect(await fresh.pages()).toEqual([]);
      } finally {
        await fresh.close();
      }
    } finally {
      await orphan.stop();
    }
  }, 90_000);

  it('never stops a Chrome of another profile that a stale lock names', async () => {
    userData = mkdtempSync(join(tmpdir(), 'brief-runtime-'));
    const profileDir = await ensureBrowserProfile(userData);
    const otherDir = mkdtempSync(join(tmpdir(), 'brief-runtime-other-'));
    const other = await startTestChromium({ profileDir: otherDir });
    try {
      symlinkSync(`${hostname()}-${other.process.pid}`, join(profileDir, 'SingletonLock'));
      runtime = new BrowserRuntime({
        executablePath: testChromiumPath(),
        userData,
        spawn: (command, args, options) => spawn(command, args, options),
        clock: systemClock,
        extraArgs: TEST_CHROMIUM_ARGS,
      });
      await runtime.start('hidden');
      expect(other.process.exitCode).toBeNull();
      expect(other.process.signalCode).toBeNull();
      const stillThere = await attachBrowser(other.endpoint);
      await stillThere.close();
    } finally {
      await other.stop();
      rmSync(otherDir, { recursive: true, force: true });
    }
  }, 90_000);

  it('starts visible with no endpoint after it set restore-on-startup hidden, and ends on stop', async () => {
    // add-browser-session-sources D3, D4: a visible Chrome has no DevTools endpoint.
    userData = mkdtempSync(join(tmpdir(), 'brief-runtime-'));
    const spawned: string[][] = [];
    runtime = new BrowserRuntime({
      executablePath: testChromiumPath(),
      userData,
      spawn: (command, args, options) => (spawned.push(args), spawn(command, args, options)),
      clock: systemClock,
      extraArgs: TEST_CHROMIUM_ARGS,
    });
    const { exited } = await runtime.startVisible(['about:blank'], { headless: true });
    expect(runtime.mode()).toBe('visible');
    expect(runtime.endpoint()).toBeNull();
    // A new profile: 1 hidden start set restore-on-startup, then the visible start.
    expect(spawned).toHaveLength(2);
    expect(spawned[0]).toContain('--remote-debugging-port=0');
    expect(spawned[1]!.some((arg) => arg.startsWith('--remote-debugging'))).toBe(false);
    expect(restoreOnStartupIsOn(browserProfileDir(userData))).toBe(true);
    let ended = false;
    void exited.then(() => (ended = true));
    await runtime.stop();
    await exited;
    expect(ended).toBe(true);
    expect(runtime.mode()).toBe('stopped');
    // The next start is hidden again, with its endpoint.
    const { endpoint } = await runtime.start('hidden');
    expect(runtime.endpoint()).toBe(endpoint);
  }, 90_000);

  // Value: protects=a quit that cannot wait (a signal, the exit of main) still ends the Brief-owned Chrome, and the
  // next start of Brief ends a Chrome that a dead Brief left, before any use; fails_when=Chrome stays running after
  // Brief, or the start leaves the orphan holding the profile; why_new=first real app import 2026-12-06 (a SIGTERM left
  // the hidden Chrome running); seam=none
  it('killNow ends the running Chrome without waiting, and stopOrphan ends a Chrome that an earlier run left', async () => {
    userData = mkdtempSync(join(tmpdir(), 'brief-runtime-'));
    const make = (): BrowserRuntime =>
      new BrowserRuntime({
        executablePath: testChromiumPath(),
        userData: userData!,
        spawn: (command, args, options) => spawn(command, args, options),
        clock: systemClock,
        extraArgs: TEST_CHROMIUM_ARGS,
      });
    const profileDir = browserProfileDir(userData);
    const gone = async (): Promise<boolean> => {
      const deadline = Date.now() + 10_000;
      while (processesOfProfile(profileDir).length > 0 && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 100));
      return processesOfProfile(profileDir).length === 0;
    };
    // No profile yet: nothing to stop, and no folder is made.
    await make().stopOrphan();
    expect(processesOfProfile(profileDir)).toEqual([]);

    runtime = make();
    await runtime.start('hidden');
    runtime.killNow();
    expect(await gone()).toBe(true);

    // A dead Brief: its Chrome runs on, and the next Brief has not used the browser yet.
    const orphan = await startTestChromium({ profileDir });
    try {
      runtime = make();
      await runtime.stopOrphan();
      expect(await gone()).toBe(true);
      expect(runtime.mode()).toBe('stopped');
    } finally {
      await orphan.stop();
    }
  }, 90_000);

  // Value: protects=a hidden Chrome ends soon after Brief dies without cleanup (a crash, SIGKILL), so it does not run
  // on and hold the profile; fails_when=the hidden Chrome outlives the process that started it; why_new=test runs left
  // 18 hidden Chromes running 2026-12-07; seam=a child Node process that runs the real session
  it('ends the hidden Chrome soon after the process that started it dies without cleanup', async () => {
    userData = mkdtempSync(join(tmpdir(), 'brief-runtime-'));
    const profileDir = browserProfileDir(userData);
    const script = join(userData, 'start-hidden.mts');
    writeFileSync(
      script,
      [
        `import { createBrowserSession } from ${JSON.stringify(fileURLToPath(new URL('./index.ts', import.meta.url)))};`,
        `import { TEST_CHROMIUM_ARGS, testChromiumPath } from ${JSON.stringify(
          fileURLToPath(new URL('../../shared/node/browser-session/testing/chromium.ts', import.meta.url)),
        )};`,
        'const session = createBrowserSession({ userData: process.argv[2], executablePath: testChromiumPath(),',
        '  extraArgs: TEST_CHROMIUM_ARGS, isUsable: () => true });',
        "await session.runtime.start('hidden');",
        "process.stdout.write('started\\n');",
        'setInterval(() => undefined, 60_000);',
      ].join('\n'),
    );
    const brief = spawn(process.execPath, ['--import', 'tsx', script, userData], {
      cwd: fileURLToPath(new URL('../../..', import.meta.url)),
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        let out = '';
        brief.stdout.on('data', (chunk: Buffer) => {
          out += chunk.toString();
          if (out.includes('started')) resolve();
        });
        brief.once('exit', (code) => reject(new Error(`the child exited with code ${code} before Chrome started`)));
      });
      expect(pidsOfProfile(profileDir).length).toBeGreaterThan(0);
      const killedAt = Date.now();
      brief.kill('SIGKILL');
      while (pidsOfProfile(profileDir).length > 0 && Date.now() - killedAt < 10_000)
        await new Promise((resolve) => setTimeout(resolve, 100));
      expect(pidsOfProfile(profileDir)).toEqual([]);
    } finally {
      brief.kill('SIGKILL');
      for (const pid of pidsOfProfile(profileDir)) process.kill(pid, 'SIGKILL');
    }
  }, 60_000);

  it('never stops a visible window that an earlier run left on the profile, and fails the start', async () => {
    userData = mkdtempSync(join(tmpdir(), 'brief-runtime-'));
    const make = (): BrowserRuntime =>
      new BrowserRuntime({
        executablePath: testChromiumPath(),
        userData: userData!,
        spawn: (command, args, options) => spawn(command, args, options),
        clock: systemClock,
        extraArgs: TEST_CHROMIUM_ARGS,
      });
    // The earlier run: its visible sign-in window stays open after that Brief ended.
    const earlier = make();
    const { exited } = await earlier.startVisible(['about:blank'], { headless: true });
    let ended = false;
    void exited.then(() => (ended = true));
    try {
      // It holds the profile once it wrote its lock.
      const lock = join(browserProfileDir(userData), 'SingletonLock');
      const deadline = Date.now() + 10_000;
      while (!lstatOrNull(lock) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
      runtime = make();
      await expect(runtime.start('hidden')).rejects.toThrow(/in use/);
      expect(runtime.mode()).toBe('stopped');
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(ended).toBe(false);
      expect(earlier.mode()).toBe('visible');
    } finally {
      await earlier.stop();
    }
  }, 60_000);

  it('reports a Chrome that exits before it listens', async () => {
    userData = mkdtempSync(join(tmpdir(), 'brief-runtime-'));
    runtime = new BrowserRuntime({
      executablePath: process.execPath,
      userData,
      spawn: (command, _args, options) => spawn(command, ['-e', 'process.exit(1)'], options),
      clock: systemClock,
    });
    await expect(runtime.start('hidden')).rejects.toThrow(/exited/);
    expect(runtime.mode()).toBe('stopped');
  }, 30_000);
});
