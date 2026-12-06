/**
 * Profile storage maintenance (reclaim-profile-storage): the ONE owner of
 * what Brief knows about its database file's size, when to compact it, and
 * how free space goes back to the disk.
 *
 *   existing profile ── auto_vacuum none ──▶ compactProfile (once, at launch)
 *                                              sets incremental + VACUUM
 *   new profile ────── open() sets incremental before the first write
 *   either, afterwards ─ reclaimStep, a few MB at a time, in the background
 *
 * SQLite keeps deleted pages inside the file. They return to the disk only
 * through VACUUM (a full rewrite), or through `incremental_vacuum` on a file
 * in incremental auto-vacuum mode; an existing file enters that mode only by
 * one VACUUM. VACUUM cannot run inside a transaction, so none of this is a
 * migration, and the mode is a property of the file, not of the schema: a
 * build on the same schema version opens the profile either way.
 *
 * Pure functions over a `Db`. Free disk space is the caller's to read.
 *
 * The owner's decision that storage reclaim has no manual action (2026-10-02)
 * concerns this database file only. Slack's "Free up space" (D120,
 * add-slack-source) deletes private source-file copies on the user's
 * confirmation; it is not a reversal of that decision.
 */
import type { Db } from './index';
import { expireEmailImages } from './email-original/emailOriginal';
import { compactSourceProgress } from './source/sourceSync';

/** Reclaimable space at which a never-compacted profile is rewritten at launch. */
export const COMPACT_MIN_BYTES = 256 * 1024 * 1024;
/** Routine reclaim returns free pages until no more than this is left. */
export const ROUTINE_MAX_FREE_BYTES = 32 * 1024 * 1024;
/** Pages returned per routine step: 8 MB at the 4,096-byte page size, one short write. */
export const RECLAIM_STEP_PAGES = 2048;

export type AutoVacuumMode = 'none' | 'full' | 'incremental';

export interface StorageFacts {
  pageSize: number;
  pageCount: number;
  freePages: number;
  mode: AutoVacuumMode;
  /** The database's size in bytes (pages, not the file with its write-ahead log). */
  bytes: number;
  /** Bytes held by free pages: what a compaction or routine reclaim returns. */
  freeBytes: number;
}

export type CompactionDecision = 'compact' | 'skip-small' | 'skip-disk' | 'not-needed';

const MODES: readonly AutoVacuumMode[] = ['none', 'full', 'incremental'];

export function storageFacts(db: Db): StorageFacts {
  const pageSize = db.pragma('page_size', { simple: true }) as number;
  const pageCount = db.pragma('page_count', { simple: true }) as number;
  const freePages = db.pragma('freelist_count', { simple: true }) as number;
  const mode = MODES[db.pragma('auto_vacuum', { simple: true }) as number] ?? 'none';
  return { pageSize, pageCount, freePages, mode, bytes: pageCount * pageSize, freeBytes: freePages * pageSize };
}

/**
 * Whether a launch compacts the profile. An incremental file never needs the
 * rewrite again. The rewrite builds a second copy and then writes it back
 * through the write-ahead log, so it needs free disk of twice the size the
 * database will have afterwards.
 */
export function compactionDecision(
  facts: StorageFacts,
  freeDiskBytes: number,
  minBytes: number = COMPACT_MIN_BYTES,
): CompactionDecision {
  if (facts.mode === 'incremental') return 'not-needed';
  if (facts.freeBytes < minBytes) return 'skip-small';
  if (freeDiskBytes < 2 * Math.max(0, facts.bytes - facts.freeBytes)) return 'skip-disk';
  return 'compact';
}

/** Whether routine reclaim has anything to do on this file. */
export function needsReclaim(facts: StorageFacts): boolean {
  return facts.mode === 'incremental' && facts.freeBytes > ROUTINE_MAX_FREE_BYTES;
}

/**
 * Remove every account's unreachable receipts, including accounts that will
 * never begin another operation (a disabled one). Returns how many went.
 */
export function pruneAllReceipts(db: Db): number {
  const count = (): number => (db.prepare('SELECT count(*) n FROM source_batch_receipts').get() as { n: number }).n;
  const before = count();
  for (const { id } of db.prepare('SELECT account_id id FROM source_connections').all() as Array<{ id: string }>)
    compactSourceProgress(db, id);
  return before - count();
}

