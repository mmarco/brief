/**
 * The copy step of the personal test profiles (add-personal-test-profiles design D3): copy the data of a source
 * profile into a target profile directory. The routine only reads the source.
 *
 * - On a volume with clones (APFS), the routine clones the database, its write-ahead log and the data with `cp -c`.
 *   A clone of the database and a clone of the log are two steps, so a running app can write between them. The
 *   routine reads the database's modification time and the first 32 bytes of the log (its header) before and after
 *   the two clones. When both are equal, the pair is one consistent state; otherwise the routine copies the pair
 *   again.
 * - On a volume without clones, the routine says how much space the copy needs and stops when the volume has less.
 *   It copies the database pair as plain files with the same check, writes the database from that pair with
 *   `VACUUM INTO` (the method of `e2e/helpers/realProfileCopy.ts`), and copies the other entries as plain files.
 *
 * The routine copies only the entries that it names (COPIED_FILES, COPIED_FOLDERS). Everything else stays out, in
 * particular (design D11):
 * - `browser-profile/`: the provider sign-ins (Brief's own Chrome profile);
 * - `slack/` and `whatsapp/`: the provider session stores;
 * - Chromium's caches and state (`Cache`, `Code Cache`, `GPUCache`, `Local Storage`, ...), `models/`, `logs/`,
 *   `run/` and the lock files (`SingletonLock`, `SingletonCookie`, `SingletonSocket`, `brief.db-shm`);
 * - `connector-state/ask-keys.bin` (ASK_KEYS_FILE of `src/main/askKeys.ts`): the encrypted AI provider keys.
 *
 * In the target, the routine replaces only the entries that it copies, so a sign-in made earlier in the target
 * (`browser-profile/`) stays.
 */
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  closeSync,
  readdirSync,
  rmSync,
  statfsSync,
  statSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

export const DATABASE_FILE = 'brief.db';
const LOG_FILE = 'brief.db-wal';
const SHARED_MEMORY_FILE = 'brief.db-shm';

/** The profile files that the copy holds, besides the database pair. */
export const COPIED_FILES = ['preferences.json', 'storage-maintenance.json'] as const;

/**
 * The per-profile data folders that the app writes under its user data folder, from `src/main`:
 * - `connector-state`: source settings and Brief-added knowledge files (`src/main/env.ts` connectorStateDir);
 * - `source-files`: the Brief-owned copies of source attachments (`src/main/env.ts` sourceFilesRoot);
 * - `slack-emoji`: Slack custom emoji (`src/main/storage/slackEmojiStore.ts`);
 * - `email-images`: the remote images of mail bodies (`src/main/runtime.ts`);
 * - `media-previews`: the previews of reader media (`src/main/runtime.ts`);
 * - `chat-draft-files`: the files of chat drafts (`src/main/ipc/compose.ts`);
 * - `email-compose-files`: the files of mail drafts (`src/main/runtime.ts`).
 */
export const COPIED_FOLDERS = [
  'connector-state',
  'source-files',
  'slack-emoji',
  'email-images',
  'media-previews',
  'chat-draft-files',
  'email-compose-files',
] as const;

/** Entries inside a copied folder that the copy leaves out, relative to the profile directory. */
export const EXCLUDED_ENTRIES = [join('connector-state', 'ask-keys.bin')] as const;

export const DEFAULT_COPY_ATTEMPTS = 5;

export interface CopyOptions {
  source: string;
  target: string;
  /** `auto` clones when the volume can, else copies. `clone` and `plain` force one method. */
  method?: 'auto' | 'clone' | 'plain';
  maxAttempts?: number;
  say?: (line: string) => void;
  /** Free bytes on the volume of a directory. Tests replace it. */
  freeBytes?: (dir: string) => number;
  /** Called after each copy of the database pair, before the second read of its identity. Tests use it. */
  afterDatabaseCopy?: (attempt: number) => void;
}

export interface CopyResult {
  method: 'clone' | 'vacuum';
  /** The number of copies of the database pair. */
  attempts: number;
  /** The entries that the target now holds from the source. */
  copied: string[];
}

/** A stop of the copy. The message says what to do. */
export class CopyRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CopyRefusal';
  }
}

function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && rel !== '..');
}

/** The database's modification time and the log header: both stay equal while one consistent pair is on disk. */
function pairIdentity(source: string): string {
  const log = join(source, LOG_FILE);
  let header = 'no-log';
  if (existsSync(log)) {
    const fd = openSync(log, 'r');
    try {
      const bytes = Buffer.alloc(32);
      const read = readSync(fd, bytes, 0, 32, 0);
      header = bytes.subarray(0, read).toString('hex');
    } finally {
      closeSync(fd);
    }
  }
  return `${statSync(join(source, DATABASE_FILE)).mtimeMs}:${header}`;
}

function cloneEntry(from: string, to: string): void {
  const recursive = lstatSync(from).isDirectory();
  execFileSync('cp', recursive ? ['-c', '-R', from, to] : ['-c', from, to], { stdio: ['ignore', 'ignore', 'pipe'] });
}

function plainEntry(from: string, to: string): void {
  if (lstatSync(from).isDirectory()) cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  else copyFileSync(from, to);
}

/** The size of a file, or of all files under a directory. Links count as zero. */
function byteSize(path: string): number {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info || info.isSymbolicLink()) return 0;
  if (!info.isDirectory()) return info.size;
  let total = 0;
  for (const name of readdirSync(path)) total += byteSize(join(path, name));
  return total;
}

