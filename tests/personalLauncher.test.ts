/**
 * add-personal-test-profiles design D12: the launchers of the e2e helpers start a live profile only when the caller
 * names it, and the launch checks and the app's live test send guard use one path rule. Every case builds its own fake
 * home, checkout and owned root in the temporary folder; no case starts an app.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// No case may start an app: a launch that passes the checks reaches this stub and fails.
const launch = vi.hoisted(() => vi.fn(async () => Promise.reject(Error('no app starts in this test'))));
vi.mock('@playwright/test', () => ({ _electron: { launch }, chromium: {} }));
const spawn = vi.hoisted(() =>
  vi.fn(() => {
    throw Error('no app starts in this test');
  }),
);
vi.mock('node:child_process', async (original) => ({ ...(await original<object>()), spawn }));
import {
  PERSONAL_PROFILE_MARKER,
  assertLaunchableProfile,
  assertPersonalProfile,
  claimPersonalRoot,
  defaultPersonalRoot,
  writePersonalProfileMarker,
  type PersonalRootOptions,
} from '../e2e/helpers/personalProfiles';
import { adoptTestProfile } from '../e2e/helpers/profileOwnership';
import { launchStockElectron } from '../e2e/helpers/stockElectronLaunch';
import { launchServices } from '../e2e/helpers/launchServices';
import { createLiveTestGuard } from '../src/main/liveTestGuard';
import { ignoresCase } from '../src/shared/node/pathContainment';

const LIVE_REFUSAL = /live test profile/;
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A claimed owned root under a fake home, with a `live` directory that carries the live marker. */
function liveBox(): PersonalRootOptions & { root: string; live: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-launcher-')));
  made.push(base);
  const home = join(base, 'home');
  const checkout = join(base, 'checkout');
  mkdirSync(checkout, { recursive: true });
  const options = { home, checkout, root: defaultPersonalRoot(home) };
  const root = claimPersonalRoot(options);
  const live = join(root, 'live');
  mkdirSync(live);
  writePersonalProfileMarker(live, 'live', options);
  return { ...options, root, live };
}

/** A temporary directory with the marker text `marker` (none when undefined). */
function tempProfile(marker?: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-launch-profile-')));
  made.push(dir);
  if (marker !== undefined) writeFileSync(join(dir, PERSONAL_PROFILE_MARKER), marker);
  return dir;
}

describe('assertLaunchableProfile', () => {
  it('refuses a live profile unless the caller names it', () => {
    const { live } = liveBox();
    expect(() => assertLaunchableProfile(live)).toThrow(LIVE_REFUSAL);
    expect(() => assertLaunchableProfile(live, { liveProfile: true })).not.toThrow();
  });

  it('refuses a marker file that is not valid, and passes a run clone and a directory without a marker', () => {
    expect(() => assertLaunchableProfile(tempProfile('{ not json'))).toThrow(LIVE_REFUSAL);
    expect(() =>
      assertLaunchableProfile(tempProfile(JSON.stringify({ owner: 'brief-personal-test-profiles', kind: 'run' }))),
    ).not.toThrow();
    expect(() => assertLaunchableProfile(tempProfile())).not.toThrow();
  });
});

describe('the launchers of the e2e helpers', () => {
  it('launchStockElectron refuses a live profile without the option, before any app starts', async () => {
    const live = tempProfile(JSON.stringify({ owner: 'brief-personal-test-profiles', kind: 'live' }));
    await expect(launchStockElectron(live)).rejects.toThrow(LIVE_REFUSAL);
    await expect(launchStockElectron(live, {}, {})).rejects.toThrow(LIVE_REFUSAL);
    expect(launch).not.toHaveBeenCalled();
    // With the option the checks pass, and the launch reaches the stub.
    await expect(launchStockElectron(live, {}, { liveProfile: true })).rejects.toThrow('no app starts in this test');
    expect(launch).toHaveBeenCalledOnce();
  });

  it('launchServices refuses a live profile before the app process starts', async () => {
    const live = tempProfile(JSON.stringify({ owner: 'brief-personal-test-profiles', kind: 'live' }));
    await expect(launchServices(live, {}, { platform: 'darwin' })).rejects.toThrow(LIVE_REFUSAL);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('adoptTestProfile refuses a live profile below the owned root and a live copy in the temporary folder', () => {
    const box = liveBox();
    expect(() => adoptTestProfile(box.live, box)).toThrow(LIVE_REFUSAL);
    const copy = tempProfile(JSON.stringify({ owner: 'brief-personal-test-profiles', kind: 'live' }));
    expect(() => adoptTestProfile(copy)).toThrow(LIVE_REFUSAL);
  });
});

describe('one path rule for the launch checks and the guard', () => {
  it('a case variant of the live directory is a personal profile for the launcher and a live profile for the guard', () => {
    const box = liveBox();
    const variant = join(box.root, 'LIVE');
    const launcherAccepts = (() => {
      try {
        assertPersonalProfile(variant, box);
        return true;
      } catch {
        return false;
      }
    })();
    const guard = createLiveTestGuard({
      compiled: true,
      userData: variant,
      env: {},
      liveRoot: box.live,
      log: () => {},
    });
    expect(launcherAccepts).toBe(ignoresCase());
    // Wherever the launcher accepts the variant, the guard is active on it.
    expect(guard.state().active).toBe(launcherAccepts);
  });
});
