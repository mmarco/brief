export { createTestProfile, assertOwnedTestProfile } from './profileOwnership';
export { planTestLaunch } from './launchPlan';
import { assertOwnedTestProfile } from './profileOwnership';
export async function launchBriefForTest({
  profileDir,
  fixtureEnv = {},
  platform = process.platform,
  signal,
}: {
  profileDir: string;
  fixtureEnv?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  signal?: AbortSignal;
}) {
  signal?.throwIfAborted();
  assertOwnedTestProfile(profileDir);
  const { launchServices } = await import('./launchServices');
  return launchServices(profileDir, fixtureEnv, { platform, ...(signal ? { signal } : {}) });
}

/**
 * Launch for a spec that signs in to the Slack fixture. On macOS `launchBriefForTest` runs the shared Brief-Dev.app, a
 * packaged bundle with a production build, and `slackDevSwitches()` refuses BRIEF_SLACK_FIXTURE there on purpose: the
 * real helper then rejects the fixture's session. Stock unpackaged Electron honours it, as `e2e/slack.spec.ts` runs it.
 * Windows already launches unpackaged Electron.
 */
export async function launchSlackFixtureForTest({
  profileDir,
  fixtureEnv = {},
}: {
  profileDir: string;
  fixtureEnv?: Record<string, string | undefined>;
}): Promise<Awaited<ReturnType<typeof launchBriefForTest>>> {
  if (process.platform === 'win32') return launchBriefForTest({ profileDir, fixtureEnv });
  assertOwnedTestProfile(profileDir);
  const { _electron } = await import('@playwright/test');
  const env = Object.fromEntries(
    Object.entries({ ...process.env, ...fixtureEnv }).filter((entry): entry is [string, string] => entry[1] != null),
  );
  return _electron.launch({ args: ['.', `--user-data-dir=${profileDir}`], env });
}
