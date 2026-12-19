/**
 * The freeze of the personal fixture (add-personal-test-profiles design D9 and D10).
 *
 * After a passed leak check, `freezeFixture` writes `manifest.json` into the work directory, removes every write bit,
 * and puts the work directory in the place of the frozen fixture (an earlier frozen fixture goes). After a failed leak
 * check it removes the work directory and stops with LeakCheckFailure, whose message holds the counts by table and
 * class and never a value; an earlier frozen fixture stays as it is.
 *
 * The manifest holds the schema version, the row counts by source kind, the Content records that the app shows by
 * source kind (contentCounts.ts), the conversation shapes that the fixture has, `vectors`, `fileIndex`, the leak check
 * counts, the tool version and a content hash. `verifyFixture` checks the hash: the run helper of design D10 refuses a
 * fixture whose manifest is missing or does not match.
 */
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { inspectionSummaries } from '../../src/db/source/sourceInspection';
import { listInboxFeed } from '../../src/db/inbox/inboxFeed';
import { DATABASE_FILE } from './copy';
import { contentCountsOf, inboxCountsOf } from './contentCounts';
import { formatLeakReport, type LeakReport, type SkipReason } from './leakCheck';
import type { RebuildReport } from './rebuild';
import type { SampleReport, Shape } from './sample';
import type { DateWindow } from './decisions';

export const MANIFEST_FILE = 'manifest.json';
/** The version of the fixture format. A change of the routine that changes what a fixture holds raises it. */
export const FIXTURE_FORMAT = 3;

export interface FixtureManifest {
  tool: 'brief-personal-fixture';
  /** The app version of the checkout that built the fixture, and the fixture format. */
  toolVersion: string;
  createdAt: string;
  schemaVersion: number | null;
  sampleFraction: number;
  dateWindow?: DateWindow;
  sourceKinds: string[];
  /** Every row of `source_records` by kind: tombstones and records that are not Content too. */
  rowsBySourceKind: Record<string, number>;
  /**
   * The Content records that the app shows by source kind, from the app's own summaries at freeze time
   * (contentCounts.ts). A manifest of format 1 does not have it.
   */
  contentBySourceKind?: Record<string, number>;
  /** The rows of the app's Inbox feed by source kind at freeze time (contentCounts.ts). Format 1 does not have it. */
  inboxBySourceKind?: Record<string, number>;
  /** The uncommon conversation shapes that the fixture has (sample.ts SHAPES). */
  shapes: Shape[];
  vectors: boolean;
  vectorsReason?: string;
  /**
   * The file index of images and PDF pages: always false, the rebuild does not build it (rebuild.ts). A spec that
   * needs it skips with `fileIndexReason`. A manifest of format 2 does not have it: read an absent value as false.
   */
  fileIndex?: boolean;
  fileIndexReason?: string;
  leakCheck: { checked: number; skipped: Record<SkipReason, number> };
  files: number;
  bytes: number;
  /** `sha256:` and the hash of every file but the manifest: path, size and content, in path order. */
  contentHash: string;
}

export interface FreezeOptions {
  workDir: string;
  frozenDir: string;
  leak: LeakReport;
  sample: SampleReport;
  rebuild: RebuildReport;
  sampleFraction: number;
  dateWindow?: DateWindow;
  sourceKinds: string[];
  say?: (line: string) => void;
}

/**
 * The leak check found a source value: the fixture is removed, or kept at `keptAt` for a diagnosis (setup.ts
 * `--keep-failed`). The message holds counts, names and the kept path only.
 */
export class LeakCheckFailure extends Error {
  constructor(report: LeakReport, keptAt?: string) {
    super(
      [
        keptAt
          ? `The leak check found source values in the fixture. The routine kept the failed fixture at ${keptAt}: ` +
            'it can hold source values.'
          : 'The leak check found source values in the fixture. The routine removed the fixture.',
        ...formatLeakReport(report),
      ].join('\n'),
    );
    this.name = 'LeakCheckFailure';
  }
}

export class FixtureIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FixtureIntegrityError';
  }
}

function toolVersion(): string {
  const info = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
  return `${info.version}+fixture.${FIXTURE_FORMAT}`;
}

/** Every regular file under `dir`, relative, with `/` separators, in order. Links are refused. */
function fixtureFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isSymbolicLink()) throw new FixtureIntegrityError(`The fixture holds a link: ${relative(dir, path)}.`);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(relative(dir, path).split(sep).join('/'));
    }
  };
  walk(dir);
  return out.filter((path) => path !== MANIFEST_FILE).sort();
}

