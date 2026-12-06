/**
 * ReaderClient (move-list-reads-off-main; refactoring-roadmap-2026-10 D5):
 * lazy fork, replies, crash, and the scheduling of the `ipc-boundary` delta
 * ("Window reads are scheduled fairly"), over an injected fork.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, openReadOnly } from '../../db/index';
import { ReaderClient } from './reader-client';
import type { ForkOptions, WorkerHandle } from './utility-client';
import { answerRead, type ReaderReply, type ReaderRequest } from './reader-protocol';
import { COUNT_AGING_MS } from './readerQueue';

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

class FakeReader implements WorkerHandle {
  readonly sent: ReaderRequest[] = [];
  killed = false;
  private onMessage: ((m: unknown) => void) | undefined;
  private onExit: ((c: number) => void) | undefined;
  constructor(
    readonly options: ForkOptions,
    private readonly answer?: (msg: ReaderRequest) => ReaderReply,
  ) {}
  postMessage(msg: unknown): void {
    this.sent.push(msg as ReaderRequest);
    if (this.answer) {
      const reply = this.answer(msg as ReaderRequest);
      queueMicrotask(() => this.reply(reply));
    }
  }
  on(event: 'message' | 'exit', cb: (arg: never) => void): void {
    if (event === 'message') this.onMessage = cb as (m: unknown) => void;
    else this.onExit = cb as (c: number) => void;
  }
  kill(): boolean {
    this.killed = true;
    this.onExit?.(0);
    return true;
  }
  reply(msg: ReaderReply): void {
    this.onMessage?.(msg);
  }
  /** Answer the read the worker is on (the newest it was sent). */
  answerLast(value: unknown): void {
    this.reply({ id: this.sent.at(-1)!.id, type: 'result', value });
  }
  exit(code: number): void {
    this.onExit?.(code);
  }
}
function client(deadlineMs = 30_000, answer?: (msg: ReaderRequest) => ReaderReply) {
  const workers: FakeReader[] = [];
  const reader = new ReaderClient('/out/reader-worker.js', '/profile/brief.db', deadlineMs, (_path, options) => {
    const w = new FakeReader(options, answer);
    workers.push(w);
    return w;
  });
  return { reader, workers };
}
/** One turn: an idle reader is sent its next read on the next timer turn, so reads asked together can share. */
const turn = (): Promise<void> => new Promise((done) => setTimeout(done, 1));

it('forks on the first read, names the profile in the environment, and resolves the reply', async () => {
  const { reader, workers } = client();
  expect(workers).toHaveLength(0);
  const pending = reader.read('getContact', 'c1');
  await turn();
  expect(workers).toHaveLength(1);
  expect(workers[0]!.options.env?.BRIEF_READER_DB).toBe('/profile/brief.db');
  const sent = workers[0]!.sent[0]!;
  expect(sent).toMatchObject({ type: 'read', name: 'getContact', args: ['c1'] });
  workers[0]!.reply({ id: sent.id, type: 'result', value: null });
  await expect(pending).resolves.toBeNull();
  const error = reader.read('getContact', 'c2');
  await turn();
  workers[0]!.reply({ id: workers[0]!.sent[1]!.id, type: 'error', code: 'invalid-contact-cursor' });
  await expect(error).rejects.toThrow('invalid-contact-cursor');
  expect(workers).toHaveLength(1);
});

it('sends one read at a time: the next goes when the worker answers', async () => {
  const { reader, workers } = client();
  const a = reader.read('getContact', 'a');
  const b = reader.read('getContact', 'b');
  await turn();
  expect(workers[0]!.sent.map((m) => m.args)).toEqual([['a']]);
  workers[0]!.answerLast('A');
  await expect(a).resolves.toBe('A');
  await turn();
  expect(workers[0]!.sent.map((m) => m.args)).toEqual([['a'], ['b']]);
  workers[0]!.answerLast('B');
  await expect(b).resolves.toBe('B');
});

// Value: protects=gate-dev-switches-at-build-time (spec: "Name that a worker process needs"); fails_when=a value
// inherited from the launch environment wins over the database path that main gives its reader.
it('gives the reader the profile database even when the launch environment names another', async () => {
  vi.stubEnv('BRIEF_READER_DB', '/other.db');
  try {
    const { reader, workers } = client();
    const pending = reader.read('getContact', 'c1');
    await turn();
    expect(workers[0]!.options.env?.BRIEF_READER_DB).toBe('/profile/brief.db');
    workers[0]!.reply({ id: workers[0]!.sent[0]!.id, type: 'result', value: null });
    await pending;
  } finally {
    vi.unstubAllEnvs();
  }
});

