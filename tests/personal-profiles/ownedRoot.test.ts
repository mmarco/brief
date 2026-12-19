/**
 * add-personal-test-profiles tasks 1.1 and 1.2: the owned root of the personal test profiles (design D1). Every case
 * builds its own fake home, checkout and root in the temporary folder. No case reads or creates the real
 * `~/Library/Application Support/Brief-Validation/personal/`.
 */
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PERSONAL_OWNER_MARKER,
  PERSONAL_ROOT_ENV,
  assertPersonalProfile,
  assertPersonalRoot,
  claimPersonalRoot,
  defaultPersonalRoot,
  isPersonalProfile,
  personalRootFromEnv,
  personalTestOutput,
  type PersonalRootOptions,
} from '../../e2e/helpers/personalProfiles';
import { adoptTestProfile, assertOwnedTestProfile } from '../../e2e/helpers/profileOwnership';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fake home and checkout in the temporary folder, and the root path under the fake home. */
function sandbox(): PersonalRootOptions & { base: string; root: string; home: string; checkout: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-root-')));
  made.push(base);
  const home = join(base, 'home');
  const checkout = join(base, 'checkout');
  mkdirSync(checkout, { recursive: true });
  return { base, home, checkout, root: defaultPersonalRoot(home) };
}

describe('personal profile owned root', () => {
  it('puts the default root in Brief-Validation/personal of the home folder', () => {
    expect(defaultPersonalRoot('/Users/example')).toBe(
      '/Users/example/Library/Application Support/Brief-Validation/personal',
    );
  });

  it('accepts a profile directory in Brief-Validation/personal/ that has the owner marker', () => {
    const options = sandbox();
    const root = claimPersonalRoot(options);
    expect(root).toBe(options.root);
    expect(assertPersonalRoot(options)).toBe(root);
    const live = join(root, 'live');
    mkdirSync(live);
    expect(assertPersonalProfile(live, options)).toBe(live);
    expect(isPersonalProfile(live, options)).toBe(true);
    const run = join(root, 'runs', 'run-1');
    mkdirSync(run, { recursive: true });
    expect(assertPersonalProfile(run, options)).toBe(run);
  });

  it('makes the test output folder in the root with mode 0700, and refuses a link or a root that is not ready', () => {
    const options = sandbox();
    expect(() => personalTestOutput(options)).toThrow(/test:personal:setup/);
    const root = claimPersonalRoot(options);
    const out = personalTestOutput(options);
    expect(out).toBe(join(root, 'test-output'));
    expect(lstatSync(out).mode & 0o777).toBe(0o700);
    chmodSync(out, 0o755);
    expect(personalTestOutput(options)).toBe(out);
    expect(lstatSync(out).mode & 0o777).toBe(0o700);
    rmSync(out, { recursive: true });
    const elsewhere = join(options.base, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, out);
    expect(() => personalTestOutput(options)).toThrow(/link/);
  });

  it('claims the root with mode 0700 and refuses a root with other modes', () => {
    const options = sandbox();
    const root = claimPersonalRoot(options);
    chmodSync(root, 0o755);
    expect(() => assertPersonalRoot(options)).toThrow(/0700/);
  });

  it('refuses a root without the owner marker', () => {
    const options = sandbox();
    mkdirSync(options.root, { recursive: true, mode: 0o700 });
    chmodSync(options.root, 0o700);
    mkdirSync(join(options.root, 'live'));
    expect(() => assertPersonalRoot(options)).toThrow(/owner marker/);
    expect(() => assertPersonalProfile(join(options.root, 'live'), options)).toThrow(/owner marker/);
    expect(isPersonalProfile(join(options.root, 'live'), options)).toBe(false);
  });

  it('refuses a marker that names another root', () => {
    const options = sandbox();
    const root = claimPersonalRoot(options);
    writeFileSync(
      join(root, PERSONAL_OWNER_MARKER),
      JSON.stringify({ owner: 'brief-personal-test-profiles', root: '/x' }),
    );
    expect(() => assertPersonalRoot(options)).toThrow(/owner marker/);
  });

  it('refuses a root that is a link', () => {
    const options = sandbox();
    const real = defaultPersonalRoot(join(options.base, 'other-home'));
    claimPersonalRoot({ ...options, root: real });
    mkdirSync(join(options.root, '..'), { recursive: true });
    symlinkSync(real, options.root);
    expect(() => assertPersonalRoot(options)).toThrow(/link/);
    expect(() => claimPersonalRoot(options)).toThrow(/link/);
  });

  it('refuses a profile directory that is a link', () => {
    const options = sandbox();
    const root = claimPersonalRoot(options);
    const elsewhere = join(options.base, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(root, 'live'));
    expect(() => assertPersonalProfile(join(root, 'live'), options)).toThrow(/link/);
  });

  it('refuses a root in the checkout', () => {
    const options = sandbox();
    const inCheckout = { ...options, root: join(options.checkout, 'tmp', 'Brief-Validation', 'personal') };
    expect(() => claimPersonalRoot(inCheckout)).toThrow(/checkout/);
    mkdirSync(inCheckout.root, { recursive: true, mode: 0o700 });
    expect(() => assertPersonalRoot(inCheckout)).toThrow(/checkout/);
  });

  it('refuses a root in ~/Library/CloudStorage and the other synced folders', () => {
    const options = sandbox();
    for (const synced of [
      join(options.home, 'Library', 'CloudStorage', 'Dropbox'),
      join(options.home, 'Dropbox'),
      join(options.home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs'),
    ]) {
      const inSynced = { ...options, root: join(synced, 'Brief-Validation', 'personal') };
      expect(() => claimPersonalRoot(inSynced), synced).toThrow(/synced/);
      mkdirSync(inSynced.root, { recursive: true, mode: 0o700 });
      expect(() => assertPersonalRoot(inSynced), synced).toThrow(/synced/);
    }
  });

  it('refuses a root that is not Brief-Validation/personal', () => {
    const options = sandbox();
    expect(() => claimPersonalRoot({ ...options, root: join(options.base, 'somewhere') })).toThrow(
      /Brief-Validation\/personal/,
    );
  });

  it('refuses the profile directory names brief, Brief and Brief-Dev', () => {
    const options = sandbox();
    const root = claimPersonalRoot(options);
    for (const name of ['brief', 'Brief', 'Brief-Dev']) {
      const dir = join(root, 'runs', name);
      mkdirSync(dir, { recursive: true });
      expect(() => assertPersonalProfile(dir, options), name).toThrow(/normal Brief profile/);
      rmSync(dir, { recursive: true });
    }
  });

  it('refuses the root itself and a directory outside it', () => {
    const options = sandbox();
    const root = claimPersonalRoot(options);
    expect(() => assertPersonalProfile(root, options)).toThrow(/inside/);
    expect(isPersonalProfile(options.base, options)).toBe(false);
  });

  it('answers false for a path outside the default root without reading the default root', () => {
    // A path outside the default root is refused by its name alone: no file system access to the real home.
    expect(isPersonalProfile(join(realpathSync(tmpdir()), 'brief-not-personal'))).toBe(false);
    expect(isPersonalProfile(join(homedir(), 'Library', 'Application Support', 'Brief-Validation', 'other'))).toBe(
      false,
    );
  });
});

describe('profile ownership of a personal profile', () => {
  it('adopts a personal profile directory that holds data, and refuses it after its root loses the marker', () => {
    const options = sandbox();
    const root = claimPersonalRoot(options);
    const run = join(root, 'runs', 'run-2');
    mkdirSync(run, { recursive: true });
    writeFileSync(join(run, 'brief.db'), '');
    adoptTestProfile(run, options);
    expect(assertOwnedTestProfile(run)).toBe(run);
    rmSync(join(root, PERSONAL_OWNER_MARKER));
    expect(() => assertOwnedTestProfile(run)).toThrow(/owner marker/);
  });

  it('still refuses a directory that is neither temporary nor personal', () => {
    // A path that does not exist: the case touches no real profile.
    expect(() => adoptTestProfile('/nonexistent-brief-home/Library/Application Support/Brief-Dev')).toThrow(
      /temporary test profile/,
    );
  });
});

describe('the owned root from the environment (BRIEF_PERSONAL_ROOT)', () => {
  it('uses the default root without the name', () => {
    expect(personalRootFromEnv({})).toEqual({});
    expect(personalRootFromEnv({ [PERSONAL_ROOT_ENV]: ' ' })).toEqual({});
  });

  it('accepts a Brief-Validation/personal directory in the temporary folder', () => {
    const { root } = sandbox();
    expect(personalRootFromEnv({ [PERSONAL_ROOT_ENV]: root })).toEqual({ root });
  });

  it('refuses a root outside the temporary folder, the temporary folder itself and another name', () => {
    const { base, root } = sandbox();
    for (const value of [
      defaultPersonalRoot(homedir()),
      '/nonexistent-brief-home/Library/Application Support/Brief-Validation/personal',
      tmpdir(),
      join(base, 'personal'),
    ])
      expect(() => personalRootFromEnv({ [PERSONAL_ROOT_ENV]: value }), value).toThrow(/temporary folder/);
    // A root in the temporary folder of the call only: another temporary folder refuses it.
    expect(() => personalRootFromEnv({ [PERSONAL_ROOT_ENV]: root }, join(base, 'other-temp'))).toThrow(
      /temporary folder/,
    );
  });
});
