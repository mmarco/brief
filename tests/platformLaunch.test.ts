import { adoptTestProfile } from '../e2e/helpers/profileOwnership';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createTestProfile,
  assertOwnedTestProfile,
  planTestLaunch,
  launchBriefForTest,
} from '../e2e/helpers/platformLaunch';
import { e2eProject } from '../e2e/helpers/projects';
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
describe('owned platform E2E launch', () => {
  it('creates distinct owned profiles and refuses cleanup after ownership changes', () => {
    const first = createTestProfile(),
      second = createTestProfile();
    made.push(first.root, second.root);
    expect(first.profileDir).not.toBe(second.profileDir);
    expect(assertOwnedTestProfile(first.profileDir)).toBe(first.profileDir);
    const foreign = mkdtempSync(join(tmpdir(), 'brief-unowned-'));
    made.push(foreign);
    expect(() => assertOwnedTestProfile(foreign)).toThrow(/owned/);
    const marker = join(first.root, '.brief-test-owner.json');
    const before = readFileSync(marker, 'utf8');
    writeFileSync(marker, '{}');
    expect(() => first.cleanup()).toThrow(/ownership/);
    expect(existsSync(first.profileDir)).toBe(true);
    writeFileSync(marker, before);
    first.cleanup();
    second.cleanup();
    expect(existsSync(first.root)).toBe(false);
  });
  it('fails visibly when platform preparation is missing and passes literal profile arguments', () => {
    const profile = createTestProfile();
    made.push(profile.root);
    const root = mkdtempSync(join(tmpdir(), 'brief-prepare-'));
    made.push(root);
    expect(() => planTestLaunch({ profileDir: profile.profileDir, root, platform: 'win32', fixtureEnv: {} })).toThrow(
      /prepar/i,
    );
    for (const file of [
      'out/main/index.js',
      'out/preload/index.mjs',
      'out/renderer/index.html',
      'node_modules/electron/dist/electron.exe',
    ]) {
      const output = join(root, file);
      mkdirSync(join(output, '..'), { recursive: true });
      writeFileSync(output, '');
    }
    const win = planTestLaunch({
      profileDir: profile.profileDir,
      root,
      platform: 'win32',
      fixtureEnv: { BRIEF_SLACK_FIXTURE: '1', PLAYWRIGHT_BROWSERS_PATH: undefined },
    });
    expect(win.file).toBe(join(root, 'node_modules/electron/dist/electron.exe'));
    expect(win.args).toContain('--user-data-dir=' + profile.profileDir);
    expect(win.cwd).toBe(root);
    expect(win.shell).toBe(false);
    expect(win.env.BRIEF_DEV_PROJECT_DIR).toBe(root);
    expect(win.env.BRIEF_SLACK_FIXTURE).toBe('1');
    expect(win.env.PLAYWRIGHT_BROWSERS_PATH).toBe(
      join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ms-playwright'),
    );
    const mac = planTestLaunch({ profileDir: profile.profileDir, root, platform: 'darwin', fixtureEnv: {} });
    expect(mac.file).toBe(process.execPath);
    expect(mac.args[0]).toBe(join(root, 'scripts/dev-launch.cjs'));
  });
  it('refuses an already-cancelled launch without opening a profile', async () => {
    const owned = createTestProfile();
    made.push(owned.root);
    const abort = new AbortController();
    abort.abort();
    await expect(
      launchBriefForTest({ profileDir: owned.profileDir, fixtureEnv: {}, signal: abort.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    owned.cleanup();
  });
  it('keeps real-account specs serially classified without moving portable fixtures out of the gate', () => {
    expect(e2eProject('qa-real-outlook-mail.spec.ts')).toBe('real');
    expect(e2eProject('windows-profile-isolation.spec.ts')).toBe('gate');
    expect(e2eProject('gmail.spec.ts')).toBe('gate');
  });
});

it('adopts an existing owned temporary profile even when Windows exposes a short temp alias', () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-existing-test-'));
  made.push(profile);
  adoptTestProfile(profile);
  expect(assertOwnedTestProfile(profile)).toBe(profile);
});
it('prepares native build inputs and retains the Mac bundle step after build', () => {
  const { planE2ePreparation } = createRequire(import.meta.url)('../scripts/e2e-prepare.cjs');
  const win = planE2ePreparation({ platform: 'win32', root: process.cwd() });
  expect(
    win.every((plan: { file: string; shell: boolean }) => plan.file === process.execPath && plan.shell === false),
  ).toBe(true);
  expect(win.map((plan: { args: string[] }) => plan.args[0])).toContain(
    join(process.cwd(), 'scripts/check-install.cjs'),
  );
  const mac = planE2ePreparation({ platform: 'darwin', root: process.cwd() });
  expect(mac.at(-3).args.at(-1)).toBe('build');
  expect(mac.at(-1).args[0]).toBe(join(process.cwd(), 'scripts/build-dev-app.sh'));
});

// The gate runs e2e/component-gallery.spec.ts against out/component-gallery, so preparation builds it after the app;
// a package preparation does not.
it('builds the component gallery after the app build, and not for a package', () => {
  const { planE2ePreparation } = createRequire(import.meta.url)('../scripts/e2e-prepare.cjs');
  const gallery = join(process.cwd(), 'scripts/build-component-gallery.mjs');
  for (const platform of ['darwin', 'win32'] as const) {
    const args = planE2ePreparation({ platform, root: process.cwd() }).map((plan: { args: string[] }) => plan.args);
    const build = args.findIndex((plan: string[]) => plan.at(-1) === 'build');
    expect(args[build + 1]).toEqual([gallery]);
    const packaged = planE2ePreparation({ platform, root: process.cwd(), devSwitches: false });
    expect(packaged.map((plan: { args: string[] }) => plan.args[0])).not.toContain(gallery);
  }
});

it("builds the Electron specs' bundle with development switches, and only that step asks for them", () => {
  const { planE2ePreparation } = createRequire(import.meta.url)('../scripts/e2e-prepare.cjs');
  const env = { PATH: '/bin' };
  for (const platform of ['darwin', 'win32'] as const) {
    const plans: { args: string[]; env: NodeJS.ProcessEnv }[] = planE2ePreparation({
      platform,
      root: process.cwd(),
      env,
    });
    const build = plans.filter((plan) => plan.args.at(-1) === 'build');
    expect(build).toHaveLength(1);
    expect(build[0]!.env).toEqual({ PATH: '/bin', BRIEF_BUILD_DEV_SWITCHES: '1' });
    for (const plan of plans.filter((other) => other !== build[0]))
      expect(plan.env.BRIEF_BUILD_DEV_SWITCHES).toBeUndefined();
  }
  expect(env).toEqual({ PATH: '/bin' });
});

it('builds for a hand-run spec with development switches and passes extra arguments on', () => {
  const { buildTestPlan } = createRequire(import.meta.url)('../scripts/build-test.cjs');
  const plan = buildTestPlan({ root: '/repo', env: { PATH: '/bin' }, args: ['--mode', 'development'] });
  expect(plan.args).toEqual([
    join('/repo', 'node_modules/electron-vite/bin/electron-vite.js'),
    'build',
    '--mode',
    'development',
  ]);
  expect(plan.env).toEqual({ PATH: '/bin', BRIEF_BUILD_DEV_SWITCHES: '1' });
  expect(JSON.parse(readFileSync('package.json', 'utf8')).scripts['build:test']).toBe('node scripts/build-test.cjs');
});

// Value: protects=gate-dev-switches-at-build-time (a package must never carry development switches; the Windows
// package script builds through this preparation); fails_when=a package preparation asks for the switches, or
// keeps a request for them that its caller's environment made.
it('prepares a package build without development switches, whatever the caller asked for', () => {
  const { planE2ePreparation, preparationOptions } = createRequire(import.meta.url)('../scripts/e2e-prepare.cjs');
  expect(preparationOptions([])).toEqual({ devSwitches: true });
  expect(preparationOptions(['--package'])).toEqual({ devSwitches: false });
  expect(() => preparationOptions(['--pakage'])).toThrow(/unknown argument/);
  const plans: { args: string[]; env: NodeJS.ProcessEnv }[] = planE2ePreparation({
    platform: 'win32',
    root: process.cwd(),
    env: { PATH: '/bin', BRIEF_BUILD_DEV_SWITCHES: '1' },
    devSwitches: false,
  });
  const build = plans.filter((plan) => plan.args.at(-1) === 'build');
  expect(build).toHaveLength(1);
  expect(build[0]!.env).toEqual({ PATH: '/bin' });
});

it('refuses an unowned pre-existing database even inside the temporary directory', () => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-unowned-db-'));
  made.push(profile);
  writeFileSync(join(profile, 'brief.db'), 'foreign bytes');
  expect(() => adoptTestProfile(profile)).toThrow(/ownership/);
  expect(readFileSync(join(profile, 'brief.db'), 'utf8')).toBe('foreign bytes');
});