it('a reader exit rejects the read it was answering, and the next read forks again', async () => {
  const { reader, workers } = client();
  const pending = reader.read('inspectionSummaries');
  await turn();
  workers[0]!.exit(1);
  await expect(pending).rejects.toThrow();
  const next = reader.read('inspectionSummaries');
  await turn();
  expect(workers).toHaveLength(2);
  workers[1]!.answerLast([]);
  await expect(next).resolves.toEqual([]);
});

// Value: protects=a reader that crashes fails the reads waiting behind it instead of forking once per queued read; fails_when=finish() dispatches the queue to a fresh fork after a worker exit; why_new=the exit test has one read; seam=none
it('a reader exit also fails the reads queued behind it, and only the next read forks again', async () => {
  const { reader, workers } = client();
  const answering = reader.read('getContact', 'a');
  await turn();
  const queued = [reader.read('getContact', 'b'), reader.read('inspectionSummaries')];
  workers[0]!.exit(1);
  await expect(answering).rejects.toThrow('reader worker exited');
  for (const read of queued) await expect(read).rejects.toThrow('reader worker exited');
  await turn();
  expect(workers).toHaveLength(1);
  // An error the worker answers with is not a crash: the queue goes on.
  const failing = reader.read('getContact', 'c');
  const after = reader.read('getContact', 'd');
  await turn();
  expect(workers).toHaveLength(2);
  workers[1]!.reply({ id: workers[1]!.sent[0]!.id, type: 'error', code: 'invalid-contact' });
  await expect(failing).rejects.toThrow('invalid-contact');
  await turn();
  workers[1]!.answerLast('D');
  await expect(after).resolves.toBe('D');
});

// Scenario: Two views ask for the same counts.
it('identical reads asked together share one read and one answer; other arguments are their own read', async () => {
  const { reader, workers } = client();
  const sidebar = reader.read('inboxAccountCounts', { unread: true });
  const inbox = reader.read('inboxAccountCounts', { unread: true });
  const eligible = reader.read('inboxAccountCounts');
  expect(inbox).toBe(sidebar);
  await turn();
  expect(workers[0]!.sent).toHaveLength(1);
  workers[0]!.answerLast([{ source: 'gmail', accountId: 'G', count: 3 }]);
  await expect(Promise.all([sidebar, inbox])).resolves.toEqual([
    [{ source: 'gmail', accountId: 'G', count: 3 }],
    [{ source: 'gmail', accountId: 'G', count: 3 }],
  ]);
  await turn();
  expect(workers[0]!.sent.map((m) => m.args)).toEqual([[{ unread: true }], []]);
  workers[0]!.answerLast([]);
  await expect(eligible).resolves.toEqual([]);
});

it('a read already sent is not joined: a later identical read gets its own answer', async () => {
  const { reader, workers } = client();
  const first = reader.read('inspectionSummaries');
  await turn();
  const second = reader.read('inspectionSummaries');
  expect(second).not.toBe(first);
  workers[0]!.answerLast(['before']);
  await expect(first).resolves.toEqual(['before']);
  await turn();
  expect(workers[0]!.sent).toHaveLength(2);
  workers[0]!.answerLast(['after']);
  await expect(second).resolves.toEqual(['after']);
});

// Scenario: A page behind a count.
it('a page asked after a queued count is answered first, and the count after it', async () => {
  const { reader, workers } = client();
  const busy = reader.read('getContact', 'c1');
  await turn();
  const order: string[] = [];
  const count = reader.read('inboxAttentionCounts', {}).then(() => order.push('count'));
  const page = reader.read('listInboxSource', { source: 'gmail', limit: 50 }).then(() => order.push('page'));
  workers[0]!.answerLast(null);
  await busy;
  await turn();
  expect(workers[0]!.sent.map((m) => m.name)).toEqual(['getContact', 'listInboxSource']);
  workers[0]!.answerLast({ rows: [], nextCursor: null, generation: 'g' });
  await page;
  await turn();
  expect(workers[0]!.sent.map((m) => m.name)).toEqual(['getContact', 'listInboxSource', 'inboxAttentionCounts']);
  workers[0]!.answerLast({ attention: 0, muted: 0 });
  await count;
  expect(order).toEqual(['page', 'count']);
});