function fileHash(path: string): string {
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  const buffer = Buffer.alloc(4 * 1024 * 1024);
  try {
    for (let n = readSync(fd, buffer); n > 0; n = readSync(fd, buffer)) hash.update(buffer.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

/** The content hash of a fixture directory: every file but the manifest, by path, size and content. */
export function fixtureContentHash(dir: string): string {
  const hash = createHash('sha256');
  for (const path of fixtureFiles(dir)) {
    const full = join(dir, ...path.split('/'));
    hash.update(`${path}\u0000${lstatSync(full).size}\u0000${fileHash(full)}\n`);
  }
  return `sha256:${hash.digest('hex')}`;
}

/** Adds the owner's write bit to a tree, so that it can be removed or replaced. */
export function makeWritable(dir: string): void {
  if (!existsSync(dir)) return;
  const walk = (path: string): void => {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) return;
    chmodSync(path, (info.mode & 0o777) | 0o200 | (info.isDirectory() ? 0o100 : 0));
    if (info.isDirectory()) for (const name of readdirSync(path)) walk(join(path, name));
  };
  walk(dir);
}

/** Removes every write bit of a tree; directories last, so the walk can finish. */
function makeReadOnly(dir: string): void {
  const walk = (path: string): void => {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) return;
    if (info.isDirectory()) for (const name of readdirSync(path)) walk(join(path, name));
    chmodSync(path, info.mode & 0o555);
  };
  walk(dir);
}

export function removeTree(dir: string): void {
  makeWritable(dir);
  rmSync(dir, { recursive: true, force: true });
}

function manifestCounts(workDir: string): {
  schemaVersion: number | null;
  rows: Record<string, number>;
  content: Record<string, number>;
  inbox: Record<string, number>;
} {
  const db = new Database(join(workDir, DATABASE_FILE), { readonly: true, fileMustExist: true });
  try {
    const rows = Object.fromEntries(
      (
        db.prepare('SELECT kind, count(*) AS n FROM source_records GROUP BY kind ORDER BY kind').all() as Array<{
          kind: string;
          n: number;
        }>
      ).map((row) => [row.kind, row.n]),
    );
    const version = (db.prepare('SELECT max(version) AS v FROM schema_migrations').get() as { v: number | null }).v;
    // The app's own summaries on a read-only connection: a write of the summaries would stop the freeze.
    const inbox: string[] = [];
    for (let cursor: string | null = null, first = true; first || cursor; first = false) {
      const page = listInboxFeed(db, cursor ? { limit: 50, cursor } : { limit: 50 });
      inbox.push(...page.rows.map((row) => row.source));
      cursor = page.nextCursor;
    }
    return {
      schemaVersion: version,
      rows,
      content: contentCountsOf(inspectionSummaries(db)),
      inbox: inboxCountsOf(inbox),
    };
  } finally {
    db.close();
  }
}

/** Writes the manifest and freezes the fixture; or removes it and stops when the leak check failed. */
export function freezeFixture(options: FreezeOptions): FixtureManifest {
  const say = options.say ?? (() => {});
  if (!options.leak.passed) {
    removeTree(options.workDir);
    throw new LeakCheckFailure(options.leak);
  }
  for (const suffix of ['-wal', '-shm', '-journal'])
    if (existsSync(join(options.workDir, `${DATABASE_FILE}${suffix}`)))
      throw new FixtureIntegrityError(`The fixture database still has a ${suffix} file.`);
  const { schemaVersion, rows, content, inbox } = manifestCounts(options.workDir);
  const files = fixtureFiles(options.workDir);
  const manifest: FixtureManifest = {
    tool: 'brief-personal-fixture',
    toolVersion: toolVersion(),
    createdAt: new Date().toISOString(),
    schemaVersion,
    sampleFraction: options.sampleFraction,
    ...(options.dateWindow ? { dateWindow: options.dateWindow } : {}),
    sourceKinds: [...options.sourceKinds].sort(),
    rowsBySourceKind: rows,
    contentBySourceKind: content,
    inboxBySourceKind: inbox,
    shapes: (Object.entries(options.sample.shapes) as Array<[Shape, { kept: number }]>)
      .filter(([, counts]) => counts.kept > 0)
      .map(([shape]) => shape),
    vectors: options.rebuild.vectors,
    ...(options.rebuild.vectorsReason ? { vectorsReason: options.rebuild.vectorsReason } : {}),
    fileIndex: options.rebuild.fileIndex,
    fileIndexReason: options.rebuild.fileIndexReason,
    leakCheck: { checked: options.leak.checked, skipped: { ...options.leak.skipped } },
    files: files.length,
    bytes: files.reduce((sum, path) => sum + lstatSync(join(options.workDir, ...path.split('/'))).size, 0),
    contentHash: fixtureContentHash(options.workDir),
  };
  writeFileSync(join(options.workDir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });

  // The work directory takes the frozen fixture's place, then loses its write bits (a directory without them cannot
  // move to another parent). An earlier frozen fixture goes after the move.
  const old = `${options.frozenDir}.old-${process.pid}`;
  if (existsSync(options.frozenDir)) {
    makeWritable(options.frozenDir);
    renameSync(options.frozenDir, old);
  }
  try {
    renameSync(options.workDir, options.frozenDir);
  } catch (error) {
    if (existsSync(old)) renameSync(old, options.frozenDir);
    throw error;
  }
  removeTree(old);
  makeReadOnly(options.frozenDir);
  // The parent stays writable for the owner: the next build moves its own work directory here.
  chmodSync(dirname(options.frozenDir), 0o700);
  say(
    `Freeze: ${Object.values(rows).reduce((a, b) => a + b, 0)} records in ${Object.keys(rows).length} source kinds; ` +
      `vectors ${manifest.vectors ? 'built' : 'absent'}; file index ${manifest.fileIndex ? 'built' : 'absent'}. ` +
      'The fixture is read-only.',
  );
  return manifest;
}

/** Reads the manifest of a frozen fixture and checks its content hash. */
export function verifyFixture(frozenDir: string): FixtureManifest {
  const path = join(frozenDir, MANIFEST_FILE);
  if (!existsSync(path))
    throw new FixtureIntegrityError(
      `The fixture ${frozenDir} has no manifest. Run npm run test:personal:setup to build it again.`,
    );
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as FixtureManifest;
  if (manifest.tool !== 'brief-personal-fixture' || fixtureContentHash(frozenDir) !== manifest.contentHash)
    throw new FixtureIntegrityError(
      `The fixture ${frozenDir} does not match its manifest. Run npm run test:personal:setup to build it again.`,
    );
  return manifest;
}
