import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from './index';
import { isBusyError, writeWithoutHolding, WRITE_BUSY_TIMEOUT_MS } from './writeRetry';
import { seedRecord } from './rag/testing';
import { createContentIpc } from '../main/ipc/content';
import { inProcessReader } from '../main/ipc/testing/reader';
import { registered } from '../main/ipc/testing/registered';

let dir: string;
let main: Db;
let worker: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-write-retry-'));
  main = open(join(dir, 'brief.db'));
  // The backfill worker's connection to the same file.
  worker = open(join(dir, 'brief.db'));
});
afterEach(() => {
  if (worker.inTransaction) worker.exec('ROLLBACK');
  worker.close();
  main.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Hold the write lock from the worker's connection, as an import page's transaction does, for `ms`. */
function holdLock(ms: number): Promise<void> {
  worker.exec('BEGIN IMMEDIATE');
  return new Promise((resolve) =>
    setTimeout(() => {
      worker.exec('COMMIT');
      resolve();
    }, ms),
  );
}

/** Count a timer's ticks on this event loop while `work` runs. */
async function ticksDuring<T>(work: Promise<T>): Promise<{ value: T; ticks: number }> {
  let ticks = 0;
  const timer = setInterval(() => ticks++, 5);
  try {
    return { value: await work, ticks };
  } finally {
    clearInterval(timer);
  }
}

// Value: protects=a small write on main waits for the worker's write lock without freezing the window (refactoring-roadmap-2026-10 D8); fails_when=the write blocks synchronously under the connection's 5 s busy timeout, gives up while the lock is still held, or leaves the connection's busy timeout lowered; why_new=the helper is new; seam=two real connections to one WAL file
it('waits out a lock another connection holds while the event loop keeps running', async () => {
  main.exec('CREATE TABLE IF NOT EXISTS t(x INTEGER)');
  const released = holdLock(500);
  const started = performance.now();
  const pending = writeWithoutHolding(main, () => main.prepare('INSERT INTO t VALUES (1)').run().changes);
  // The first attempt holds the thread for one short busy wait (about 70 ms: SQLite sleeps in steps).
  expect(performance.now() - started).toBeLessThan(WRITE_BUSY_TIMEOUT_MS * 3);
  const { value, ticks } = await ticksDuring(pending);
  await released;
  expect(value).toBe(1);
  expect(performance.now() - started).toBeGreaterThanOrEqual(490);
  expect(ticks).toBeGreaterThanOrEqual(4);
  expect(main.prepare('SELECT count(*) n FROM t').get()).toEqual({ n: 1 });
  expect(main.pragma('busy_timeout', { simple: true })).toBe(5000);
});

it('gives up with the busy error after its total bound, leaving nothing written', async () => {
  main.exec('CREATE TABLE IF NOT EXISTS t(x INTEGER)');
  worker.exec('BEGIN IMMEDIATE');
  const failed = await writeWithoutHolding(main, () => main.prepare('INSERT INTO t VALUES (1)').run(), {
    totalMs: 150,
  }).catch((error: unknown) => error);
  worker.exec('COMMIT');
  expect(isBusyError(failed)).toBe(true);
  expect(main.prepare('SELECT count(*) n FROM t').get()).toEqual({ n: 0 });
  expect(main.pragma('busy_timeout', { simple: true })).toBe(5000);
});

it("fails at once with the write's own error, and rolls the whole write back", async () => {
  main.exec('CREATE TABLE IF NOT EXISTS t(x INTEGER)');
  let attempts = 0;
  const failed = await writeWithoutHolding(main, () => {
    attempts++;
    main.prepare('INSERT INTO t VALUES (1)').run();
    throw new Error('record-missing');
  }).catch((error: unknown) => error);
  expect(failed).toEqual(new Error('record-missing'));
  expect(attempts).toBe(1);
  expect(main.prepare('SELECT count(*) n FROM t').get()).toEqual({ n: 0 });
});

// Value: protects=setRecordRead no longer holds the main thread while the worker commits (the 490 ms hold in main.log); fails_when=the handler writes synchronously under the connection's busy timeout again; why_new=the handler moved to the helper; seam=IPC registry over a file database with a second connection holding the lock
it("answers setRecordRead after the worker's lock clears, without holding the thread meanwhile", async () => {
  const record = seedRecord(main, 'gmail', 'read-me');
  const announced: string[] = [];
  const call = registered(
    createContentIpc({
      db: () => main,
      reader: () => inProcessReader(() => main),
      announceSourceChange: (id) => announced.push(id),
      filesRoot: (source) => `/tmp/brief-test/${source}`,
      reveal: () => undefined,
      summary: (s) => s,
      retry: {
        appleMail: () => undefined,
        gmail: () => undefined,
        imessage: () => undefined,
        whatsapp: () => undefined,
        slack: () => undefined,
        outlookMail: () => undefined,
      },
    }),
  );
  const released = holdLock(500);
  const started = performance.now();
  const pending = call<Promise<void>>('setRecordRead', record.id, true);
  expect(performance.now() - started).toBeLessThan(WRITE_BUSY_TIMEOUT_MS * 3);
  const { ticks } = await ticksDuring(pending);
  await released;
  expect(ticks).toBeGreaterThanOrEqual(4);
  expect(announced).toEqual([record.account_id]);
  expect(main.prepare('SELECT read FROM record_read_state WHERE record_id=?').get(record.id)).toEqual({ read: 1 });
});

// Value: protects=writes on one connection commit in the order they were asked for, so an automatic mark-read retried behind the lock never lands on top of a later Mark unread; fails_when=a later write may take the lock while an earlier one waits to retry; why_new=the Red Team reproduced the reorder across processes (1 to 2 of 20 trials); seam=writeWithoutHolding's own yieldTurn option
it('commits two overlapping writes in call order when the lock frees while the first waits', async () => {
  main.exec('CREATE TABLE IF NOT EXISTS r(id INTEGER PRIMARY KEY, read INTEGER)');
  main.exec('INSERT INTO r VALUES (1, 0)');
  const set = (read: number) => () => main.prepare('UPDATE r SET read=? WHERE id=1').run(read);
  const committed: string[] = [];
  worker.exec('BEGIN IMMEDIATE');
  // The automatic mark-read meets the lock; while it waits its turn, the worker's page commits.
  const autoRead = writeWithoutHolding(
    main,
    () => {
      set(1)();
      committed.push('auto-read');
    },
    {
      yieldTurn: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (worker.inTransaction) worker.exec('COMMIT');
        await new Promise((resolve) => setTimeout(resolve, 200));
      },
    },
  );
  // The user's Mark unread, asked for after it.
  const unread = writeWithoutHolding(main, () => {
    set(0)();
    committed.push('unread');
  });
  await Promise.all([autoRead, unread]);
  expect(committed).toEqual(['auto-read', 'unread']);
  expect(main.prepare('SELECT read FROM r WHERE id=1').get()).toEqual({ read: 0 });
});

it('a failed write does not stop the writes queued behind it', async () => {
  main.exec('CREATE TABLE IF NOT EXISTS t(x INTEGER)');
  const failed = writeWithoutHolding(main, () => {
    throw new Error('record-missing');
  });
  const next = writeWithoutHolding(main, () => main.prepare('INSERT INTO t VALUES (2)').run().changes);
  await expect(failed).rejects.toThrow('record-missing');
  await expect(next).resolves.toBe(1);
});
