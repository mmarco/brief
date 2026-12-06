import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const require = createRequire(import.meta.url);
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

describe('platform dev dispatch', () => {
  it('plans literal Windows arguments and absolute checkout entry without a shell', () => {
    const { planDevLaunch } = require('../scripts/dev-launch-windows.cjs');
    const root = 'C:\\work trees\\Brief 文 & literal';
    const args = ['--user-data-dir=C:\\temp\\brief owned 文', '--inspect=9333', 'literal"&%!-value'];
    const plan = planDevLaunch({
      platform: 'win32',
      root,
      args,
      env: { ELECTRON_RENDERER_URL: 'http://localhost:5173', NODE_ENV: 'development' },
    });
    expect(plan.file).toBe(root + '\\node_modules\\electron\\dist\\electron.exe');
    expect(plan.args).toEqual([root + '\\out\\main\\index.js', ...args]);
    expect(plan.cwd).toBe(root);
    expect(plan.env).toMatchObject({
      BRIEF_DEV_PROJECT_DIR: root,
      ELECTRON_RENDERER_URL: 'http://localhost:5173',
      NODE_ENV: 'development',
    });
    expect(plan.shell).toBe(false);
  });

  it('retains the existing Mac executable wrapper and does not reinterpret flags', () => {
    const { planDevLaunch } = require('../scripts/dev-launch-windows.cjs');
    const plan = planDevLaunch({
      platform: 'darwin',
      root: '/work/Brief 文',
      args: ['--user-data-dir=/tmp/owned'],
      env: { BRIEF_GMAIL_FIXTURE: '1' },
    });
    expect(plan.file).toBe('/work/Brief 文/scripts/dev-launch.cjs');
    expect(plan.args).toEqual(['/work/Brief 文', '--user-data-dir=/tmp/owned']);
    expect(plan.env.BRIEF_GMAIL_FIXTURE).toBe('1');
  });

  // Electron names the app from the package.json beside its entry, and userData is <appData>/<name>. Given
  // out/main/index.js it falls back to "Electron" and Brief-Dev opens ~/Library/Application Support/Electron.
  it('launches the Mac bundle on the checkout folder, so the app is named from package.json', () => {
    const { planDevServer } = require('../scripts/dev.cjs');
    const checkout = resolve(__dirname, '..');
    // The simulated Mac plan needs a POSIX root; read this checkout's manifest through the host path.
    const root = process.platform === 'win32' ? '/work/brief' : checkout;
    const plan = planDevServer({ platform: 'darwin', root, args: [], env: {} });
    expect(plan.env.ELECTRON_ENTRY).toBe(root);
    const named = JSON.parse(readFileSync(join(checkout, 'package.json'), 'utf8'));
    expect(named.name).toBe('brief');
    expect(named.main).toBe('out/main/index.js');
  });

  it('separates Vite flags from Electron JSON arguments and pins the native executable', () => {
    const { planDevServer } = require('../scripts/dev.cjs');
    const root = 'C:\\work\\Brief';
    const plan = planDevServer({
      platform: 'win32',
      root,
      args: ['--port', '5199', '--', '--user-data-dir=C:\\temp\\owned', '--inspect=9001'],
      env: {
        ELECTRON_EXEC_PATH: 'wrong.cjs',
        ELECTRON_CLI_ARGS: '["--disable-gpu"]',
        ELECTRON_RENDERER_URL: 'http://localhost:5199',
      },
    });
    expect(plan.args.slice(1)).toEqual([
      'dev',
      '--port',
      '5199',
      '--',
      '--disable-gpu',
      '--user-data-dir=C:\\temp\\owned',
      '--inspect=9001',
    ]);
    expect(plan.args[0]).toBe(root + '\\node_modules\\electron-vite\\bin\\electron-vite.js');
    expect(plan.env.ELECTRON_ENTRY).toBe(root + '\\out\\main\\index.js');
    expect(plan.env.ELECTRON_EXEC_PATH).toBe(root + '\\node_modules\\electron\\dist\\electron.exe');
    expect(JSON.parse(plan.env.ELECTRON_CLI_ARGS)).toEqual([
      '--disable-gpu',
      '--user-data-dir=C:\\temp\\owned',
      '--inspect=9001',
    ]);
    expect(plan.env.BRIEF_DEV_PROJECT_DIR).toBe(root);
    expect(plan.shell).toBe(false);
  });

  it('rejects malformed inherited Electron argv before spawning a process', () => {
    const { planDevServer } = require('../scripts/dev.cjs');
    for (const value of ['{}', '[1]', 'not json'])
      expect(() =>
        planDevServer({ platform: 'win32', root: 'C:\\owned', args: [], env: { ELECTRON_CLI_ARGS: value } }),
      ).toThrow('invalid-electron-cli-args');
  });

  it('Windows preparation retains Electron/native/helper checks and omits the Mac bundle', () => {
    const { planDevPreparation } = require('../scripts/dev.cjs');
    const root = 'C:\\owned';
    const plans = planDevPreparation({ platform: 'win32', root });
    expect(plans.map((p: { args: string[] }) => p.args[0])).toEqual([
      root + '\\node_modules\\electron\\install.js',
      root + '\\scripts\\rebuild-native.cjs',
      root + '\\scripts\\install-helper.cjs',
    ]);
    expect(plans.every((p: { shell: boolean }) => p.shell === false)).toBe(true);
    const mac = planDevPreparation({ platform: 'darwin', root: '/owned' });
    expect(mac.at(-1)).toMatchObject({
      file: 'bash',
      args: ['/owned/scripts/build-dev-app.sh'],
      cwd: '/owned',
      shell: false,
    });
  });

  it('returns a real child failure code and a spawn failure truthfully', async () => {
    const { runCommand } = require('../scripts/dev.cjs');
    const root = mkdtempSync(join(tmpdir(), 'brief-dev-command-'));
    roots.push(root);
    const script = join(root, 'literal 文 & failure.cjs');
    writeFileSync(script, 'process.exit(23)');
    expect(
      await runCommand({ file: process.execPath, args: [script], cwd: root, env: process.env, shell: false }),
    ).toBe(23);
    expect(
      await runCommand({ file: join(root, 'absent.exe'), args: [], cwd: root, env: process.env, shell: false }),
    ).toBe(1);
  });

  it('cancels and settles a real owned CLI and allows a fresh invocation', async () => {
    const { runCommand } = require('../scripts/dev.cjs');
    const root = mkdtempSync(join(tmpdir(), 'brief-dev-cancel-'));
    roots.push(root);
    const script = join(root, 'wait.cjs');
    writeFileSync(script, 'setInterval(()=>{},1000)');
    const abort = new AbortController();
    const result = runCommand(
      { file: process.execPath, args: [script], cwd: root, env: process.env, shell: false },
      { signal: abort.signal },
    );
    setTimeout(() => abort.abort(), 100);
    expect(await result).not.toBe(0);
    expect(
      await runCommand({
        file: process.execPath,
        args: ['-e', 'process.exit(0)'],
        cwd: root,
        env: process.env,
        shell: false,
      }),
    ).toBe(0);
  });
});

