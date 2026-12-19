/**
 * Launch for a spec that signs in to a browser-session fixture (add-browser-session-sources task 17). On macOS
 * `launchServices` and `launchBriefForTest` open the shared Brief-Dev.app, a packaged bundle with a production build,
 * which refuses the fixture switches. Stock unpackaged Electron honours them on macOS and Linux, as
 * `e2e/source-disconnect-retention.spec.ts` runs it. Windows keeps its native launcher.
 */
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { assertLaunchableProfile, isPersonalProfile, type LaunchProfileOptions } from './personalProfiles';

/**
 * Only a temporary test profile, or a profile below the owned personal test profile root (add-personal-test-profiles
 * D1): never the real Brief profile or the shared bundle's. A live test profile (design D12) starts only when the
 * caller names it with `liveProfile`, which only `openLiveProfile` and the sign-in step of the setup routine set.
 */
function assertTemporaryProfile(profileDir: string, options: LaunchProfileOptions = {}): void {
  const roots = [resolve(tmpdir()), realpathSync(tmpdir())];
  if (!roots.some((root) => resolve(profileDir).startsWith(root + sep)) && !isPersonalProfile(profileDir))
    throw Error('A temporary test profile is required');
  assertLaunchableProfile(profileDir, options);
}

/** What the specs use of an app from either launcher. */
export interface LaunchedBrief {
  firstWindow: () => Promise<Page>;
  close: () => Promise<void>;
  evaluate: ElectronApplication['evaluate'];
}

/**
 * Launches Brief on the temporary test profile `profileDir` with `env` (names set to `undefined` are left out). Returns
 * the Electron app on macOS and Linux, and the Windows launcher's app on Windows.
 */
export async function launchStockElectron(
  profileDir: string,
  env: Record<string, string | undefined> = {},
  options: { onOutput?: (chunk: string) => void } & LaunchProfileOptions = {},
): Promise<LaunchedBrief & { electronApp?: ElectronApplication }> {
  if (process.platform === 'win32') {
    // The Windows launcher adopts only an owned profile, and its adoption (profileOwnership.ts) refuses a live
    // profile: the live tests and the sign-in run on macOS and Linux only.
    const { launchServices } = await import('./launchServices');
    return launchServices(profileDir, env, options.onOutput ? { onOutput: options.onOutput } : {});
  }
  assertTemporaryProfile(profileDir, options);
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profileDir}`],
    timeout: 30_000,
    env: Object.fromEntries(
      Object.entries({ ...process.env, ...env }).filter((entry): entry is [string, string] => entry[1] != null),
    ),
  });
  if (options.onOutput) {
    const output = options.onOutput;
    app.process().stdout?.on('data', (b: Buffer) => output(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => output(b.toString()));
  }
  return {
    firstWindow: () => app.firstWindow(),
    close: () => app.close(),
    evaluate: app.evaluate.bind(app),
    electronApp: app,
  };
}
