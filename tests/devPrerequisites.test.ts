import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { cpSync } from 'node:fs';

const require = createRequire(import.meta.url);
// The bootstrap must load without any installed npm dependencies of its own.
const {
  dependencyProblems,
  planDependencyRepair,
  prepareDevelopment,
  withPreparationLock,
  requiredDevOutputs,
} = require('../scripts/dev-prerequisites.cjs');
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

function installFixture(platform = 'win32') {
  const root = mkdtempSync(path.join(tmpdir(), 'Brief Ω & checkout-'));
  roots.push(root);
  const json = (name: string, data: unknown) => {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), JSON.stringify(data));
  };
  const packages: Record<string, { version: string; optional?: boolean }> = {
    'node_modules/electron': { version: '44.3.0' },
    'node_modules/electron-vite': { version: '5.0.0' },
    'node_modules/electron-builder': { version: '26.15.3' },
    'node_modules/@electron/rebuild': { version: '4.0.0' },
    'node_modules/better-sqlite3': { version: '13.0.3' },
    'node_modules/brief-windows-process-host': { version: '1.0.0', optional: true },
    'node_modules/brief-windows-file-facts': { version: '1.0.0', optional: true },
    'node_modules/brief-sqlite-vec-win32-arm64': { version: '1.0.0', optional: true },
    'node_modules/brief-apple-contacts-native': { version: '1.0.0', optional: true },
    'node_modules/brief-apple-calendar-native': { version: '1.0.0', optional: true },
    'node_modules/node-mac-permissions': { version: '2.0.0', optional: true },
  };
  json('package.json', { name: 'fixture', version: '1.0.0' });
  json('package-lock.json', { lockfileVersion: 3, packages });
  json('node_modules/.package-lock.json', { lockfileVersion: 3, packages });
  for (const [key, entry] of Object.entries(packages)) json(key + '/package.json', entry);
  for (const file of ['electron/install.js', 'electron-vite/bin/electron-vite.js', 'electron-builder/cli.js']) {
    const target = path.join(root, 'node_modules', file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, '');
  }
  const npmEntry = path.join(root, 'npm-cli.js');
  writeFileSync(npmEntry, '');
  const sqliteBinary = path.join(root, 'node_modules/better-sqlite3/prebuilds', platform + '-arm64.node');
  mkdirSync(path.dirname(sqliteBinary), { recursive: true });
  writeFileSync(sqliteBinary, 'fixture bundled binary');
  return { root, options: { root, platform, arch: 'arm64' }, json, npmEntry };
}