/** True when the volume of `dir` can clone files: a clone of a scratch file succeeds. */
function canClone(source: string, target: string): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    cloneEntry(join(source, DATABASE_FILE), join(target, `${DATABASE_FILE}.clone-check`));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(join(target, `${DATABASE_FILE}.clone-check`), { force: true });
  }
}

export function formatBytes(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export interface CopySpace {
  /** The database and its log. */
  database: number;
  /** The copied data folders and files. */
  data: number;
  /** What a copy on a volume without clones needs (design D3): twice the database, plus the data. */
  plainCopy: number;
}

/** The space that a copy of `source` needs. Only reads file sizes; never opens the database. */
export function copySpace(source: string): CopySpace {
  const database = byteSize(join(source, DATABASE_FILE)) + byteSize(join(source, LOG_FILE));
  const data = [...COPIED_FILES, ...COPIED_FOLDERS].reduce((sum, name) => sum + byteSize(join(source, name)), 0);
  return { database, data, plainCopy: 2 * database + data };
}

/** The free bytes on the volume of `dir`. */
export function freeSpace(dir: string): number {
  return volumeFreeBytes(dir);
}

export function copyProfileData(options: CopyOptions): CopyResult {
  const source = resolve(options.source);
  const target = resolve(options.target);
  const say = options.say ?? (() => {});
  const maxAttempts = options.maxAttempts ?? DEFAULT_COPY_ATTEMPTS;
  if (!existsSync(join(source, DATABASE_FILE)))
    throw new CopyRefusal(`The source profile ${source} has no Brief database (${DATABASE_FILE}).`);
  if (inside(source, target) || inside(target, source))
    throw new CopyRefusal(`The target ${target} and the source ${source} must be two separate directories.`);

  mkdirSync(target, { recursive: true, mode: 0o700 });
  const entries = [...COPIED_FILES, ...COPIED_FOLDERS].filter((name) => existsSync(join(source, name)));
  // Remove the earlier copy of each entry, so that the target holds only the source's current data.
  for (const name of [DATABASE_FILE, LOG_FILE, SHARED_MEMORY_FILE, ...COPIED_FILES, ...COPIED_FOLDERS])
    rmSync(join(target, name), { recursive: true, force: true });

  const method =
    options.method === 'clone' || (options.method !== 'plain' && canClone(source, target)) ? 'clone' : 'vacuum';
  let attempts: number;
  if (method === 'clone') {
    attempts = copyDatabasePair(source, target, '', cloneEntry, options.afterDatabaseCopy, maxAttempts);
    for (const name of entries) cloneEntry(join(source, name), join(target, name));
  } else {
    const database = byteSize(join(source, DATABASE_FILE)) + byteSize(join(source, LOG_FILE));
    // The staged pair and the compacted database are both on the volume until the staged pair is removed.
    const needed = 2 * database + entries.reduce((sum, name) => sum + byteSize(join(source, name)), 0);
    const free = (options.freeBytes ?? volumeFreeBytes)(target);
    say(
      `The volume cannot clone files. The copy needs about ${formatBytes(needed)}; the volume has ${formatBytes(free)}.`,
    );
    if (free < needed)
      throw new CopyRefusal(
        `The copy needs about ${formatBytes(needed)}, and the volume of ${target} has ${formatBytes(free)}. Make space, then run the setup again.`,
      );
    // SQLite does not open the source itself: a read-only open makes a log and a shared-memory file beside a database
    // that no app has open, and that changes the source. The routine copies the pair with the same consistency check,
    // then writes one compact snapshot of the staged pair with VACUUM INTO, as realProfileCopy.ts does.
    const staged = `${STAGING_PREFIX}${DATABASE_FILE}`;
    try {
      attempts = copyDatabasePair(source, target, STAGING_PREFIX, plainEntry, options.afterDatabaseCopy, maxAttempts);
      const pair = new Database(join(target, staged), { fileMustExist: true });
      try {
        pair.prepare('VACUUM INTO ?').run(join(target, DATABASE_FILE));
      } finally {
        pair.close();
      }
    } finally {
      for (const suffix of ['', '-wal', '-shm']) rmSync(join(target, `${staged}${suffix}`), { force: true });
    }
    for (const name of entries) plainEntry(join(source, name), join(target, name));
  }
  for (const name of EXCLUDED_ENTRIES) rmSync(join(target, name), { recursive: true, force: true });
  return { method, attempts, copied: [DATABASE_FILE, ...entries] };
}

/** The name prefix of the staged database pair of a plain copy. */
const STAGING_PREFIX = 'staged-';

/**
 * Copies the database and its log as `<prefix>brief.db` and `<prefix>brief.db-wal` until the pair identity is equal
 * before and after the copy. Returns the number of copies.
 */
function copyDatabasePair(
  source: string,
  target: string,
  prefix: string,
  copyEntry: (from: string, to: string) => void,
  afterDatabaseCopy: CopyOptions['afterDatabaseCopy'],
  maxAttempts: number,
): number {
  let attempts = 0;
  for (;;) {
    attempts += 1;
    const before = pairIdentity(source);
    for (const name of [DATABASE_FILE, LOG_FILE]) {
      rmSync(join(target, `${prefix}${name}`), { force: true });
      if (existsSync(join(source, name))) copyEntry(join(source, name), join(target, `${prefix}${name}`));
    }
    afterDatabaseCopy?.(attempts);
    if (before === pairIdentity(source)) return attempts;
    if (attempts >= maxAttempts)
      throw new CopyRefusal(
        `The source database changed during each of ${attempts} copies. Quit the app on the source profile, then run the setup again.`,
      );
  }
}

function volumeFreeBytes(dir: string): number {
  const info = statfsSync(dir);
  return info.bavail * info.bsize;
}
