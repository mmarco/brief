/**
 * The owned root of the personal test profiles (add-personal-test-profiles design D1):
 *
 *   ~/Library/Application Support/Brief-Validation/personal/
 *
 * The setup routine claims the root: it makes the directory with mode 0700 and writes the owner marker. The launch
 * guards (`stockElectronLaunch.ts`, `profileOwnership.ts`) accept a profile directory below the root only when the
 * root has that marker. The root must not be a link, and it must be outside the checkout and outside the synced
 * folders. The normal profile names (`brief`, `Brief`, `Brief-Dev`) stay refused below the root.
 *
 * Every function takes the root, the home folder and the checkout as options, so tests use the temporary folder. The
 * defaults are the real home folder and this checkout. A path outside the root is refused by its name alone, with no
 * access to the file system.
 *
 * `cloneFrozenFixture` (design D10) makes the per-run clone `runs/<id>` of `fixture/frozen`; its `remove` removes it
 * after the run.
 *
 * No `@playwright/test` import: Vitest reads this module. The fixture modules of the setup routine load only when a
 * clone is made, so a spec that only launches imports nothing of them.
 */
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { turnFileIndexOff } from '../../scripts/personal-profiles/fileIndexOff';
import { pathInside, physicalPath, samePath } from '../../src/shared/node/pathContainment';
import {
  PERSONAL_PROFILE_MARKER,
  PERSONAL_PROFILE_OWNER,
  personalProfileMarkerText,
  readPersonalProfileMarker,
  type PersonalProfileKind,
} from '../../src/shared/node/personalProfileMarker';

/** The file in the root that shows that the setup routine owns the root. */
export const PERSONAL_OWNER_MARKER = '.brief-personal-owner.json';
/**
 * The file in a profile directory below the root that shows which routine made it: the live profile (`live`) or a run
 * clone of the fixture (`run`). The run helper removes only a directory that has this marker. A launcher starts a
 * directory with the `live` marker only when its caller names the live profile (`assertLaunchableProfile`), and the
 * app's live test send guard is active on it wherever it is (src/shared/node/personalProfileMarker.ts).
 */
export { PERSONAL_PROFILE_MARKER, type PersonalProfileKind };
const OWNER = PERSONAL_PROFILE_OWNER;
/** The names of the normal Brief profile directories, in lower case. */
const NORMAL_PROFILE_NAMES = new Set(['brief', 'brief-dev']);

export interface PersonalRootOptions {
  /** The owned root. Default: `defaultPersonalRoot(home)`. */
  root?: string;
  /** The home folder. Default: the user's home folder. */
  home?: string;
  /** The repository checkout. Default: this checkout. */
  checkout?: string;
}

/** The owned root below the home folder `home`. */
export function defaultPersonalRoot(home: string = homedir()): string {
  return join(home, 'Library', 'Application Support', 'Brief-Validation', 'personal');
}

/**
 * The development name of a generated owned root. The `personal` and `live` specs use it to run on a fixture that a
 * test built with the routine's own functions. The app's live test guard (src/main/liveTestGuard.ts) reads the same
 * name, with the same rule, to find the generated live profile.
 */
export const PERSONAL_ROOT_ENV = 'BRIEF_PERSONAL_ROOT';

/**
 * The root options from `env`: none without `BRIEF_PERSONAL_ROOT` (the real default root), else that root. Refuses a
 * value that is not a `Brief-Validation/personal` directory below the temporary folder `temp`, so the name never
 * points a run at another real directory.
 */
export function personalRootFromEnv(
  env: Record<string, string | undefined> = process.env,
  temp: string = tmpdir(),
): PersonalRootOptions {
  const value = env[PERSONAL_ROOT_ENV]?.trim();
  if (!value) return {};
  const root = physicalPath(resolve(value));
  const base = physicalPath(resolve(temp));
  if (
    `${basename(dirname(root))}${sep}${basename(root)}` !== `Brief-Validation${sep}personal` ||
    !within(base, root) ||
    samePath(root, base)
  )
    throw Error(`${PERSONAL_ROOT_ENV} must name a Brief-Validation/personal directory in the temporary folder`);
  return { root };
}