describe('development dependency preflight', () => {
  it.each(['win32', 'darwin'])('accepts a complete %s installation', (platform) => {
    expect(dependencyProblems(installFixture(platform).options)).toEqual([]);
  });

  it('detects an absent dependency tree', () => {
    const fixture = installFixture();
    rmSync(path.join(fixture.root, 'node_modules'), { recursive: true });
    expect(dependencyProblems(fixture.options).join(' ')).toContain('node_modules');
  });

  it('rejects an unsupported OS before proposing a cold dependency repair', () => {
    const fixture = installFixture();
    rmSync(path.join(fixture.root, 'node_modules'), { recursive: true });
    expect(() => dependencyProblems({ ...fixture.options, platform: 'linux' })).toThrow(/unsupported.*platform/i);
  });

  it('detects lockfile drift and missing files despite installed metadata', () => {
    const fixture = installFixture();
    fixture.json('node_modules/electron/package.json', { version: '43.0.0' });
    rmSync(path.join(fixture.root, 'node_modules/electron-vite'), { recursive: true });
    const problems = dependencyProblems(fixture.options).join(' ');
    expect(problems).toContain('electron');
    expect(problems).toContain('electron-vite');
  });

  it('treats interrupted installed metadata as repairable', () => {
    const fixture = installFixture();
    writeFileSync(path.join(fixture.root, 'node_modules/.package-lock.json'), '{');
    expect(dependencyProblems(fixture.options).length).toBeGreaterThan(0);
  });

  it('reinstalls when a packaged SQLite prebuild is missing rather than asking its no-op builder', () => {
    const fixture = installFixture();
    rmSync(path.join(fixture.root, 'node_modules/better-sqlite3/prebuilds/win32-arm64.node'));
    expect(dependencyProblems(fixture.options).join(' ')).toContain('better-sqlite3');
  });

  it.each([
    ['win32', 'brief-windows-process-host'],
    ['win32', 'brief-sqlite-vec-win32-arm64'],
    ['darwin', 'brief-apple-contacts-native'],
    ['darwin', 'brief-apple-calendar-native'],
    ['darwin', 'node-mac-permissions'],
  ])('detects required optional package %s/%s', (platform, name) => {
    const fixture = installFixture(platform);
    rmSync(path.join(fixture.root, 'node_modules', name), { recursive: true });
    expect(dependencyProblems(fixture.options).join(' ')).toContain(name);
  });

  it('does not require Mac packages on Windows', () => {
    const fixture = installFixture();
    rmSync(path.join(fixture.root, 'node_modules/node-mac-permissions'), { recursive: true });
    expect(dependencyProblems(fixture.options)).toEqual([]);
  });

  it('detects a missing optional binary package for this OS and architecture', () => {
    const fixture = installFixture();
    const lock = {
      packages: {
        'node_modules/@img/sharp-win32-arm64': { version: '0.35.5', optional: true, os: ['win32'], cpu: ['arm64'] },
        'node_modules/@img/sharp-darwin-arm64': { version: '0.35.5', optional: true, os: ['darwin'], cpu: ['arm64'] },
      },
    };
    fixture.json('package-lock.json', lock);
    const problems = dependencyProblems(fixture.options).join(' ');
    expect(problems).toContain('@img/sharp-win32-arm64');
    expect(problems).not.toContain('@img/sharp-darwin-arm64');
  });

  it('does not block a Mac launch when an optional fsevents watcher is absent', () => {
    const fixture = installFixture('darwin');
    const lock = JSON.parse(readFileSync(path.join(fixture.root, 'package-lock.json'), 'utf8'));
    lock.packages['node_modules/fsevents'] = {
      version: '2.3.3',
      optional: true,
      os: ['darwin'],
      hasInstallScript: true,
    };
    fixture.json('package-lock.json', lock);
    expect(dependencyProblems(fixture.options)).toEqual([]);
  });

  it('plans a locked repair with literal npm arguments', () => {
    const fixture = installFixture();
    const plan = planDependencyRepair({
      root: fixture.root,
      env: { npm_execpath: fixture.npmEntry },
      nodePath: process.execPath,
    });
    expect(plan.file).toBe(process.execPath);
    expect(plan.args).toEqual([fixture.npmEntry, 'ci', '--include=dev', '--include=optional']);
    expect(plan.cwd).toBe(fixture.root);
    expect(plan.shell).toBe(false);
  });

  it('fails actionably instead of falling back to a shell npm shim', () => {
    const fixture = installFixture();
    expect(() => planDependencyRepair({ root: fixture.root, env: {} })).toThrow(/npm/i);
    expect(() => planDependencyRepair({ root: fixture.root, env: { npm_execpath: 'npm.cmd' } })).toThrow(/npm/i);
  });
});

function preparation(platform = 'win32') {
  const fixture = installFixture(platform);
  const events: string[] = [];
  const diagnostics: string[] = [];
  const controller = new AbortController();
  const plan = { file: process.execPath, args: ['prepare'], cwd: fixture.root, env: {}, shell: false };
  return {
    fixture,
    events,
    diagnostics,
    controller,
    options: {
      ...fixture.options,
      env: { npm_execpath: fixture.npmEntry },
      plans: [plan],
      signal: controller.signal,
      run: async (command: { args: string[] }, owner: { ownerHostPath?: string }) => {
        events.push(command.args[1] === 'ci' ? 'npm-ci' : 'prepare');
        if (platform === 'win32')
          expect(owner.ownerHostPath).toBe(
            path.join(fixture.root, 'src/native/windows-process-host/build/owned-process.exe'),
          );
        return 0;
      },
    },
    ports: {
      bootstrapHost: ({ root, bootstrap }: { root: string; bootstrap: boolean }) => {
        expect(root).toBe(fixture.root);
        expect(bootstrap).toBe(true);
        events.push('bootstrap');
      },
      verify: (): string[] => {
        events.push('verify');
        return [];
      },
      log: (message: string) => diagnostics.push(message),
      error: (message: string) => diagnostics.push(message),
    },
  };
}

