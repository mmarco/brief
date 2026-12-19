/**
 * Stop the test apps a run started, even when a spec never reaches its `close()`.
 *
 * On macOS `launchServices` starts Brief-Dev.app through `open`, so the app is a child of launchd, not of the
 * Playwright worker. A test that times out abandons its `finally`, and the worker exits with the app still running.
 * Each launch is therefore tracked by its isolated profile: the worker stops its still-open apps when it exits, and
 * the run's global teardown stops anything in its ledger (for a worker that was killed). Only processes whose
 * `--user-data-dir` is a profile this run launched, or a folder inside one, are stopped.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, realpathSync } from 'node:fs';

const live = new Set<string>();
let exitHookInstalled = false;

/**
 * The pids in `ps -o pid=,command=` output whose `--user-data-dir` is one of these profile paths or a folder inside one
 * (Brief's sign-in browser runs on `<profile>/browser-profile` and outlives the app).
 */
export function profilePids(psOutput: string, userDataDirs: string | readonly string[]): number[] {
  const roots = typeof userDataDirs === 'string' ? [userDataDirs] : userDataDirs;
  const pids: number[] = [];
  for (const line of psOutput.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const dirs = [...match[2]!.matchAll(/--user-data-dir=(\S+)/g)].map((m) => m[1]!.replace(/\/+$/, ''));
    if (!dirs.some((dir) => roots.some((root) => dir === root || dir.startsWith(`${root}/`)))) continue;
    const pid = Number(match[1]);
    if (pid !== process.pid) pids.push(pid);
  }
  return pids;
}

function processList(): string {
  return execFileSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** The profile as given and as resolved: on macOS `/var` is a link to `/private/var`, and Chrome reports the latter. */
function profileRoots(userDataDir: string): string[] {
  const roots = [userDataDir.replace(/\/+$/, '')];
  try {
    const real = realpathSync(userDataDir);
    if (!roots.includes(real)) roots.push(real);
  } catch {
    if (userDataDir.startsWith('/var/')) roots.push(`/private${roots[0]}`);
  }
  return roots;
}

/** Stop every process of this profile at once. Returns how many it signalled. Synchronous, so it runs on exit. */
export function reapProfile(userDataDir: string): number {
  if (process.platform === 'win32') return 0;
  let stopped = 0;
  for (const pid of profilePids(processList(), profileRoots(userDataDir)))
    try {
      process.kill(pid, 'SIGKILL');
      stopped++;
    } catch {
      /* Already exited. */
    }
  return stopped;
}

/** Stop what is still running for every profile the run's ledger lists. */
export function reapLedger(ledger: string): number {
  if (!existsSync(ledger)) return 0;
  const profiles = new Set(readFileSync(ledger, 'utf8').split('\n').filter(Boolean));
  let stopped = 0;
  for (const profile of profiles) stopped += reapProfile(profile);
  return stopped;
}

/** Record a launch. The returned function marks it closed; until then the worker stops it when it exits. */
export function trackLaunch(userDataDir: string): () => void {
  live.add(userDataDir);
  const ledger = process.env.BRIEF_E2E_LAUNCH_LEDGER;
  if (ledger) appendFileSync(ledger, `${userDataDir}\n`);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.on('exit', () => {
      for (const profile of live)
        try {
          reapProfile(profile);
        } catch {
          /* Best effort while the worker exits. */
        }
    });
  }
  return () => {
    live.delete(userDataDir);
  };
}