/** The folders that a sync client or iCloud Drive copies off the machine. */
function syncedFolders(home: string): string[] {
  return [join(home, 'Library', 'CloudStorage'), join(home, 'Dropbox'), join(home, 'Library', 'Mobile Documents')];
}

function defaultCheckout(): string {
  return resolve(fileURLToPath(new URL('../..', import.meta.url)));
}

/**
 * The shared path rule of the launchers and of the app's live test send guard (src/shared/node/pathContainment.ts):
 * macOS and Windows file systems ignore case by default, so the comparison ignores case there. By name only.
 */
const within = (parent: string, child: string): boolean => pathInside(parent, child);

function resolveOptions(options: PersonalRootOptions): { root: string; home: string; checkout: string } {
  const home = resolve(options.home ?? homedir());
  return {
    home,
    root: resolve(options.root ?? defaultPersonalRoot(home)),
    checkout: resolve(options.checkout ?? defaultCheckout()),
  };
}

/** Refuses a root with the wrong name, in the checkout or in a synced folder. Reads only the path's ancestors. */
function assertRootLocation(root: string, home: string, checkout: string): void {
  if (`${basename(dirname(root))}${sep}${basename(root)}` !== `Brief-Validation${sep}personal`)
    throw Error('The personal test profile root must be a Brief-Validation/personal directory');
  const physical = physicalPath(root);
  for (const path of [root, physical]) {
    if (within(checkout, path)) throw Error('The personal test profile root must be outside the checkout');
    if (syncedFolders(home).some((folder) => within(folder, path)))
      throw Error('The personal test profile root must be outside the synced folders');
  }
}

