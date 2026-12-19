import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import {
  assertLaunchableProfile,
  assertPersonalProfile,
  isPersonalProfile,
  type PersonalRootOptions,
} from './personalProfiles';
/**
 * A temporary profile carries its own marker file. A personal profile (add-personal-test-profiles D1) has no marker of
 * its own: the owner marker of the personal root shows the ownership, and `personal` holds the root options.
 */
type Ownership = {
  root: string;
  profileDir: string;
  nonce: string;
  active: number;
  cleaned: boolean;
  personal?: PersonalRootOptions;
};
const owned = new Map<string, Ownership>();
const marker = (owner: Ownership): string => join(owner.root, '.brief-test-owner.json');
function within(root: string, candidate: string): boolean {
  const r = relative(root, candidate);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
}
function validate(owner: Ownership): void {
  if (owner.personal) {
    if (owner.cleaned || assertPersonalProfile(owner.profileDir, owner.personal) !== owner.profileDir)
      throw Error('Test profile ownership changed');
    return;
  }
  const temp = realpathSync(tmpdir());
  if (
    owner.cleaned ||
    !within(temp, owner.root) ||
    owner.root === temp ||
    lstatSync(owner.root).isSymbolicLink() ||
    lstatSync(owner.profileDir).isSymbolicLink() ||
    realpathSync(owner.root) !== owner.root ||
    realpathSync(owner.profileDir) !== owner.profileDir
  )
    throw Error('Test profile ownership changed');
  const saved = JSON.parse(readFileSync(marker(owner), 'utf8')) as Partial<Ownership>;
  if (saved.nonce !== owner.nonce || saved.profileDir !== owner.profileDir || saved.root !== owner.root)
    throw Error('Test profile ownership changed');
}
function record(root: string, profileDir: string): Ownership {
  const owner = { root, profileDir, nonce: randomUUID(), active: 0, cleaned: false };
  writeFileSync(marker(owner), JSON.stringify({ root, profileDir, nonce: owner.nonce }), { flag: 'wx', mode: 0o600 });
  owned.set(profileDir, owner);
  return owner;
}
export function createTestProfile(): { root: string; profileDir: string; cleanup(): void } {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), 'brief-e2e-owned-')));
  const profileDir = join(root, 'profile');
  mkdirSync(profileDir);
  const owner = record(root, profileDir);
  return {
    root,
    profileDir,
    cleanup: () => {
      if (owner.cleaned) return;
      validate(owner);
      if (owner.active) throw Error('Test profile still has an active app; preserving it');
      const target = resolve(owner.root);
      if (!within(realpathSync(tmpdir()), target) || target === realpathSync(tmpdir()))
        throw Error('Unsafe test cleanup target');
      rmSync(target, { recursive: true, maxRetries: 10, retryDelay: 50 });
      owner.cleaned = true;
      owned.delete(profileDir);
    },
  };
}
export function assertOwnedTestProfile(profileDir: string): string {
  const owner = owned.get(profileDir);
  if (!owner) throw Error('An owned test profile is required');
  validate(owner);
  return owner.profileDir;
}
/** Offline fixture edits are permitted only after the owned launch has settled. */
export function assertStoppedTestProfile(profileDir: string): string {
  const profile = assertOwnedTestProfile(profileDir);
  if (owned.get(profile)!.active) throw Error('Test profile still has an active app; preserving it');
  return profile;
}
/**
 * Existing fixture callers already allocate their own temp directory. Adopt only that physical temp directory, or a
 * directory below the owned personal test profile root (`personal` gives its options; tests pass a temporary root),
 * never a normal profile.
 */
export function adoptTestProfile(profileDir: string, personal: PersonalRootOptions = {}): void {
  if (owned.has(profileDir)) {
    assertOwnedTestProfile(profileDir);
    return;
  }
  if (!isAbsolute(profileDir) || !existsSync(profileDir) || lstatSync(profileDir).isSymbolicLink())
    throw Error('An owned temporary test profile is required');
  const physical = realpathSync(profileDir),
    temp = realpathSync(tmpdir());
  if (physical === profileDir && isPersonalProfile(physical, personal)) {
    // A live test profile starts only through openLiveProfile (add-personal-test-profiles D12), never by adoption.
    assertLaunchableProfile(physical);
    owned.set(physical, {
      root: physical,
      profileDir: physical,
      nonce: randomUUID(),
      active: 0,
      cleaned: false,
      personal,
    });
    return;
  }
  if (physical !== profileDir || !within(temp, physical) || physical === temp)
    throw Error('An owned temporary test profile is required');
  assertLaunchableProfile(physical);
  if (existsSync(join(physical, '.brief-test-owner.json')))
    throw Error('Unknown test profile ownership; preserving it');
  if (readdirSync(physical).length !== 0)
    throw Error('Existing temporary profile needs ownership from this test; preserving it');
  record(physical, physical);
}
export function holdTestProfile(profileDir: string): () => void {
  assertOwnedTestProfile(profileDir);
  const owner = owned.get(profileDir)!;
  owner.active++;
  let released = false;
  return () => {
    if (!released) {
      released = true;
      owner.active--;
    }
  };
}
export function testHome(profileDir: string): string {
  assertOwnedTestProfile(profileDir);
  const home = join(owned.get(profileDir)!.root, 'test-home');
  for (const directory of ['AppData/Roaming', 'AppData/Local', 'Library/Logs/Brief-Dev'])
    mkdirSync(join(home, directory), { recursive: true });
  return home;
}
