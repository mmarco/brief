/**
 * Small user-facing writes on main that do not hold the window's thread
 * (refactoring-roadmap-2026-10 D8).
 *
 * Main's connection waits up to `busy_timeout` (5 s, src/db/index.ts) for the
 * write lock, synchronously: while the backfill worker commits an import page,
 * a one-row upsert on main froze the window for hundreds of milliseconds
 * (setChatNavigation, setRecordRead). `writeWithoutHolding` runs the write in
 * an IMMEDIATE transaction under a 50 ms busy timeout; when the lock is still
 * taken it gives the event loop a turn (`setImmediate`) and tries again, for
 * at most the old five seconds in all. The write still lands on main, in one
 * transaction: a retry repeats the whole of `fn`, never part of it.
 *
 * Writes on one connection commit in the order they were asked for: a write
 * waits for the one before it, retries included. Without that queue, a write
 * that lost the lock could commit after a later one (an automatic mark-read
 * landing on top of the user's Mark unread). The 5 s bound starts at a write's
 * own turn.
 *
 * `busy_timeout` is a connection pragma. It is lowered only around each
 * attempt and restored before yielding, so every other statement main runs
 * meanwhile keeps the connection's own timeout.
 *
 * IMMEDIATE, not deferred: a deferred transaction that reads before its first
 * write fails at once with SQLITE_BUSY when another process committed in
 * between, which no retry of the write statement alone can fix.
 */
import type { Db } from './index';

/** How long one attempt may wait for the write lock while holding main's thread. */
export const WRITE_BUSY_TIMEOUT_MS = 50;
/** How long a write keeps trying in all: the connection's own busy timeout. */
export const WRITE_TOTAL_MS = 5000;

export interface WriteRetryOptions {
  now?: () => number;
  totalMs?: number;
  /** Gives the event loop a turn between attempts. */
  yieldTurn?: () => Promise<void>;
}

/** SQLITE_BUSY and its extended codes (SQLITE_BUSY_RECOVERY, SQLITE_BUSY_SNAPSHOT, …). */
export function isBusyError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code.startsWith('SQLITE_BUSY')
  );
}

const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** Each connection's queue of writes: the last one asked for, settled either way. */
const queues = new WeakMap<Db, Promise<unknown>>();

/**
 * Run `fn` (synchronous) in an IMMEDIATE transaction on `db` without holding
 * the thread for more than about 50 ms at a time, after every write asked for
 * before it on `db`. Resolves with `fn`'s result; rejects with `fn`'s own
 * error at once, or with the busy error after the total bound.
 */
export function writeWithoutHolding<T>(db: Db, fn: () => T, options: WriteRetryOptions = {}): Promise<T> {
  const turn = (queues.get(db) ?? Promise.resolve()).then(() => attemptUntilFree(db, fn, options));
  queues.set(
    db,
    turn.catch(() => undefined),
  );
  return turn;
}

async function attemptUntilFree<T>(db: Db, fn: () => T, options: WriteRetryOptions): Promise<T> {
  const now = options.now ?? (() => performance.now());
  const yieldTurn = options.yieldTurn ?? nextTurn;
  const deadline = now() + (options.totalMs ?? WRITE_TOTAL_MS);
  for (;;) {
    const own = db.pragma('busy_timeout', { simple: true }) as number;
    db.pragma(`busy_timeout = ${WRITE_BUSY_TIMEOUT_MS}`);
    try {
      return db.transaction(fn).immediate();
    } catch (error) {
      if (!isBusyError(error) || now() >= deadline) throw error;
    } finally {
      db.pragma(`busy_timeout = ${own}`);
    }
    await yieldTurn();
  }
}