it('a count that has waited 2 s goes before pages asked after it', async () => {
  vi.useFakeTimers();
  const { reader, workers } = client();
  const busy = reader.read('getContact', 'slow');
  await vi.advanceTimersByTimeAsync(0);
  const count = reader.read('inspectionSummaries');
  await vi.advanceTimersByTimeAsync(COUNT_AGING_MS);
  const page = reader.read('getContact', 'later');
  workers[0]!.answerLast(null);
  await busy;
  await vi.advanceTimersByTimeAsync(0);
  expect(workers[0]!.sent.map((m) => m.name)).toEqual(['getContact', 'inspectionSummaries']);
  workers[0]!.answerLast([]);
  await count;
  await vi.advanceTimersByTimeAsync(0);
  expect(workers[0]!.sent.at(-1)).toMatchObject({ name: 'getContact', args: ['later'] });
  workers[0]!.answerLast(null);
  await page;
});

// Scenario: One slow read.
it('a read past its own deadline fails alone; the reader keeps answering the others', async () => {
  vi.useFakeTimers();
  const { reader, workers } = client(1_000);
  // A count asked first keeps losing its turn to pages: its own deadline passes while the worker answers.
  const busy = reader.read('getContact', 'p0');
  await vi.advanceTimersByTimeAsync(0);
  const count = reader.read('contactSourceCounts', 'c1');
  const countFailed = expect(count).rejects.toThrow('reader-timeout');
  for (let i = 1; i <= 3; i++) {
    await vi.advanceTimersByTimeAsync(400);
    void reader.read('getContact', `p${i}`);
    workers[0]!.answerLast(null);
    await vi.advanceTimersByTimeAsync(0);
  }
  await countFailed;
  await busy;
  expect(workers).toHaveLength(1);
  expect(workers[0]!.killed).toBe(false);
  expect(workers[0]!.sent.map((m) => m.name)).not.toContain('contactSourceCounts');
});

it('a read past its own deadline while the worker is on it fails alone; the worker answers late and goes on', async () => {
  vi.useFakeTimers();
  const { reader, workers } = client(1_000);
  const first = reader.read('getContact', 'a');
  await vi.advanceTimersByTimeAsync(0);
  const second = reader.read('getContact', 'b');
  await vi.advanceTimersByTimeAsync(600);
  const third = reader.read('getContact', 'c');
  workers[0]!.answerLast('A');
  await expect(first).resolves.toBe('A');
  await vi.advanceTimersByTimeAsync(0);
  expect(workers[0]!.sent.at(-1)).toMatchObject({ args: ['b'] });
  // `b` was asked at 0 and sent at 600: its own deadline passes at 1,000, before the worker's (1,600).
  const secondFailed = expect(second).rejects.toThrow('reader-timeout');
  await vi.advanceTimersByTimeAsync(400);
  await secondFailed;
  expect(workers[0]!.killed).toBe(false);
  workers[0]!.answerLast('late B');
  await vi.advanceTimersByTimeAsync(0);
  expect(workers[0]!.sent.at(-1)).toMatchObject({ args: ['c'] });
  workers[0]!.answerLast('C');
  await expect(third).resolves.toBe('C');
  expect(workers).toHaveLength(1);
});

// Scenario: An unresponsive reader.
it('a reader that answers nothing within the deadline is ended, every waiting read fails, and the next read forks again', async () => {
  vi.useFakeTimers();
  const { reader, workers } = client(1_000);
  const slow = reader.read('getContactComposition', 'c1');
  const other = reader.read('getContact', 'c1');
  const settled = Promise.allSettled([slow, other]);
  await vi.advanceTimersByTimeAsync(1_000);
  const [a, b] = await settled;
  expect([a.status, b.status]).toEqual(['rejected', 'rejected']);
  expect((a as PromiseRejectedResult).reason.message).toBe('reader-timeout');
  expect((b as PromiseRejectedResult).reason.message).toBe('reader-timeout');
  expect(workers[0]!.killed).toBe(true);
  const next = reader.read('getContact', 'c1');
  await vi.advanceTimersByTimeAsync(0);
  expect(workers).toHaveLength(2);
  workers[1]!.answerLast('fresh');
  await expect(next).resolves.toBe('fresh');
});

// Value: protects=a wedged reader is ended at the deadline even when the system clock steps back meanwhile; fails_when=liveness re-checks the wall clock and re-arms for the size of the step, so every window read times out until it passes; why_new=no test moves the system clock; seam=none
it('a silent reader is ended at the deadline even if the system clock steps back meanwhile', async () => {
  vi.useFakeTimers();
  const { reader, workers } = client(1_000);
  const stuck = reader.read('getContact', 'c1');
  const failed = expect(stuck).rejects.toThrow('reader-timeout');
  await vi.advanceTimersByTimeAsync(0);
  vi.setSystemTime(Date.now() - 3_600_000);
  await vi.advanceTimersByTimeAsync(1_000);
  await failed;
  expect(workers[0]!.killed).toBe(true);
});

