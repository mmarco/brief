/**
 * The launches of the opt-in `personal` and `live` projects (add-personal-test-profiles design D10 to D12). Both start
 * stock Electron through `launchStockElectron` on a profile below the owned root, which is the real default root or a
 * generated root in the temporary folder that `BRIEF_PERSONAL_ROOT` names (`personalRootFromEnv`).
 *
 * - `openPersonalClone` makes the run clone of the frozen fixture and starts the app on it. Without a fixture it stops
 *   before an app starts, and the message names the setup routine.
 * - `openLiveProfile` starts the app on the live profile and confirms the live test send guard through
 *   `electronApp.evaluate` before it returns: the guard must be active with a valid allowlist, else the app closes and
 *   the run stops.
 *
 * No function returns or prints an allowlist value. `liveRecipient` gives a spec the value of a role for the composer
 * only, so a spec names its recipients by role.
 */
import { expect, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NO_CLOUD_ASK_KEYS, turnFileIndexOff } from '../../scripts/personal-profiles/fileIndexOff';
import type { FixtureManifest } from '../../scripts/personal-profiles/freeze';
import { normalizeAddress, normalizePhone, type LiveTestGuardState } from '../../src/main/liveTestGuard';
import type { AllowlistEntry, PersonalDecisions } from '../../src/shared/node/liveTestDecisions';
import {
  assertPersonalProfile,
  assertPersonalRoot,
  cloneFrozenFixture,
  hasFrozenFixture,
  personalProfileKind,
  personalRootFromEnv,
  type LaunchProfileOptions,
  type RunClone,
} from './personalProfiles';
import { launchStockElectron, type LaunchedBrief } from './stockElectronLaunch';

/** The message of a run without a frozen fixture: it names the setup routine. */
export const NO_FIXTURE_MESSAGE =
  'No frozen personal fixture exists. Run npm run test:personal:setup to build it, then run the personal tests again.';
/** The message of a run without a live profile. */
export const NO_LIVE_PROFILE_MESSAGE =
  'No live profile exists. Run npm run test:personal:setup to make it and to sign in, then run the live tests again.';

export interface OpenedApp {
  app: LaunchedBrief;
  page: Page;
}

/**
 * Starts the app on `profileDir` and waits for the first window with the preload facade. `launch.liveProfile` lets the
 * launcher start the live profile: only `openLiveProfile` sets it, and it confirms the guard before it returns.
 */
async function openApp(
  profileDir: string,
  env: Record<string, string | undefined>,
  launch: LaunchProfileOptions = {},
): Promise<OpenedApp> {
  const app = await launchStockElectron(profileDir, env, launch);
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!(window as unknown as { brief?: unknown }).brief, undefined, {
      timeout: 60_000,
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    return { app, page };
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
}

/**
 * The launch environment of a personal or live run: the shell's environment without the fixture switches of other
 * specs, so the app uses the profile's own sources. `BRIEF_PERSONAL_ROOT` stays: the guard of a generated live profile
 * reads it. Each cloud Ask key gets an empty value (`NO_CLOUD_ASK_KEYS`), so the app has no cloud key from the shell or
 * from the checkout's `.env` file. A spec that needs a key gives it in `env`, which comes last.
 */
function runEnv(env: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    ...Object.fromEntries(
      Object.keys(process.env)
        .filter((name) => /^BRIEF_[A-Z_]*FIXTURE/.test(name) && name !== 'BRIEF_SETUP_FIXTURE')
        .map((name) => [name, undefined]),
    ),
    ...NO_CLOUD_ASK_KEYS,
    ...env,
  };
}

export interface PersonalRun extends OpenedApp {
  clone: RunClone;
  manifest: FixtureManifest;
  /** Closes the app, then removes the run clone. */
  close(): Promise<void>;
}

/**
 * Clones the frozen fixture for this run and starts the app on the clone (design D10). The clone stores the file index
 * policy "off" (`cloneFrozenFixture`).
 */
export async function openPersonalClone(env: Record<string, string | undefined> = {}): Promise<PersonalRun> {
  const options = personalRootFromEnv();
  if (!hasFrozenFixture(options)) throw Error(NO_FIXTURE_MESSAGE);
  // A damaged fixture stops here (verifyFixture): the message names the setup routine.
  const clone = await cloneFrozenFixture(options);
  try {
    const manifest = JSON.parse(readFileSync(join(clone.dir, 'manifest.json'), 'utf8')) as FixtureManifest;
    const opened = await openApp(clone.dir, runEnv(env));
    return {
      ...opened,
      clone,
      manifest,
      close: async () => {
        try {
          await opened.app.close();
        } finally {
          clone.remove();
        }
      },
    };
  } catch (error) {
    clone.remove();
    throw error;
  }
}