describe('automatic development repair', () => {
  it('loads the bootstrap in a checkout with no node_modules', () => {
    const fixture = installFixture();
    rmSync(path.join(fixture.root, 'node_modules'), { recursive: true });
    mkdirSync(path.join(fixture.root, 'scripts'));
    for (const file of ['dev-prerequisites.cjs', 'check-install.cjs'])
      cpSync(path.resolve('scripts', file), path.join(fixture.root, 'scripts', file));
    expect(
      execFileSync(
        process.execPath,
        ['-e', "require('./scripts/dev-prerequisites.cjs');process.stdout.write('loaded')"],
        { cwd: fixture.root, encoding: 'utf8' },
      ),
    ).toBe('loaded');
  });
  it('bootstraps before a single locked repair and rechecks its filesystem outcome', async () => {
    const setup = preparation();
    const missing = 'node_modules/electron-vite/package.json';
    rmSync(path.join(setup.fixture.root, missing));
    const run = setup.options.run;
    setup.options.run = async (command, owner) => {
      const result = await run(command, owner);
      if (command.args[1] === 'ci') setup.fixture.json(missing, { version: '5.0.0' });
      return result;
    };
    expect(await prepareDevelopment(setup.options, setup.ports)).toBe(0);
    expect(setup.events).toEqual(['bootstrap', 'npm-ci', 'prepare', 'verify']);
  });

  it.each(['win32', 'darwin'])('does not reinstall a healthy %s checkout', async (platform) => {
    const setup = preparation(platform);
    expect(await prepareDevelopment(setup.options, setup.ports)).toBe(0);
    expect(setup.events).toEqual(platform === 'win32' ? ['bootstrap', 'prepare', 'verify'] : ['prepare', 'verify']);
  });

  it('does not continue when npm returns success without repairing dependencies', async () => {
    const setup = preparation();
    rmSync(path.join(setup.fixture.root, 'node_modules/electron-vite/package.json'));
    expect(await prepareDevelopment(setup.options, setup.ports)).toBe(1);
    expect(setup.events).toEqual(['bootstrap', 'npm-ci']);
    expect(setup.diagnostics.join(' ')).toContain('electron-vite');
  });

  it('propagates an install failure and permits a later repair', async () => {
    const setup = preparation();
    rmSync(path.join(setup.fixture.root, 'node_modules/electron-vite/package.json'));
    setup.options.run = async () => 23;
    expect(await prepareDevelopment(setup.options, setup.ports)).toBe(23);
    setup.fixture.json('node_modules/electron-vite/package.json', { version: '5.0.0' });
    setup.options.run = async () => 0;
    expect(await prepareDevelopment(setup.options, setup.ports)).toBe(0);
  });

  it('names a missing machine tool without invoking machine setup', async () => {
    const setup = preparation();
    setup.ports.bootstrapHost = () => {
      throw Error('sqlite-vec-msvc-missing');
    };
    expect(await prepareDevelopment(setup.options, setup.ports)).toBe(1);
    expect(setup.events).toEqual([]);
    expect(setup.diagnostics.join(' ')).toMatch(/msvc.*setup/i);
  });

  it('honors cancellation before bootstrap and between preparation commands', async () => {
    const setup = preparation();
    setup.controller.abort();
    expect(await prepareDevelopment(setup.options, setup.ports)).toBe(130);
    expect(setup.events).toEqual([]);
    const later = preparation();
    later.options.run = async () => {
      later.controller.abort();
      return 0;
    };
    expect(await prepareDevelopment(later.options, later.ports)).toBe(130);
    expect(later.events).not.toContain('verify');
  });

  it('does not declare preparation successful when final verification fails', async () => {
    const setup = preparation();
    setup.ports.verify = () => ['gog: required output missing'];
    expect(await prepareDevelopment(setup.options, setup.ports)).toBe(1);
    expect(setup.diagnostics.join(' ')).toContain('gog');
  });
});

describe('required development outputs', () => {
  it('accepts the pinned SQLite prebuild layout instead of the retired node-gyp output path', () => {
    const fixture = installFixture();
    const problems = requiredDevOutputs({ ...fixture.options, env: {} }).join(' ');
    expect(problems).not.toContain('better-sqlite3:');
  });
  it.each(['win32', 'darwin'])('names missing %s Electron and native outputs', (platform) => {
    const fixture = installFixture(platform);
    rmSync(path.join(fixture.root, 'node_modules/better-sqlite3/prebuilds'), { recursive: true });
    const problems = requiredDevOutputs({ ...fixture.options, env: {} }).join(' ');
    expect(problems).toContain('Electron');
    expect(problems).toContain('better-sqlite3');
    expect(problems).toContain(platform === 'win32' ? 'file-facts' : 'node-mac-permissions');
  });

  it.each(['win32', 'darwin'])(
    'names missing %s helpers and media even when installers swallow failures',
    (platform) => {
      const fixture = installFixture(platform);
      for (const name of ['imsg', 'gog', 'wacli', 'slacrawl', 'reader-media'])
        fixture.json(name + '.lock.json', {
          name,
          version: '1',
          skipEnv: 'BRIEF_SKIP_' + name.replace('-', '_').toUpperCase() + '_INSTALL',
        });
      const problems = requiredDevOutputs({ ...fixture.options, env: {} }).join(' ');
      expect(problems).toContain('gog');
      expect(problems).toContain('reader-media');
      const skipped = requiredDevOutputs({
        ...fixture.options,
        env: { BRIEF_SKIP_GOG_INSTALL: '1', BRIEF_SKIP_READER_MEDIA_INSTALL: '1' },
      }).join(' ');
      expect(skipped).not.toContain('gog:');
      expect(skipped).not.toContain('reader-media:');
    },
  );
});

