import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false, exit: vi.fn() } }));
const { briefSmokeRequested, devSwitchesLine, packagedChecks, runBriefSmoke } = await import('./smokeBoot');

const OFF = { compiled: false, env: {} };
const { APPLE_NATIVE_BINDINGS } = await import('../shared/node/nativeBinding');

describe('--brief-smoke', () => {
  it('runs right after devBoot, before the rest of the main bundle evaluates', () => {
    const index = readFileSync(join(__dirname, 'index.ts'), 'utf8');
    const imports = [...index.matchAll(/^import\s[^;]*?['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    expect(imports.slice(0, 2)).toEqual(['./devBoot.js', './smokeBoot.js']);
  });

  it('is requested only by its exact flag', () => {
    expect(briefSmokeRequested(['/Brief.app/Contents/MacOS/Brief', '--brief-smoke'])).toBe(true);
    expect(briefSmokeRequested(['/Brief.app/Contents/MacOS/Brief'])).toBe(false);
    expect(briefSmokeRequested(['/Brief.app/Contents/MacOS/Brief', '--brief-smoke=1'])).toBe(false);
  });

  it('runs every check and exits 0 when all load', () => {
    const lines: string[] = [];
    const ran: string[] = [];
    const code = runBriefSmoke(
      [
        { name: 'better-sqlite3', run: () => void ran.push('a') },
        { name: 'sqlite-vec', run: () => void ran.push('b') },
      ],
      (line) => lines.push(line),
      OFF,
    );
    expect(code).toBe(0);
    expect(ran).toEqual(['a', 'b']);
    expect(lines).toEqual([
      '[smoke] better-sqlite3 ok',
      '[smoke] sqlite-vec ok',
      '[smoke] development-switches off',
      '[smoke] passed',
    ]);
  });

  it('exits 1 naming the binding that failed, and still runs the rest', () => {
    const lines: string[] = [];
    const code = runBriefSmoke(
      [
        {
          name: 'apple-contacts',
          run: () => {
            throw new Error('Cannot find module contacts.node');
          },
        },
        { name: 'sqlite-vec', run: () => undefined },
      ],
      (line) => lines.push(line),
      OFF,
    );
    expect(code).toBe(1);
    expect(lines).toEqual([
      '[smoke] apple-contacts failed: Cannot find module contacts.node',
      '[smoke] sqlite-vec ok',
      '[smoke] development-switches off',
      '[smoke] failed',
    ]);
  });

  // Value: protects=self-contained-mac-install D8 (package:mac fails unless the packaged app loads its bindings);
  // fails_when=a new Apple native binding ships without a smoke load, so a packaging gap reaches the second Mac;
  // seam=packagedChecks
  it('loads every Apple native binding on macOS, and none elsewhere', () => {
    const resourceDirs = Object.values(APPLE_NATIVE_BINDINGS).map((b) => b.resource.split('/')[0]);
    const darwin = packagedChecks('darwin').map((c) => c.name);
    expect(darwin.slice(0, 2)).toEqual(['better-sqlite3', 'sqlite-vec']);
    expect(darwin.slice(2).sort()).toEqual([...resourceDirs].sort());
    expect(packagedChecks('win32').map((c) => c.name)).toEqual(['better-sqlite3', 'sqlite-vec']);
  });
});

// Value: protects=gate-dev-switches-at-build-time decision 7 (package:mac fails when a packaged app has development
// switches); fails_when=the smoke run stops reporting the state, or reports off while a development name survived.
describe('--brief-smoke development switches line', () => {
  it('is off only for a build without switches whose environment has no development name', () => {
    expect(devSwitchesLine({ compiled: false, env: {} })).toBe('[smoke] development-switches off');
    expect(devSwitchesLine({ compiled: false, env: { BRIEF_GMAIL_OAUTH_CLIENT_ID: 'id', PATH: '/bin' } })).toBe(
      '[smoke] development-switches off',
    );
  });

  it('is on for a build with switches, and when a development name is still in the environment', () => {
    const on = '[smoke] development-switches on';
    expect(devSwitchesLine({ compiled: true, env: {} })).toBe(on);
    expect(devSwitchesLine({ compiled: false, env: { BRIEF_DEV_PROJECT_DIR: '/x' } })).toBe(on);
    expect(devSwitchesLine({ compiled: false, env: { BRIEF_GOG_BINARY: '' } })).toBe(on);
  });

  it('does not change the exit code', () => {
    const lines: string[] = [];
    const code = runBriefSmoke([{ name: 'sqlite-vec', run: () => undefined }], (line) => lines.push(line), {
      compiled: true,
      env: {},
    });
    expect(code).toBe(0);
    expect(lines).toEqual(['[smoke] sqlite-vec ok', '[smoke] development-switches on', '[smoke] passed']);
  });
});