/** The live profile directory below the owned root; stops when the root or the live profile is missing. */
export function liveProfileDir(): string {
  const options = personalRootFromEnv();
  const root = assertPersonalRoot(options);
  const live = join(root, 'live');
  if (!existsSync(join(live, 'brief.db'))) throw Error(NO_LIVE_PROFILE_MESSAGE);
  assertPersonalProfile(live, options);
  if (personalProfileKind(live) !== 'live') throw Error(NO_LIVE_PROFILE_MESSAGE);
  return live;
}

/** The decisions file of the owned root: the allowlist that `BRIEF_LIVE_TEST_GUARD` can name. */
export function liveDecisionsFile(): string {
  return join(assertPersonalRoot(personalRootFromEnv()), 'decisions.json');
}

/** The contributor's decisions of the owned root. Values stay in the process; never print them. */
export function liveDecisions(): PersonalDecisions {
  return JSON.parse(readFileSync(liveDecisionsFile(), 'utf8')) as PersonalDecisions;
}

/** The allowlist entry of `role`, for the composer of a live spec only. A spec names the role, never the value. */
export function liveRecipient(role: string): AllowlistEntry {
  const entry = liveDecisions().allowlist.find((candidate) => candidate.role === role);
  if (!entry) throw Error(`The allowlist has no role ${role}`);
  return entry;
}

/**
 * Whether `identity` (an address or a phone number) is certainly outside the allowlist of `sourceKind`: it has a form,
 * and no entry of that kind has the same form. The comparison uses the guard's own normal forms.
 */
export function outsideAllowlist(sourceKind: string, identity: string | null | undefined): boolean {
  const form = (value: string): string | null =>
    value.includes('@') && !/@(?:s\.whatsapp\.net|c\.us)$/i.test(value)
      ? normalizeAddress(value)
      : normalizePhone(value.replace(/@.*$/, ''));
  const own = identity ? form(identity) : null;
  if (!own) return false;
  return !liveDecisions().allowlist.some(
    (entry) =>
      entry.sourceKind === sourceKind &&
      [entry.value, entry.providerId].some((value) => !!value && form(value) === own),
  );
}

/**
 * Whether `identity` (an address, a phone number or a member id, as an Inbox row names the other member) is the
 * recipient of `entry`. A `self` entry matches only its stored provider id.
 */
export function matchesRole(entry: AllowlistEntry, identity: string | null | undefined): boolean {
  if (!identity) return false;
  const forms = (value: string): string[] =>
    [normalizeAddress(value), normalizePhone(value.replace(/@.*$/, '')), value.trim().toLowerCase()].filter(
      (form): form is string => !!form,
    );
  const own = new Set(forms(identity));
  const values = entry.value === 'self' ? [entry.providerId] : [entry.value, entry.providerId];
  return values.some((value) => !!value && forms(value).some((form) => own.has(form)));
}

/** The guard state that main exposes in a build with development switches, or null without it. */
export async function liveGuardState(app: Pick<LaunchedBrief, 'evaluate'>): Promise<LiveTestGuardState | null> {
  return app.evaluate(() => {
    const read = (globalThis as { __briefLiveTestGuard?: () => LiveTestGuardState }).__briefLiveTestGuard;
    return read ? read() : null;
  });
}

/**
 * Stops unless the guard is active with a valid allowlist (design D12). The message names the counts only. A build
 * without development switches exposes no guard, so the run stops there too.
 */
export function assertGuardConfirmed(state: LiveTestGuardState | null): asserts state is LiveTestGuardState {
  if (!state)
    throw Error('The live test guard is not confirmed: the build has no development switches (npm run build:test).');
  if (!state.active) throw Error('The live test guard is not confirmed: the guard is not active on this profile.');
  if (!state.allowlistValid || Object.keys(state.entries).length === 0)
    throw Error('The live test guard is not confirmed: the allowlist is missing, invalid or empty.');
}

/**
 * Starts the app on the live profile and confirms the guard before the first test; else closes it and stops. Before
 * the start it stores the file index policy "off" again, so a choice that the contributor made in the app on the live
 * profile cannot send the contributor's files to a cloud vendor during a run.
 */
export async function openLiveProfile(env: Record<string, string | undefined> = {}): Promise<OpenedApp> {
  const live = liveProfileDir();
  turnFileIndexOff(live);
  const opened = await openApp(live, runEnv(env), { liveProfile: true });
  try {
    assertGuardConfirmed(await liveGuardState(opened.app));
  } catch (error) {
    await opened.app.close().catch(() => {});
    throw error;
  }
  await expect(opened.page.locator('body')).toBeVisible();
  return opened;
}