it.skipIf(process.platform !== 'win32')('dev cancellation settles only after a detached descendant exits', async () => {
  const { runCommand } = require('../scripts/dev.cjs');
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'brief-dev-owned-tree-'));
  roots.push(root);
  const file = join(root, 'tree');
  const abort = new AbortController();
  const result = runCommand(
    {
      file: process.execPath,
      args: [resolve('tests/fixtures/owned-process-tree.cjs'), 'detached', file],
      cwd: root,
      env: process.env,
      shell: false,
    },
    { signal: abort.signal },
  );
  let leaf: { pid: number } | undefined;
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    const end = Date.now() + 10000;
    while (!leaf) {
      try {
        leaf = JSON.parse(readFileSync(file + '.leaf', 'utf8'));
      } catch {}
      if (Date.now() > end) throw Error('dev-owned-tree-not-ready');
      if (!leaf) await new Promise((r) => setTimeout(r, 20));
    }
    abort.abort();
    expect(await result).not.toBe(0);
    expect(alive(leaf.pid)).toBe(false);
  } finally {
    abort.abort();
    await result;
    if (!leaf) {
      try {
        leaf = JSON.parse(readFileSync(file + '.leaf', 'utf8'));
      } catch {}
    }
    if (leaf && alive(leaf.pid)) process.kill(leaf.pid);
  }
});
