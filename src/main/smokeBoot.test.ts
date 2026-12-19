import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false, exit: vi.fn() } }));
const { briefSmokeRequested, devSwitchesLine, liveTestGuardLine, packagedChecks, runBriefSmoke } =
  await import('./smokeBoot');

const OFF = { compiled: false, env: {} };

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
          name: 'better-sqlite3',
          run: () => {
            throw new Error('Cannot find module better_sqlite3.node');
          },
        },
        { name: 'sqlite-vec', run: () => undefined },
      ],
      (line) => lines.push(line),
      OFF,
    );
    expect(code).toBe(1);
    expect(lines).toEqual([
      '[smoke] better-sqlite3 failed: Cannot find module better_sqlite3.node',
      '[smoke] sqlite-vec ok',
      '[smoke] development-switches off',
      '[smoke] failed',
    ]);
  });

  // Value: protects=self-contained-mac-install D8 (package:mac fails unless the packaged app loads its bindings);
  // fails_when=a packaged build stops loading SQLite or sqlite-vec before it ships; seam=packagedChecks
  it('loads the SQLite bindings', () => {
    expect(packagedChecks().map((c) => c.name)).toEqual(['better-sqlite3', 'sqlite-vec']);
  });
});

// Value: protects=gate-dev-switches-at-build-time decision 7 (package:mac fails when a packaged app has development
// switches); fails_when=the smoke run stops reporting the state, or reports off while a development name survived.
describe('--brief-smoke development switches line', () => {
  it('is off only for a build without switches whose environment has no development name', () => {
    expect(devSwitchesLine({ compiled: false, env: {} })).toBe('[smoke] development-switches off');
    expect(devSwitchesLine({ compiled: false, env: { BRIEF_WORK_DOMAINS: 'example.com', PATH: '/bin' } })).toBe(
      '[smoke] development-switches off',
    );
  });

  it('is on for a build with switches, and when a development name is still in the environment', () => {
    const on = '[smoke] development-switches on';
    expect(devSwitchesLine({ compiled: true, env: {} })).toBe(on);
    expect(devSwitchesLine({ compiled: false, env: { BRIEF_DEV_PROJECT_DIR: '/x' } })).toBe(on);
    expect(devSwitchesLine({ compiled: false, env: { BRIEF_IMSG_BINARY: '' } })).toBe(on);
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

// Value: protects=add-personal-test-profiles D12 (the live tests confirm the guard before the first test); fails_when=
// the smoke run does not report the guard, or the line holds an allowlist value; why_new=task 7.5; seam=liveTestGuardLine
describe('--brief-smoke live test guard line', () => {
  it('reports an inactive guard', () => {
    expect(liveTestGuardLine({ active: false, allowlistValid: false, entries: {}, limit: null, dispatched: 0 })).toBe(
      '[smoke] live-test-guard inactive',
    );
  });

  it('reports an active guard by counts only', () => {
    const line = liveTestGuardLine({
      active: true,
      allowlistValid: true,
      entries: { gmail: 2, slack: 1 },
      limit: 5,
      dispatched: 0,
    });
    expect(line).toBe('[smoke] live-test-guard active allowlist=valid entries=gmail:2,slack:1 limit=5');
    expect(liveTestGuardLine({ active: true, allowlistValid: false, entries: {}, limit: null, dispatched: 0 })).toBe(
      '[smoke] live-test-guard active allowlist=invalid entries=none limit=none',
    );
  });

  it('follows the development switches line when the run is given the guard state', () => {
    const lines: string[] = [];
    const guard = { active: true, allowlistValid: true, entries: { gmail: 1 }, limit: 5, dispatched: 0 };
    runBriefSmoke([], (line) => lines.push(line), { compiled: true, env: {} }, guard);
    expect(lines).toEqual([
      '[smoke] development-switches on',
      '[smoke] live-test-guard active allowlist=valid entries=gmail:1 limit=5',
      '[smoke] passed',
    ]);
  });
});