it('a worker that keeps answering is never ended, however long the queue', async () => {
  vi.useFakeTimers();
  const { reader, workers } = client(1_000);
  const reads = Array.from({ length: 5 }, (_, i) => reader.read('getContact', `c${i}`));
  for (let i = 0; i < 5; i++) {
    await vi.advanceTimersByTimeAsync(150);
    workers[0]!.answerLast(i);
  }
  await expect(Promise.all(reads)).resolves.toEqual([0, 1, 2, 3, 4]);
  expect(workers[0]!.killed).toBe(false);
  expect(workers).toHaveLength(1);
});

it('the slow-read log names each read once: a shared read is logged once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-reader-client-'));
  dirs.push(dir);
  const path = join(dir, 'brief.db');
  open(path).close();
  const db = openReadOnly(path);
  const lines: string[] = [];
  let clock = 0;
  // Every read "takes" 150 ms, past SLOW_READ_MS.
  const guard = { now: () => (clock += 150), log: (line: string) => lines.push(line) };
  const { reader } = client(30_000, (msg) => answerRead(db, msg, guard));
  try {
    await Promise.all([
      reader.read('inspectionSummaries'),
      reader.read('inspectionSummaries'),
      reader.read('inboxAccountCounts'),
    ]);
  } finally {
    db.close();
  }
  expect(lines).toEqual(['[reader] inspectionSummaries took 150 ms', '[reader] inboxAccountCounts took 150 ms']);
});

it('refuses reads after stop, and fails the ones still queued', async () => {
  const { reader, workers } = client();
  void reader.read('getContact', 'c1').catch(() => undefined);
  await turn();
  const queued = reader.read('getContact', 'c2');
  await reader.stop();
  expect(workers[0]!.killed).toBe(true);
  await expect(queued).rejects.toThrow('reader-closed');
  await expect(reader.read('getContact', 'c1')).rejects.toThrow('reader-closed');
});

// Value: protects=a worker that cannot be forked fails the reads waiting for it, without one fork attempt per queued read, and a later read forks again; fails_when=dispatch lets the fork error escape or retries the fork per queued read; why_new=no test forks a failing worker; seam=none
it('a worker that cannot be forked fails the reads waiting for it, and a later read forks again', async () => {
  const workers: FakeReader[] = [];
  let forks = 0;
  const reader = new ReaderClient('/out/reader-worker.js', '/profile/brief.db', 30_000, (_path, options) => {
    forks += 1;
    if (forks === 1) throw new Error('spawn-failed');
    const w = new FakeReader(options);
    workers.push(w);
    return w;
  });
  const first = reader.read('getContact', 'a');
  const second = reader.read('getContact', 'b');
  await expect(first).rejects.toThrow('spawn-failed');
  await expect(second).rejects.toThrow('spawn-failed');
  expect(forks).toBe(1);
  const later = reader.read('getContact', 'c');
  await turn();
  expect(workers).toHaveLength(1);
  workers[0]!.answerLast('C');
  await expect(later).resolves.toBe('C');
});

// Value: protects=a read that joins a queued twin keeps its own 30 s deadline; fails_when=the joiner inherits the twin's older timer and fails early; why_new=coalescing tests settle twins at once; seam=none
it('a read that joins a queued twin gets its own deadline, counted from when it joined', async () => {
  vi.useFakeTimers();
  const { reader, workers } = client(1_000);
  const busy = reader.read('getContact', 'p0');
  await vi.advanceTimersByTimeAsync(0);
  const first = reader.read('inspectionSummaries');
  await vi.advanceTimersByTimeAsync(900);
  // A page asked now goes before the count, which stays queued.
  const page = reader.read('getContact', 'p1');
  workers[0]!.answerLast(null);
  await busy;
  await vi.advanceTimersByTimeAsync(0);
  expect(workers[0]!.sent.at(-1)).toMatchObject({ args: ['p1'] });
  const joined = reader.read('inspectionSummaries');
  expect(joined).toBe(first);
  // Past the first caller's deadline (1,000 ms), within the joiner's (1,900 ms).
  await vi.advanceTimersByTimeAsync(500);
  workers[0]!.answerLast(null);
  await page;
  await vi.advanceTimersByTimeAsync(0);
  expect(workers[0]!.sent.at(-1)).toMatchObject({ name: 'inspectionSummaries' });
  workers[0]!.answerLast(['fresh']);
  await expect(joined).resolves.toEqual(['fresh']);
});
