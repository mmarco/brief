/**
 * `--brief-smoke`: prove a packaged build's native bindings load
 * (self-contained-mac-install D8). scripts/mac/package.cjs runs
 * `Contents/MacOS/Brief --brief-smoke` on the signed app and fails the package
 * unless it exits 0. The run also reports whether development switches are on
 * (gate-dev-switches-at-build-time decision 7); the package script fails
 * unless that line says off.
 *
 * A side-effect module that index.ts imports right after devBoot, so it runs
 * before the single-instance lock, any window, the profile or the network.
 * better-sqlite3 opens an in-memory database only. Keep its imports to the
 * bindings it checks, the import-free ./devSwitches.js and ./liveTestGuard.js,
 * whose state line reads the profile's decisions file and nothing else.
 */
import { app } from 'electron';
import { probeSqlite, probeSqliteVec } from '../db/bindingSmoke.js';
import { loadSqliteVec } from './sqliteVecExtension.js';
import { devSwitchesCompiled, hasDevelopmentName } from './devSwitches.js';
import { createLiveTestGuard, type LiveTestGuardState } from './liveTestGuard.js';

export const BRIEF_SMOKE_FLAG = '--brief-smoke';

export interface SmokeCheck {
  name: string;
  /** Throws when the binding does not load. */
  run: () => void;
}

export function briefSmokeRequested(argv: readonly string[]): boolean {
  return argv.includes(BRIEF_SMOKE_FLAG);
}

export interface DevSwitchFacts {
  /** Whether the bundle was built with development switches (devSwitchesCompiled). */
  compiled: boolean;
  env: NodeJS.ProcessEnv;
}

/**
 * The state the package script asserts: off only when the bundle was built without development switches and no
 * development name survived the start (src/main/devBoot.ts). A report, never a failure: the Windows smoke runs this too.
 */
export function devSwitchesLine(facts: DevSwitchFacts): string {
  const on = facts.compiled || hasDevelopmentName(facts.env);
  return `[smoke] development-switches ${on ? 'on' : 'off'}`;
}

/**
 * The live test send guard's state (add-personal-test-profiles D12): whether it is active, whether its allowlist is
 * valid, the entry count by source kind and the limit. Counts only, never an allowlist value. A report, never a failure.
 */
export function liveTestGuardLine(state: LiveTestGuardState): string {
  if (!state.active) return '[smoke] live-test-guard inactive';
  const entries = Object.entries(state.entries)
    .map(([kind, count]) => `${kind}:${count}`)
    .join(',');
  return `[smoke] live-test-guard active allowlist=${state.allowlistValid ? 'valid' : 'invalid'} entries=${
    entries || 'none'
  } limit=${state.limit ?? 'none'}`;
}

/** Runs every check, one line each, and returns the exit code: 0 only when all pass. */
export function runBriefSmoke(
  checks: readonly SmokeCheck[],
  log: (line: string) => void,
  devSwitches: DevSwitchFacts = { compiled: devSwitchesCompiled(), env: process.env },
  liveTestGuard?: LiveTestGuardState,
): 0 | 1 {
  let failed = false;
  for (const check of checks) {
    try {
      check.run();
      log(`[smoke] ${check.name} ok`);
    } catch (err) {
      failed = true;
      log(`[smoke] ${check.name} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  log(devSwitchesLine(devSwitches));
  if (liveTestGuard) log(liveTestGuardLine(liveTestGuard));
  log(failed ? '[smoke] failed' : '[smoke] passed');
  return failed ? 1 : 0;
}

/** The bindings a packaged build must load, on every platform. */
export function packagedChecks(): SmokeCheck[] {
  return [
    { name: 'better-sqlite3', run: probeSqlite },
    { name: 'sqlite-vec', run: () => probeSqliteVec(loadSqliteVec) },
  ];
}

if (briefSmokeRequested(process.argv)) {
  const compiled = devSwitchesCompiled();
  // The guard of this profile, read the same way as at start; a build without development switches reads nothing.
  const guard = createLiveTestGuard({ compiled, userData: app.getPath('userData'), env: process.env }).state();
  const code = runBriefSmoke(packagedChecks(), (line) => console.log(line), { compiled, env: process.env }, guard);
  // Before the message loop runs, app.exit exits directly; process.exit
  // guarantees no later module of the main bundle evaluates if it defers.
  app.exit(code);
  process.exit(code);
}