function readMarker(root: string): unknown {
  const marker = join(root, PERSONAL_OWNER_MARKER);
  if (!existsSync(marker) || lstatSync(marker).isSymbolicLink()) return null;
  try {
    return JSON.parse(readFileSync(marker, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

/**
 * Returns the owned root when it is safe to use: the name `Brief-Validation/personal`, outside the checkout and the
 * synced folders, no link in its path, mode 0700, owned by this user, and an owner marker that names this root.
 */
export function assertPersonalRoot(options: PersonalRootOptions = {}): string {
  const { root, home, checkout } = resolveOptions(options);
  assertRootLocation(root, home, checkout);
  if (!existsSync(root)) throw Error('The personal test profile root does not exist; run npm run test:personal:setup');
  if (lstatSync(root).isSymbolicLink() || realpathSync(root) !== root)
    throw Error('The personal test profile root must not be a link or be below a link');
  const stat = lstatSync(root);
  if (!stat.isDirectory()) throw Error('The personal test profile root must be a directory');
  if ((stat.mode & 0o777) !== 0o700) throw Error('The personal test profile root must have mode 0700');
  if (typeof process.getuid === 'function' && stat.uid !== process.getuid())
    throw Error('The personal test profile root must belong to this user');
  const marker = readMarker(root) as { owner?: unknown; root?: unknown } | null;
  if (marker?.owner !== OWNER || marker.root !== root)
    throw Error('The personal test profile root has no valid owner marker; run npm run test:personal:setup');
  return root;
}

/**
 * Makes the owned root with mode 0700 and writes its owner marker, or returns a root that is already claimed. Refuses
 * a link, a location in the checkout or in a synced folder, and a directory that has files but no owner marker.
 */
export function claimPersonalRoot(options: PersonalRootOptions = {}): string {
  const { root, home, checkout } = resolveOptions(options);
  assertRootLocation(root, home, checkout);
  if (existsSync(root) || lstatSync(root, { throwIfNoEntry: false })) {
    if (lstatSync(root).isSymbolicLink()) throw Error('The personal test profile root must not be a link');
    if (readMarker(root) !== null) return assertPersonalRoot(options);
    if (readdirSync(root).length !== 0)
      throw Error('The personal test profile root has files but no owner marker; preserving it');
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  if (realpathSync(root) !== root) throw Error('The personal test profile root must not be below a link');
  writeFileSync(join(root, PERSONAL_OWNER_MARKER), JSON.stringify({ owner: OWNER, root }), { flag: 'wx', mode: 0o600 });
  return assertPersonalRoot(options);
}

/** The folder of the owned root that holds Playwright's output of the `personal` and `live` projects. */
export const PERSONAL_TEST_OUTPUT = 'test-output';

/**
 * Makes `<owned root>/test-output` with mode 0700, or sets that mode again, and returns it. Playwright writes the
 * failure artifacts of the `personal` and `live` projects there (playwright.config.ts): they show personal data, so
 * they stay out of the synced checkout. Refuses a root that `assertPersonalRoot` refuses, and a link.
 */
export function personalTestOutput(options: PersonalRootOptions = {}): string {
  const root = assertPersonalRoot(options);
  const dir = join(root, PERSONAL_TEST_OUTPUT);
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink())
    throw Error('The test output folder of the personal test profile root must not be a link');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  if (!lstatSync(dir).isDirectory())
    throw Error('The test output folder of the personal test profile root must be a directory');
  return dir;
}

/**
 * Returns `profileDir` when it is a directory below the owned root (never the root itself), with no link in its path
 * and no normal profile name (`brief`, `Brief`, `Brief-Dev`) below the root.
 */
export function assertPersonalProfile(profileDir: string, options: PersonalRootOptions = {}): string {
  const root = assertPersonalRoot(options);
  const profile = resolve(profileDir);
  if (!within(root, profile) || samePath(profile, root))
    throw Error('A personal test profile must be inside the personal test profile root');
  if (
    relative(root, profile)
      .split(sep)
      .some((name) => NORMAL_PROFILE_NAMES.has(name.toLowerCase()))
  )
    throw Error('A personal test profile must not use the name of a normal Brief profile');
  if (!existsSync(profile) || lstatSync(profile).isSymbolicLink() || realpathSync(profile) !== profile)
    throw Error('A personal test profile must be a directory that is not a link');
  if (!lstatSync(profile).isDirectory()) throw Error('A personal test profile must be a directory that is not a link');
  return profile;
}

/**
 * Writes the profile marker of `kind` into `profileDir`, which must pass `assertPersonalProfile`. Returns the profile.
 */
export function writePersonalProfileMarker(
  profileDir: string,
  kind: PersonalProfileKind,
  options: PersonalRootOptions = {},
): string {
  const profile = assertPersonalProfile(profileDir, options);
  writeFileSync(join(profile, PERSONAL_PROFILE_MARKER), personalProfileMarkerText(kind), { mode: 0o600 });
  return profile;
}

/** The kind that the profile marker of `profileDir` names, or null without a valid marker. */
export function personalProfileKind(profileDir: string): PersonalProfileKind | null {
  const kind = readPersonalProfileMarker(profileDir);
  return kind === 'invalid' ? null : kind;
}

/** What a launcher caller says about the profile it starts. */
export interface LaunchProfileOptions {
  /**
   * The caller starts the live profile on purpose. Only `openLiveProfile` (./personalLaunch.ts), which confirms the
   * live test send guard before the first test, and the sign-in step of the setup routine set it.
   */
  liveProfile?: true;
}

/**
 * Refuses to start a directory with the live profile marker, or with a marker file that is not valid, unless the
 * caller names the live profile. A launcher calls it after its own location check, so it reads no file of a normal
 * profile. A run clone and a directory without a marker pass.
 */
export function assertLaunchableProfile(profileDir: string, options: LaunchProfileOptions = {}): void {
  const kind = readPersonalProfileMarker(profileDir);
  if ((kind === 'live' || kind === 'invalid') && options.liveProfile !== true)
    throw Error(
      'This is a live test profile: start it only through openLiveProfile or the sign-in step of the setup routine',
    );
}

/** True when `profileDir` passes `assertPersonalProfile`. A path outside the root is refused without file access. */
export function isPersonalProfile(profileDir: string, options: PersonalRootOptions = {}): boolean {
  const { root } = resolveOptions(options);
  const profile = resolve(profileDir);
  if (!within(root, profile) || samePath(profile, root)) return false;
  try {
    assertPersonalProfile(profile, options);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The run clone of the frozen fixture (design D10).

/** The frozen fixture below the root: the setup routine's `fixture/frozen`. */
export function frozenFixtureDir(options: PersonalRootOptions = {}): string {
  return join(resolveOptions(options).root, 'fixture', 'frozen');
}

/** True when the root has a frozen fixture directory. Reads only the path; makes nothing. */
export function hasFrozenFixture(options: PersonalRootOptions = {}): boolean {
  return existsSync(frozenFixtureDir(options));
}

export interface RunClone {
  id: string;
  dir: string;
  /** Removes the clone; refuses a directory without the run marker. */
  remove(): void;
}

/** A path below `base` from a stored relative path, or null for a path that leaves `base`. */
function storedPath(base: string, relativePath: string): string | null {
  if (!relativePath || isAbsolute(relativePath) || relativePath.split(/[\\/]/).some((part) => part === '..'))
    return null;
  return join(base, ...relativePath.split('/'));
}

/** The node id as the app stores it on macOS and Linux (src/shared/node/fileNodeId.ts): a safe integer. */
function storedNodeId(value: bigint): number | null {
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

/**
 * Writes the device and inode of the clone's own files into the clone's database. The app compares the recorded
 * values with the file before it uses a knowledge file, a chat draft file or a saved source file name, and a clone has
 * new inodes. Rows whose file is missing stay as they are. Returns the number of updated rows.
 */
export function rebindFileIdentities(profileDir: string): number {
  const db = new Database(join(profileDir, 'brief.db'), { fileMustExist: true });
  const has = (table: string): boolean =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
  const node = (path: string | null): { dev: number; ino: number } | null => {
    if (!path || !existsSync(path) || lstatSync(path).isSymbolicLink()) return null;
    const info = statSync(path, { bigint: true });
    const dev = storedNodeId(info.dev);
    const ino = storedNodeId(info.ino);
    return dev === null || ino === null ? null : { dev, ino };
  };
  let updated = 0;
  try {
    db.transaction(() => {
      if (has('knowledge_added_files')) {
        const update = db.prepare('UPDATE knowledge_added_files SET device=?, inode=? WHERE id=?');
        const knowledge = join(profileDir, 'connector-state', 'knowledge-files');
        for (const row of db
          .prepare('SELECT id FROM knowledge_added_files WHERE device IS NOT NULL OR inode IS NOT NULL')
          .all() as Array<{ id: string }>) {
          const found = node(storedPath(knowledge, `${row.id}.bin`));
          if (found) updated += update.run(String(found.dev), String(found.ino), row.id).changes;
        }
      }
      const drafts = join(profileDir, 'chat-draft-files');
      for (const [table, key, column] of [
        ['chat_draft_files', 'id', 'relative_path'],
        ['chat_draft_file_jobs', 'file_id', 'temp_relative_path'],
      ] as const) {
        if (!has(table)) continue;
        const update = db.prepare(`UPDATE ${table} SET expected_device=?, expected_inode=? WHERE ${key}=?`);
        for (const row of db
          .prepare(`SELECT ${key} AS id, ${column} AS path FROM ${table} WHERE expected_inode IS NOT NULL`)
          .all() as Array<{ id: string; path: string }>) {
          const found = node(storedPath(drafts, row.path));
          if (found) updated += update.run(found.dev, found.ino, row.id).changes;
        }
      }
      if (has('source_file_names')) {
        const update = db.prepare(
          'UPDATE source_file_names SET device=?, inode=? WHERE source=? AND account_id=? AND name_key=?',
        );
        for (const row of db
          .prepare('SELECT source, account_id, basename, name_key FROM source_file_names')
          .all() as Array<{
          source: string;
          account_id: string;
          basename: string;
          name_key: string;
        }>) {
          const found = node(
            storedPath(join(profileDir, 'source-files'), `${row.source}/${row.account_id}/${row.basename}`),
          );
          if (found) updated += update.run(found.dev, found.ino, row.source, row.account_id, row.name_key).changes;
        }
      }
    })();
  } finally {
    db.close();
  }
  return updated;
}

/** Removes a run clone below `<root>/runs` that carries the run marker. */
export function removeRunClone(dir: string, options: PersonalRootOptions = {}): void {
  const { root } = resolveOptions(options);
  const runs = join(root, 'runs');
  const clone = resolve(dir);
  if (!within(runs, clone) || clone === runs || personalProfileKind(clone) !== 'run')
    throw Error('Only a run clone below the personal test profile root can be removed');
  const writable = (path: string): void => {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) return;
    chmodSync(path, (info.mode & 0o777) | 0o200 | (info.isDirectory() ? 0o100 : 0));
    if (info.isDirectory()) for (const name of readdirSync(path)) writable(join(path, name));
  };
  writable(clone);
  rmSync(clone, { recursive: true, force: true });
}

/**
 * Clones the frozen fixture to `<root>/runs/<id>` (design D10). Before the clone it checks the root, the manifest and
 * the content hash (scripts/personal-profiles/freeze.ts `verifyFixture`): a missing or a damaged fixture stops here,
 * and the message names the setup routine. The clone gets the owner's write bit (the fixture has none), its own file
 * identities in its database (`rebindFileIdentities`), the file index policy "off"
 * (scripts/personal-profiles/fileIndexOff.ts) and the run marker.
 */
export async function cloneFrozenFixture(options: PersonalRootOptions & { id?: string } = {}): Promise<RunClone> {
  const root = assertPersonalRoot(options);
  const frozen = join(root, 'fixture', 'frozen');
  if (!existsSync(frozen))
    throw Error('The personal test profile root has no frozen fixture; run npm run test:personal:setup');
  const { verifyFixture, makeWritable } = await import('../../scripts/personal-profiles/freeze');
  verifyFixture(frozen);
  const runs = join(root, 'runs');
  mkdirSync(runs, { recursive: true, mode: 0o700 });
  const id = options.id ?? `${Date.now()}-${process.pid}-${randomBytes(3).toString('hex')}`;
  if (!/^[A-Za-z0-9-]+$/.test(id)) throw Error('A run clone id has letters, digits and hyphens only');
  const dir = join(runs, id);
  if (existsSync(dir)) throw Error('A run clone with this id exists');
  try {
    try {
      execFileSync('cp', ['-c', '-R', frozen, dir], { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch {
      // A volume without clones: a plain copy.
      rmSync(dir, { recursive: true, force: true });
      cpSync(frozen, dir, { recursive: true, verbatimSymlinks: true });
    }
    makeWritable(dir);
    rebindFileIdentities(dir);
    // The fixture stores the file index policy "off" already; a fixture of an earlier routine does not.
    turnFileIndexOff(dir);
    writePersonalProfileMarker(dir, 'run', options);
  } catch (error) {
    if (existsSync(dir)) {
      makeWritable(dir);
      rmSync(dir, { recursive: true, force: true });
    }
    throw error;
  }
  return { id, dir, remove: () => removeRunClone(dir, options) };
}
