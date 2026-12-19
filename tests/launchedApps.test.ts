import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { profilePids, reapLedger, reapProfile, trackLaunch } from '../e2e/helpers/launchedApps';

const made: string[] = [];
const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0))
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  delete process.env.BRIEF_E2E_LAUNCH_LEDGER;
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

/** A stand-in for a Brief-Dev process: a detached process that carries the profile argument, like the app's processes. */
function fakeApp(profileDir: string): ChildProcess {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', '--', `--user-data-dir=${profileDir}`], {
    detached: true,
    stdio: 'ignore',
  });
  children.push(child);
  return child;
}

const exited = (child: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once('exit', () => resolve());
  });

describe('launched test apps', () => {
  it('finds only the processes that use exactly this profile', () => {
    const ps = [
      '  101 /Apps/Brief-Dev.app/Contents/MacOS/Brief-Dev --user-data-dir=/tmp/a/profile --inspect=1',
      '  102 /Apps/Brief-Dev.app/Contents/Frameworks/Helper --type=renderer --user-data-dir=/tmp/a/profile',
      '  103 /Apps/Brief-Dev.app/Contents/MacOS/Brief-Dev --user-data-dir=/tmp/a/profile-2',
      '  104 /Apps/Brief-Dev.app/Contents/MacOS/Brief-Dev --user-data-dir=/tmp/b/profile',
      '  105 /bin/zsh -c grep /tmp/a/profile',
    ].join('\n');
    expect(profilePids(ps, '/tmp/a/profile')).toEqual([101, 102]);
  });

  // Brief's sign-in Chrome runs on a folder inside the profile, under the resolved path (macOS /var -> /private/var),
  // and outlives the app, so a timed-out spec leaked it.
  it("also finds the app's sign-in browser inside the profile, under the profile's resolved path", () => {
    const ps = [
      '  201 /Apps/Brief-Dev.app/Contents/MacOS/Brief-Dev --user-data-dir=/var/t/profile',
      '  202 /Apps/Chrome for Testing --user-data-dir=/private/var/t/profile/browser-profile --remote-debugging-port=0',
      '  203 /Apps/Chrome for Testing --type=renderer --user-data-dir=/private/var/t/profile/browser-profile',
      '  204 /Apps/Chrome for Testing --user-data-dir=/private/var/t/profile-2/browser-profile',
      '  205 /Apps/Chrome for Testing --user-data-dir=/var/t/other/browser-profile',
    ].join('\n');
    expect(profilePids(ps, ['/var/t/profile', '/private/var/t/profile'])).toEqual([201, 202, 203]);
  });

  it.skipIf(process.platform === 'win32')(
    'stops a running app of the profile and leaves other profiles alone',
    async () => {
      const mine = join(tempDir('brief-launched-'), 'profile');
      const other = join(tempDir('brief-launched-'), 'profile');
      const app = fakeApp(mine);
      const bystander = fakeApp(other);
      await new Promise((r) => setTimeout(r, 200));
      expect(reapProfile(mine)).toBeGreaterThan(0);
      await exited(app);
      expect(app.signalCode).toBe('SIGKILL');
      expect(bystander.exitCode).toBeNull();
      expect(bystander.signalCode).toBeNull();
    },
  );

  it.skipIf(process.platform === 'win32')(
    'records each launch in the run ledger, and the ledger stops what is still running',
    async () => {
      const ledger = join(tempDir('brief-ledger-'), 'launched.txt');
      writeFileSync(ledger, '');
      process.env.BRIEF_E2E_LAUNCH_LEDGER = ledger;
      const profile = join(tempDir('brief-launched-'), 'profile');
      const release = trackLaunch(profile);
      expect(readFileSync(ledger, 'utf8').split('\n')).toContain(profile);
      const app = fakeApp(profile);
      await new Promise((r) => setTimeout(r, 200));
      release();
      expect(reapLedger(ledger)).toBeGreaterThan(0);
      await exited(app);
      expect(app.signalCode).toBe('SIGKILL');
    },
  );
});
