/**
 * Main's side of profile storage maintenance (reclaim-profile-storage). The
 * policy and the SQL are src/db/profileStorage.ts; the work runs in the
 * backfill worker (`maintain-storage`). Main only decides and shows a window.
 *
 *   bootstrap ── compactAtBoot ── legacy file with enough to reclaim?
 *                                   yes ─ window ─ worker: prune + VACUUM ─ close
 *                                   no  ─ continue (the routine pass prunes later)
 *   after the window ── StorageRoutine: 60 s, after a data deletion, every 24 h
 *                                       worker: prune + incremental steps
 *
 * Nothing here may keep Brief from opening: every failure is a log line.
 * The compaction runs before the retrieval and reader workers start, because
 * the rewrite needs every other connection idle.
 */
import {
  compactionDecision,
  type StorageFacts,
  type StorageMaintenanceMode,
  type StorageMaintenanceResult,
} from '../../db/profileStorage.js';

/** Thrown out of bootstrap when quit arrived during the launch compaction: not a boot failure, nothing to report. */
export class BootInterrupted extends Error {
  constructor() {
    super('boot-interrupted');
    this.name = 'BootInterrupted';
  }
}

export type BootCompaction =
  StorageMaintenanceResult['outcome'] | 'interrupted' | 'skip-recent-failure' | 'skip-in-process';

/** A failed compaction is not tried again before this long has passed. */
export const COMPACT_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * How long the launch rewrite may take before main kills the worker and opens
 * Brief anyway: a wedged worker must never hold the window. The real profile
 * (3.5 GB) rewrote in 44 s on an SSD; this leaves room for a slow disk.
 */
export const COMPACT_DEADLINE_MS = 30 * 60 * 1000;

/** What main remembers of the last failed launch compaction (`storage-maintenance.json`). */
export interface CompactionMemory {
  failedAt: number;
  outcome: string;
}

export interface BootCompactionDeps {
  /** Facts from main's own connection. */
  facts(): StorageFacts;
  /** src/db/profileStorage.ts estimatedReclaimableBytes, on main's connection. */
  estimate(): number;
  /** Free bytes on the disk that holds the profile. */
  freeDiskBytes(): Promise<number>;
  /** A dev build's lowered threshold, else undefined. */
  minBytes(): number | undefined;
  /** The last failure, if one is remembered; `remember(null)` forgets it. */
  memory(): CompactionMemory | null;
  remember(memory: CompactionMemory | null): void;
  /** BRIEF_BACKFILL_IN_PROCESS=1: the worker is the escape hatch's problem, so no rewrite is attempted. */
  inProcess(): boolean;
  now(): number;
  /** Kill the worker running the rewrite (SQLite discards it); the request then rejects. */
  abandon(): Promise<void>;
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
  maintain(options: {
    mode: StorageMaintenanceMode;
    freeDiskBytes?: number;
    minBytes?: number;
  }): Promise<StorageMaintenanceResult>;
  /** Open the updating window; the handle closes it. */
  showWindow(): { close(): void };
  /** True once Brief has begun to quit. */
  quitting(): boolean;
  log(line: string): void;
}

const mb = (bytes: number): string => `${Math.round(bytes / (1024 * 1024))}MB`;
const FAILURES: ReadonlySet<string> = new Set(['disk-space', 'busy', 'failed']);

/** Read the remembered failure from its JSON file; anything unreadable or malformed is no memory. */
export function readCompactionMemory(text: string | null): CompactionMemory | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object') return null;
    const { failedAt, outcome } = parsed as { failedAt?: unknown; outcome?: unknown };
    if (typeof failedAt !== 'number' || !Number.isFinite(failedAt) || typeof outcome !== 'string') return null;
    return { failedAt, outcome };
  } catch {
    return null;
  }
}

/**
 * The launch step. Shows the window only when a rewrite is expected, always
 * closes it, and returns how it ended. `interrupted` means Brief is quitting
 * (the worker was killed mid-rewrite, which SQLite undoes): the caller must
 * not go on to open the main window.
 */
