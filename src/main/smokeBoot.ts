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
 * better-sqlite3 opens an in-memory database only; Apple Contacts and
 * Calendar are loaded, never asked for access. Keep its imports to the bindings it checks
 * and the import-free ./devSwitches.js.
 */
import { app } from 'electron';
import { loadNative as loadCalendarNative } from '../connectors/apple-calendar/native/index.js';
import { loadNative as loadContactsNative } from '../connectors/apple-contacts/native/index.js';
import { loadWebAuthNative } from './sources/slack/webAuth.js';
import { probeSqlite, probeSqliteVec } from '../db/bindingSmoke.js';
import { loadSqliteVec } from './sqliteVecExtension.js';
import { devSwitchesCompiled, hasDevelopmentName } from './devSwitches.js';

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

/** Runs every check, one line each, and returns the exit code: 0 only when all pass. */
export function runBriefSmoke(
  checks: readonly SmokeCheck[],
  log: (line: string) => void,
  devSwitches: DevSwitchFacts = { compiled: devSwitchesCompiled(), env: process.env },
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
  log(failed ? '[smoke] failed' : '[smoke] passed');
  return failed ? 1 : 0;
}

/** The bindings a packaged build must load; on macOS, every Apple native binding (APPLE_NATIVE_BINDINGS). */
export function packagedChecks(platform: NodeJS.Platform = process.platform): SmokeCheck[] {
  const checks: SmokeCheck[] = [
    { name: 'better-sqlite3', run: probeSqlite },
    { name: 'sqlite-vec', run: () => probeSqliteVec(loadSqliteVec) },
  ];
  if (platform === 'darwin')
    checks.push(
      { name: 'apple-contacts', run: () => void loadContactsNative() },
      { name: 'apple-calendar', run: () => void loadCalendarNative() },
      // The Slack sign-in sheet's binding: loaded, never started.
      { name: 'mac-web-auth', run: () => void loadWebAuthNative() },
    );
  return checks;
}

if (briefSmokeRequested(process.argv)) {
  const code = runBriefSmoke(packagedChecks(), (line) => console.log(line));
  // Before the message loop runs, app.exit exits directly; process.exit
  // guarantees no later module of the main bundle evaluates if it defers.
  app.exit(code);
  process.exit(code);
}
