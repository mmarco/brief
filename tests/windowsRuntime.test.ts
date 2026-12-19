import { mkdtempSync, mkdirSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, resolve, win32 } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { buildSync } from 'esbuild';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveDevLogFile, sanitizedBootArgs } from '../src/main/devLog';
const made: string[] = [];
afterEach(() => {
  for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true });
});
function boot(platform: 'win32' | 'darwin') {
  const root = mkdtempSync(join(tmpdir(), 'brief-boot-runtime-'));
  made.push(root);
  const home = join(root, 'home'),
    profile = join(root, 'profile'),
    file = join(root, 'out/main/boot.mjs');
  mkdirSync(home);
  mkdirSync(profile);
  const secret = 'fixture-secret-for-redaction-only';
  buildSync({
    entryPoints: [resolve('src/main/devBoot.ts')],
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'esm',
    define: { __BRIEF_DEV_SWITCHES__: 'true' },
    logLevel: 'silent',
    banner: { js: 'Object.defineProperty(process, "platform", { value: ' + JSON.stringify(platform) + ' });' },
  });
  const child = spawnSync(
    process.execPath,
    [file, '--user-data-dir=' + profile, '--brief-env=ANTHROPIC_API_KEY=' + secret],
    {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        USERPROFILE: home,
        LOCALAPPDATA: join(home, 'AppData/Local'),
        APPDATA: join(home, 'AppData/Roaming'),
        BRIEF_DEV_PROJECT_DIR: root,
      },
      encoding: 'utf8',
      windowsHide: true,
    },
  );
  return { root, home, profile, secret, child };
}
describe('Windows bootstrap paths and privacy', () => {
  it('uses the explicit Electron profile logs on Windows and retains the Mac shared log path', () => {
    expect(
      resolveDevLogFile({
        platform: 'win32',
        home: 'C:\\Users\\Test',
        userDataDir: 'C:\\Owned\\profile',
        localAppData: 'C:\\Users\\Test\\AppData\\Local',
      }),
    ).toBe('C:\\Owned\\profile\\logs\\main.log');
    expect(
      resolveDevLogFile({
        platform: 'win32',
        home: 'C:\\Users\\Test',
        localAppData: 'C:\\Users\\Test\\AppData\\Local',
      }),
    ).toBe(win32.join('C:\\Users\\Test\\AppData\\Local', 'Brief-Dev', 'logs', 'main.log'));
    expect(resolveDevLogFile({ platform: 'darwin', home: '/Users/test' })).toBe(
      '/Users/test/Library/Logs/Brief-Dev/main.log',
    );
  });
  it('redacts forwarded environment values without changing entry or profile argv', () => {
    const args = [
      'electron',
      '/owned/entry.js',
      '--brief-env=ANTHROPIC_API_KEY=sensitive=value',
      '--user-data-dir=/owned/profile',
      '--brief-env=BRIEF_GMAIL_FIXTURE=1',
    ];
    expect(sanitizedBootArgs(args)).toEqual([
      'electron',
      '/owned/entry.js',
      '--brief-env=ANTHROPIC_API_KEY=<redacted>',
      '--user-data-dir=/owned/profile',
      '--brief-env=BRIEF_GMAIL_FIXTURE=<redacted>',
    ]);
    expect(args[2]).toContain('sensitive=value');
  });
  it.skipIf(process.platform !== 'win32')(
    'writes the first real bootstrap line to its owned Windows profile without a TCC warning or secret',
    () => {
      const result = boot('win32');
      expect(result.child.status, result.child.stderr).toBe(0);
      expect(result.child.stderr).not.toContain('[TCC]');
      const log = readFileSync(join(result.profile, 'logs/main.log'), 'utf8');
      expect(log).toContain('[boot]');
      expect(log).not.toContain(result.secret);
      expect(existsSync(join(result.home, 'Library/Logs/Brief-Dev'))).toBe(false);
    },
  );
  it.skipIf(process.platform !== 'win32')(
    'retains Mac TCC selection and the existing Mac log directory while redacting values',
    () => {
      const result = boot('darwin');
      expect(result.child.status, result.child.stderr).toBe(0);
      expect(result.child.stderr).toContain('[TCC]');
      const log = readFileSync(join(result.home, 'Library/Logs/Brief-Dev/main.log'), 'utf8');
      expect(log).toContain('[boot]');
      expect(log).not.toContain(result.secret);
    },
  );
});

it('rotates actual owned log files and retains only the bounded generations', async () => {
  const fs = await import('node:fs');
  const { createDevLog } = await import('../src/main/devLog');
  const root = mkdtempSync(join(tmpdir(), 'brief-real-log-'));
  made.push(root);
  const file = join(root, 'main.log');
  const log = createDevLog(
    file,
    {
      appendFileSync: fs.appendFileSync,
      statSync: (path) => fs.statSync(path),
      renameSync: fs.renameSync,
      rmSync: fs.rmSync,
    },
    { maxBytes: 64, keep: 2, checkEvery: 1 },
  );
  log.markSession('[boot] owned-session\n');
  expect(log.write('[boot] owned-session\n')).toBe(true);
  for (let n = 0; n < 10; n++) expect(log.write('owned line ' + n + ' ' + 'x'.repeat(80) + '\n')).toBe(true);
  expect(fs.readdirSync(root).sort()).toEqual(['main.1.log', 'main.2.log', 'main.log']);
  for (const name of fs.readdirSync(root))
    expect(readFileSync(join(root, name), 'utf8')).toContain('[boot] owned-session');
});