export async function compactAtBoot(deps: BootCompactionDeps): Promise<BootCompaction> {
  let facts: StorageFacts;
  let estimate: number;
  try {
    facts = deps.facts();
    if (facts.mode === 'incremental') {
      deps.remember(null);
      return 'not-needed';
    }
    estimate = deps.estimate();
  } catch {
    deps.log('[storage] compaction failed reading-facts');
    return 'failed';
  }
  if (deps.inProcess()) {
    deps.log('[storage] compaction skip-in-process');
    return 'skip-in-process';
  }
  // A rewrite that failed is not retried at every launch: a deterministic
  // failure would otherwise cost minutes behind the window each time.
  const memory = deps.memory();
  const age = memory === null ? Number.POSITIVE_INFINITY : deps.now() - memory.failedAt;
  // A failure stamped by a clock that was ahead reads as negative age: expired, never a lockout.
  if (memory !== null && age >= 0 && age < COMPACT_RETRY_MS) {
    deps.log(`[storage] compaction skip-recent-failure last=${memory.outcome}`);
    return 'skip-recent-failure';
  }
  const minBytes = deps.minBytes();
  let freeDiskBytes: number;
  try {
    freeDiskBytes = await deps.freeDiskBytes();
  } catch {
    deps.log('[storage] compaction failed reading-disk');
    return 'failed';
  }
  if (deps.quitting()) return 'interrupted'; // quit landed during the disk read: no window, no worker
  // The worker's own rule, applied to the estimate before the window opens,
  // so it never opens for a rewrite too small to matter or too big for the disk.
  const decision = compactionDecision({ ...facts, freeBytes: estimate }, freeDiskBytes, minBytes);
  if (decision === 'skip-disk')
    deps.log(`[storage] compaction skip-disk size=${mb(facts.bytes)} free-disk=${mb(freeDiskBytes)}`);
  if (decision !== 'compact') {
    deps.remember(null);
    return decision;
  }
  const window = deps.showWindow();
  const setTimer = deps.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let timedOut = false;
  const watchdog = setTimer(() => {
    timedOut = true;
    void deps.abandon();
  }, COMPACT_DEADLINE_MS);
  try {
    const result = await deps.maintain({
      mode: 'compact',
      freeDiskBytes,
      ...(minBytes !== undefined ? { minBytes } : {}),
    });
    deps.log(
      result.outcome === 'compacted'
        ? `[storage] compaction done before=${mb(result.before.bytes)} after=${mb(result.after.bytes)} receipts=${result.pruned} ms=${result.durationMs}${result.walRetained ? ' wal-retained' : ''}`
        : `[storage] compaction ${result.outcome} size=${mb(result.after.bytes)} receipts=${result.pruned} ms=${result.durationMs}`,
    );
    if (deps.quitting()) return 'interrupted';
    if (FAILURES.has(result.outcome)) deps.remember({ failedAt: deps.now(), outcome: result.outcome });
    else deps.remember(null);
    return result.outcome;
  } catch {
    // The request was rejected: the worker could not open the file, exited,
    // or was killed by quit. The worker reports its own failures as outcomes.
    if (deps.quitting()) return 'interrupted';
    const outcome = timedOut ? 'timed-out' : 'request-failed';
    deps.log(`[storage] compaction failed ${outcome}`);
    deps.remember({ failedAt: deps.now(), outcome });
    return 'failed';
  } finally {
    clearTimer(watchdog);
    window.close();
  }
}

/**
 * `BRIEF_STORAGE_COMPACT_MIN_BYTES`: a dev build's lowered compaction
 * threshold, so an end-to-end spec need not build 256 MB of free pages. A
 * packaged build ignores it; it is not a product setting.
 */
export function compactMinBytesOverride(env: NodeJS.ProcessEnv, isDev: boolean): number | undefined {
  if (!isDev) return undefined;
  const raw = env.BRIEF_STORAGE_COMPACT_MIN_BYTES;
  if (raw === undefined || !/^[1-9]\d{0,12}$/.test(raw)) return undefined;
  return Number(raw);
}

export const ROUTINE_FIRST_DELAY_MS = 60_000;
export const ROUTINE_INTERVAL_MS = 24 * 60 * 60 * 1000;
/**
 * A deletion's records go at once, but its search index rows go later, in
 * the retrieval worker, once retention has settled the account; a second
 * pass this long after the deletion returns that space too.
 */
export const ROUTINE_FOLLOWUP_MS = 10 * 60 * 1000;

export interface StorageRoutineDeps {
  maintain(options: { mode: StorageMaintenanceMode }): Promise<StorageMaintenanceResult>;
  log(line: string): void;
  /** After each pass: main's own cleanup of what the pass released (the email original view's expired image files). */
  afterPass?(result: StorageMaintenanceResult): void;
  setTimer?(run: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
}

export interface StorageRoutine {
  /** Begin: one pass after ROUTINE_FIRST_DELAY_MS, then one every ROUTINE_INTERVAL_MS. Idempotent. */
  start(): void;
  /** Stop the timers (quit, suspend). A pass already running finishes in the worker. */
  stop(): void;
  /** A source account's data was deleted: return its space now. */
  afterDeletion(): void;
}

/** Routine reclaim: prune and return free pages in the background, one pass at a time. */
export function createStorageRoutine(deps: StorageRoutineDeps): StorageRoutine {
  const setTimer =
    deps.setTimer ??
    ((run, ms) => {
      const t = setTimeout(run, ms);
      t.unref();
      return t;
    });
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let timer: unknown = null;
  let followUp: unknown = null;
  let started = false;
  let running = false;
  let again = false; // a deletion arrived during a pass: run once more when it ends
  const pass = (): void => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    // Dispatched inside the promise chain: a synchronous throw from forking
    // the worker must land in the rejection handler, or `running` stays true
    // and the routine is wedged for the session.
    void Promise.resolve()
      .then(() => deps.maintain({ mode: 'routine' }))
      .then(
        (result) => {
          try {
            deps.afterPass?.(result);
          } catch {
            deps.log('[storage] routine cleanup failed');
          }
          if (result.outcome === 'reclaimed' || result.pruned > 0)
            deps.log(
              `[storage] routine ${result.outcome} before=${mb(result.before.bytes)} after=${mb(result.after.bytes)} receipts=${result.pruned} ms=${result.durationMs}`,
            );
          else if (result.outcome !== 'not-needed') deps.log(`[storage] routine ${result.outcome}`);
        },
        () => {
          deps.log('[storage] routine failed request-failed');
        },
      )
      .finally(() => {
        running = false;
        if (again && started) {
          again = false;
          pass();
        }
      });
  };
  const schedule = (ms: number): void => {
    timer = setTimer(() => {
      if (!started) return;
      pass();
      schedule(ROUTINE_INTERVAL_MS);
    }, ms);
  };
  return {
    start() {
      if (started) return;
      started = true;
      schedule(ROUTINE_FIRST_DELAY_MS);
    },
    stop() {
      started = false;
      again = false;
      if (timer !== null) clearTimer(timer);
      timer = null;
      if (followUp !== null) clearTimer(followUp);
      followUp = null;
    },
    afterDeletion() {
      if (!started) return;
      pass();
      if (followUp !== null) clearTimer(followUp);
      followUp = setTimer(() => {
        followUp = null;
        if (started) pass();
      }, ROUTINE_FOLLOWUP_MS);
    },
  };
}
