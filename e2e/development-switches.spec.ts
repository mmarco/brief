/**
 * gate-dev-switches-at-build-time, task 6.1: a bundle built without development switches cannot get them from an
 * argument or the environment, proved on a real build in stock Electron.
 *
 * The package script proves the same thing on the signed app (scripts/mac/package.cjs, devSwitchesProblem), but it
 * needs the signing identity. This spec needs none: it builds main a second time without the switches and runs its
 * `--brief-smoke` with a `--brief-env` argument and a binary override present.
 */
import { expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestProfile } from './helpers/profileOwnership';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
// Inside the checkout, so the bundle's external packages (better-sqlite3, …) resolve from node_modules.
const RELEASE_BUILD = join(ROOT, 'node_modules', '.cache', 'brief-development-switches-spec');
const ELECTRON = createRequire(import.meta.url)('electron') as unknown as string;

/** Runs `--brief-smoke` on a main bundle with a development argument and a binary override present. */
function smoke(entry: string): { status: number | null; output: string } {
  const profile = createTestProfile();
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, BRIEF_IMSG_BINARY: '/usr/bin/false' };
    // The launcher's own name must not decide the result: only the bundle and the hostile inputs below do.
    delete env.BRIEF_DEV_PROJECT_DIR;
    delete env.ELECTRON_RUN_AS_NODE;
    const run = spawnSync(
      ELECTRON,
      [entry, '--brief-smoke', `--user-data-dir=${profile.profileDir}`, `--brief-env=BRIEF_DEV_PROJECT_DIR=${ROOT}`],
      { cwd: ROOT, env, encoding: 'utf8', timeout: 90_000 },
    );
    return { status: run.status, output: `${run.stdout}${run.stderr}` };
  } finally {
    profile.cleanup();
  }
}

test.describe('development switches are a property of the build', () => {
  test.skip(process.platform !== 'darwin', 'Verified on macOS only; the Windows check is recorded in TODOS.md');

  test.beforeAll(() => {
    rmSync(RELEASE_BUILD, { recursive: true, force: true });
    mkdirSync(RELEASE_BUILD, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.BRIEF_BUILD_DEV_SWITCHES;
    const build = spawnSync(
      process.execPath,
      [
        join(ROOT, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'),
        'build',
        '--outDir',
        join(RELEASE_BUILD, 'out'),
      ],
      { cwd: ROOT, env, encoding: 'utf8', timeout: 240_000 },
    );
    expect(build.status, `${build.stdout}${build.stderr}`.slice(-2000)).toBe(0);
  });

  test.afterAll(() => {
    rmSync(RELEASE_BUILD, { recursive: true, force: true });
  });

  test('a build without switches ignores --brief-env and removes a binary override', () => {
    test.setTimeout(120_000);
    const run = smoke(join(RELEASE_BUILD, 'out', 'main', 'index.js'));
    expect(run.output).toContain('[smoke] development-switches off');
    expect(run.output).not.toContain('[smoke] development-switches on');
    expect(run.status, run.output).toBe(0);
  });

  test('the build the specs run has switches, so the same inputs turn development behaviour on', () => {
    test.setTimeout(120_000);
    const entry = join(ROOT, 'out', 'main', 'index.js');
    expect(existsSync(entry), 'Run the Electron preparation (scripts/e2e-prepare.cjs) first').toBe(true);
    const run = smoke(entry);
    expect(run.output).toContain('[smoke] development-switches on');
    expect(run.status, run.output).toBe(0);
  });
});