describe('checkout preparation ownership', () => {
  it('serializes the same checkout even when callers inherit different temp directories', async () => {
    const fixture = installFixture();
    const a = path.join(fixture.root, 'temp-a'),
      b = path.join(fixture.root, 'temp-b');
    mkdirSync(a);
    mkdirSync(b);
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let secondEntered = false;
    let first: Promise<number> | undefined, second: Promise<number> | undefined;
    try {
      for (const key of ['TMP', 'TEMP', 'TMPDIR']) vi.stubEnv(key, a);
      first = withPreparationLock(fixture.root, undefined, async () => {
        entered();
        await held;
        return 0;
      });
      await started;
      for (const key of ['TMP', 'TEMP', 'TMPDIR']) vi.stubEnv(key, b);
      second = withPreparationLock(
        fixture.root,
        undefined,
        async () => {
          secondEntered = true;
          return 0;
        },
        { pollMs: 1 },
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(secondEntered).toBe(false);
    } finally {
      release();
      await Promise.all([first, second]);
      vi.unstubAllEnvs();
    }
    expect(secondEntered).toBe(true);
  });
  it('serializes the same checkout and releases after failure', async () => {
    const fixture = installFixture();
    const events: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const first = withPreparationLock(fixture.root, undefined, async () => {
      events.push('first');
      entered();
      await held;
      events.push('released');
      throw Error('failed');
    });
    const failed = expect(first).rejects.toThrow('failed');
    await started;
    const second = withPreparationLock(
      fixture.root,
      undefined,
      async () => {
        events.push('second');
        return 0;
      },
      { pollMs: 1 },
    );
    release();
    await failed;
    expect(await second).toBe(0);
    expect(events).toEqual(['first', 'released', 'second']);
  });

  it('does not serialize distinct worktrees', async () => {
    const a = installFixture(),
      b = installFixture();
    expect(
      await withPreparationLock(a.root, undefined, () => withPreparationLock(b.root, undefined, async () => 7)),
    ).toBe(7);
  });

  it.each([false, true, undefined])('reclaims only a proven-dead owner (%s)', async (alive) => {
    const fixture = installFixture();
    const lockFile = path.join(fixture.root, 'preparation.lock');
    writeFileSync(lockFile, JSON.stringify({ pid: 123, token: 'previous' }));
    const options = { lockFile, isAlive: () => alive, timeoutMs: 2, pollMs: 1 };
    const result = withPreparationLock(fixture.root, undefined, async () => 8, options);
    if (alive === false) {
      expect(await result).toBe(8);
      expect(existsSync(lockFile)).toBe(false);
    } else {
      await expect(result).rejects.toThrow(/preparation.*busy/i);
      expect(existsSync(lockFile)).toBe(true);
    }
  });

  it('cancels a wait without deleting the current owner', async () => {
    const fixture = installFixture();
    const lockFile = path.join(fixture.root, 'preparation.lock');
    writeFileSync(lockFile, JSON.stringify({ pid: process.pid, token: 'held' }));
    const controller = new AbortController();
    const pending = withPreparationLock(fixture.root, controller.signal, async () => 0, { lockFile });
    controller.abort();
    await expect(pending).rejects.toThrow(/cancel/i);
    expect(existsSync(lockFile)).toBe(true);
  });

  it('bounds the default wait at ten minutes without stealing unreadable ownership', async () => {
    const fixture = installFixture();
    const lockFile = path.join(fixture.root, 'preparation.lock');
    writeFileSync(lockFile, '{');
    let clock = 0;
    await expect(
      withPreparationLock(fixture.root, undefined, async () => 0, {
        lockFile,
        now: () => clock,
        sleep: async () => {
          clock = 600000;
        },
      }),
    ).rejects.toThrow(/preparation.*busy/i);
    expect(existsSync(lockFile)).toBe(true);
  });
});
