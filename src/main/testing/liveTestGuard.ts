/**
 * Test helpers for the live test send guard (add-personal-test-profiles task 7.3): the send owners' tests install a
 * guard with a decisions file in the temporary folder, or the guard of an ordinary profile. Reserved example values
 * only.
 */
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AllowlistEntry } from '../../shared/node/liveTestDecisions';
import { LIVE_TEST_GUARD_ENV, installLiveTestGuard, uninstallLiveTestGuard } from '../liveTestGuard';

/** Writes a decisions file with mode 0600 that holds `allowlist`. */
function writeDecisions(file: string, allowlist: AllowlistEntry[], sendLimit = 5): void {
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      sourceProfile: '/Users/example/Library/Application Support/Brief-Dev',
      sampleFraction: 0.1,
      fixtureSourceKinds: ['gmail'],
      liveSendSourceKinds: [...new Set(allowlist.map((entry) => entry.sourceKind))],
      allowlist,
      sendLimit,
    }),
  );
  chmodSync(file, 0o600);
}

/** Installs an active guard whose allowlist is `allowlist`. The returned function removes the guard and its files. */
export function installTestLiveGuard(allowlist: AllowlistEntry[], options: { sendLimit?: number } = {}): () => void {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-live-guard-owner-')));
  const file = join(dir, 'decisions.json');
  writeDecisions(file, allowlist, options.sendLimit);
  installLiveTestGuard({
    compiled: true,
    userData: join(dir, 'profile'),
    liveRoot: join(dir, 'personal', 'live'),
    env: { [LIVE_TEST_GUARD_ENV]: file },
    log: () => undefined,
  });
  return () => {
    uninstallLiveTestGuard();
    rmSync(dir, { recursive: true, force: true });
  };
}

/**
 * Installs the guard that a live profile turns on by its path alone, with no development name: the profile directory is
 * `<owned root>/live` in the temporary folder and the decisions file is `<owned root>/decisions.json`.
 */
export function installLiveProfileGuard(
  allowlist: AllowlistEntry[],
  options: { sendLimit?: number } = {},
): { live: string; remove: () => void } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-live-guard-profile-')));
  const owned = join(dir, 'personal');
  const live = join(owned, 'live');
  mkdirSync(live, { recursive: true });
  writeDecisions(join(owned, 'decisions.json'), allowlist, options.sendLimit);
  installLiveTestGuard({ compiled: true, userData: live, liveRoot: live, env: {}, log: () => undefined });
  return {
    live,
    remove: () => {
      uninstallLiveTestGuard();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Installs the guard of an ordinary development profile: no live profile and no development name. */
export function installOrdinaryLiveGuard(): { lines: string[]; remove: () => void } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-live-guard-ordinary-')));
  const lines: string[] = [];
  installLiveTestGuard({
    compiled: true,
    userData: join(dir, 'profile'),
    liveRoot: join(dir, 'personal', 'live'),
    env: {},
    log: (line) => lines.push(line),
  });
  return {
    lines,
    remove: () => {
      uninstallLiveTestGuard();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
