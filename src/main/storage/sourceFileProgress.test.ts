import { it, expect } from 'vitest';
import { watchSourceFileProgress } from './sourceFileProgress';
import { withRunActivity } from '../../shared/node/runActivity';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { limitSourceFileStream } from '../../shared/node/limitSourceFileStream';

it('stops a native stream before a chunk reaches the automatic byte limit', async () => {
  const chunks: string[] = [];
  const copy = pipeline(
    Readable.from(['abc', 'de']),
    limitSourceFileStream(5),
    new Writable({
      write: (chunk, _encoding, callback) => {
        chunks.push(chunk.toString());
        callback();
      },
    }),
  );
  await expect(copy).rejects.toMatchObject({ code: 'attachment-auto-size-limit' });
  expect(chunks).toEqual(['abc']);
});

/** Drives polls by hand: no real timer, no real filesystem. */
function harness(size: () => number | NodeJS.ErrnoException) {
  let poll: (() => void) | null = null;
  let stopped = false;
  let now = 0;
  const abort = new AbortController();
  const stop = watchSourceFileProgress('/transfer.tmp', abort, {
    idleMs: 50,
    pollMs: 5,
    now: () => now,
    stat: async () => {
      const value = size();
      if (typeof value === 'number') return { size: value };
      throw value;
    },
    every: (fn) => {
      poll = fn;
      return () => {
        stopped = true;
      };
    },
  });
  return {
    abort,
    setNow: (value: number) => {
      now = value;
    },
    /** One poll, settled: stat's promise, its handler and the finally. */
    tick: async () => {
      poll?.();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    },
    stop: () => {
      stop();
      return stopped;
    },
  };
}
const missing = (): NodeJS.ErrnoException => Object.assign(new Error('missing'), { code: 'ENOENT' });

it('resets the idle deadline on byte growth and aborts only after no progress', async () => {
  let size = 1;
  const h = harness(() => size);
  await h.tick();
  h.setNow(40);
  size = 2;
  await h.tick();
  h.setNow(80);
  await h.tick();
  expect(h.abort.signal.aborted).toBe(false);
  h.setNow(100);
  await h.tick();
  expect(h.abort.signal.reason).toMatchObject({ code: 'download-stalled' });
  expect(h.stop()).toBe(true);
});

it('aborts a transfer that never creates its file only after the idle deadline', async () => {
  const h = harness(missing);
  await h.tick();
  expect(h.abort.signal.aborted).toBe(false);
  h.setNow(60);
  await h.tick();
  expect(h.abort.signal.reason).toMatchObject({ code: 'download-stalled' });
});

it('aborts at once when progress cannot be read for a reason other than a missing file', async () => {
  const h = harness(() => Object.assign(new Error('not a directory'), { code: 'ENOTDIR' }));
  await h.tick();
  expect(h.abort.signal.reason).toMatchObject({ code: 'download-progress-unavailable' });
});

// Value: protects=a transfer inside its own idle budget keeps its source run alive even when nothing is written until the end (a WhatsApp page download), and stops doing so once the budget is spent; fails_when=activity is reported only on growth, so the 10-minute run deadline ends a 10-30 minute WhatsApp download and requeues it forever; why_new=R5 adversarial review P1; seam=none (the watcher's existing now/stat/every options)
it('a transfer counts as its source run moving on every poll inside its idle budget, not after (D9)', async () => {
  let notes = 0;
  let size = 0;
  const h = withRunActivity(
    () => notes++,
    () => harness(() => size),
  );
  // Nothing written yet (a helper that writes its file only at the end): still moving.
  await h.tick();
  h.setNow(30);
  await h.tick();
  expect(notes).toBe(2);
  size = 10;
  h.setNow(45);
  await h.tick();
  expect(notes).toBe(3);
  // Past the idle budget with no growth: no report, and the transfer is ended.
  h.setNow(100);
  await h.tick();
  expect(notes).toBe(3);
  expect(h.abort.signal.reason).toMatchObject({ code: 'download-stalled' });
  h.stop();
});