/**
 * Rewrite the database without its free pages and leave it in incremental
 * mode. All-or-nothing: a failure or a killed process leaves the file as it
 * was. Needs every other connection idle. The checkpoint afterwards empties
 * the write-ahead log, which otherwise keeps the whole rewrite on disk.
 */
export function compactProfile(db: Db): { facts: StorageFacts; walRetained: boolean } {
  db.pragma('auto_vacuum = INCREMENTAL');
  db.exec('VACUUM');
  return { facts: storageFacts(db), walRetained: !truncateWal(db, 'wait') };
}

/**
 * Empty the write-ahead log and cut the file back. False when a reader held
 * a snapshot and the log stays (a `busy` checkpoint): the data is safe, the
 * space returns at the next checkpoint (`journal_size_limit` trims it then).
 * `wait` is for the launch rewrite, where every other connection is idle: it
 * lets the busy handler wait and tries a few times for a reader that is
 * just finishing. Routine passes use `now`: one try with no waiting, since a
 * TRUNCATE checkpoint holds the writer lock while it waits, and main's own
 * writes would stall behind it.
 */
export function truncateWal(db: Db, mode: 'wait' | 'now' = 'now'): boolean {
  const checkpoint = (): boolean => {
    const row = (db.pragma('wal_checkpoint(TRUNCATE)') as Array<{ busy: number }>)[0];
    return !row || row.busy === 0;
  };
  if (mode === 'wait') {
    for (let attempt = 0; attempt < 3; attempt++) if (checkpoint()) return true;
    return false;
  }
  const timeout = db.pragma('busy_timeout', { simple: true }) as number;
  db.pragma('busy_timeout = 0');
  try {
    return checkpoint();
  } finally {
    db.pragma(`busy_timeout = ${timeout}`);
  }
}

/** Return up to RECLAIM_STEP_PAGES free pages to the disk: one short write transaction. Incremental files only. */
export function reclaimStep(db: Db): StorageFacts {
  db.pragma(`incremental_vacuum(${RECLAIM_STEP_PAGES})`);
  return storageFacts(db);
}

/** Bytes a receipt occupies with its two indexes, measured on a real profile (812 MB over 1.32 million rows). */
const RECEIPT_BYTES = 600;

/**
 * The receipts the prune keeps: each account's current active operation at
 * the current generation (the one the worker can still replay), the same rule
 * as `compactSourceProgress`. Counted from the few connections outward, so
 * the receipt primary key serves each as a prefix walk (CROSS JOIN fixes that order; without statistics SQLite scanned the receipts) and the estimate never
 * scans every receipt with a lookup per row; this runs on main at launch.
 */
const CURRENT_RECEIPTS_SQL = `SELECT count(*) n FROM source_connections c
  CROSS JOIN source_batch_receipts r ON r.account_id = c.account_id AND r.operation_id = COALESCE(c.ingestion_operation_id, '')
  WHERE c.ingestion_status <> 'abandoned' AND c.generation = c.ingestion_generation`;

/**
 * What a compaction would reclaim, estimated without deleting anything: the
 * free pages plus the receipts, nearly all of which are unreachable on a
 * profile that has never pruned them. Main uses it to decide whether to show
 * the updating window before the worker does the real work; the worker
 * decides again from the facts after pruning.
 */
export function estimatedReclaimableBytes(db: Db): number {
  const all = (db.prepare('SELECT count(*) n FROM source_batch_receipts').get() as { n: number }).n;
  const current = (db.prepare(CURRENT_RECEIPTS_SQL).get() as { n: number }).n;
  return storageFacts(db).freeBytes + (all - current) * RECEIPT_BYTES;
}

export type StorageMaintenanceMode = 'compact' | 'routine';

/** How a maintenance request ended. The last three are failures; the profile is as it was. */
export type StorageOutcome =
  'compacted' | 'reclaimed' | 'skip-small' | 'skip-disk' | 'not-needed' | 'disk-space' | 'busy' | 'failed';

export interface StorageMaintenanceResult {
  mode: StorageMaintenanceMode;
  outcome: StorageOutcome;
  /** Receipts removed before deciding. */
  pruned: number;
  /** A reader kept the write-ahead log from being emptied: the file is compacted but its space returns later. */
  walRetained: boolean;
  before: StorageFacts;
  after: StorageFacts;
  durationMs: number;
  /** Email image files a routine pass expired (native-email-rendering D9), relative to `email-images/`: main deletes them. */
  emailImagesExpired?: string[];
}

export interface StorageMaintenanceOptions {
  mode: StorageMaintenanceMode;
  /** Free bytes on the profile's disk, read by the caller; `compact` only. */
  freeDiskBytes?: number;
  /** Overrides COMPACT_MIN_BYTES (dev builds, for the end-to-end spec). */
  minBytes?: number;
  /** Awaited between routine steps so other work on the connection's thread can run. */
  pause?: () => Promise<void>;
  signal?: AbortSignal;
  now?: () => number;
}

/** The facts of a file that could not even be read: a failure result's `before`. */
const NO_FACTS: StorageFacts = { pageSize: 0, pageCount: 0, freePages: 0, mode: 'none', bytes: 0, freeBytes: 0 };

function failureOutcome(error: unknown): StorageOutcome {
  const code =
    error !== null && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : '';
  if (code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED')) return 'busy';
  if (code.startsWith('SQLITE_FULL')) return 'disk-space';
  return 'failed';
}

/**
 * One maintenance pass, for the backfill worker. `compact` prunes every
 * account's unreachable receipts, then rewrites the file if that is worth it
 * and the disk has room. `routine` prunes, then returns free pages in steps
 * until no more than ROUTINE_MAX_FREE_BYTES is left. A failure is an outcome,
 * never a throw: storage maintenance must not keep Brief from opening.
 */
export async function maintainStorage(db: Db, options: StorageMaintenanceOptions): Promise<StorageMaintenanceResult> {
  const now = options.now ?? Date.now;
  const started = now();
  let before = NO_FACTS;
  let pruned = 0;
  let walRetained = false;
  let emailImagesExpired: string[] = [];
  const done = (outcome: StorageOutcome): StorageMaintenanceResult => {
    let after = before;
    try {
      after = storageFacts(db);
    } catch {
      /* the facts before stand */
    }
    return {
      mode: options.mode,
      outcome,
      pruned,
      walRetained,
      before,
      after,
      durationMs: now() - started,
      ...(emailImagesExpired.length ? { emailImagesExpired } : {}),
    };
  };
  try {
    before = storageFacts(db);
    pruned = pruneAllReceipts(db);
    // The prune wrote its pages to the write-ahead log; give them back before
    // deciding, so the disk check and a profile that stays in mode none do
    // not carry hundreds of MB of log for the session.
    if (pruned > 0) truncateWal(db);
    if (options.mode === 'compact') {
      const decision = compactionDecision(storageFacts(db), options.freeDiskBytes ?? 0, options.minBytes);
      if (decision !== 'compact') return done(decision);
      walRetained = compactProfile(db).walRetained;
      return done('compacted');
    }
    // Once a day: the email original view's images no email opened within 365 days uses (native-email-rendering D9).
    // Only their cache rows go here; main deletes the files after this pass commits.
    emailImagesExpired = expireEmailImages(db, now()).map((e) => e.relativePath);
    let facts = storageFacts(db);
    if (!needsReclaim(facts)) return done('not-needed');
    while (needsReclaim(facts) && !options.signal?.aborted) {
      const free = facts.freePages;
      facts = reclaimStep(db);
      if (facts.freePages >= free) break; // nothing moved: never loop on a file that will not shrink
      await options.pause?.();
    }
    // The steps wrote through the log; the file shrinks on disk only once it
    // is checkpointed, and a reader may keep it (walRetained says so).
    walRetained = !truncateWal(db);
    return done('reclaimed');
  } catch (error) {
    // A rewrite that failed part way may have grown the write-ahead log to the
    // size of the file; give that space back now rather than at quit.
    try {
      truncateWal(db);
    } catch {
      /* the outcome below stands */
    }
    return done(failureOutcome(error));
  }
}
