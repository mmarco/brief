import { expect, it, vi } from 'vitest';
import { MediaScheduler } from './media-scheduler';
const tick = () => new Promise((resolve) => setImmediate(resolve));
it('deduplicates current leases and lets a remaining detail finish', async () => {
  const scheduler = new MediaScheduler<string>();
  let finish!: (value: string) => void;
  const run = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  const a = scheduler.acquire('file/page', 'a', run),
    b = scheduler.acquire('file/page', 'b', run);
  const cancelled = expect(a).rejects.toThrow('preview-cancelled');
  await scheduler.release('a');
  await cancelled;
  expect(run).toHaveBeenCalledTimes(1);
  finish('ready');
  expect(await b).toBe('ready');
  await scheduler.stop();
});
it('waits for actual exit/cleanup before starting a successor and fences a late result', async () => {
  const scheduler = new MediaScheduler<string>();
  let finish!: () => void;
  let aborted = false;
  const a = scheduler.acquire(
    'same',
    'a',
    (signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          aborted = true;
        });
        finish = () => resolve('stale');
      }),
  );
  const refusal = expect(a).rejects.toThrow('preview-cancelled');
  const release = scheduler.release('a');
  const next = vi.fn(async () => 'current');
  const b = scheduler.acquire('same', 'b', next);
  expect(aborted).toBe(true);
  expect(next).not.toHaveBeenCalled();
  finish();
  await release;
  await refusal;
  expect(await b).toBe('current');
  expect(next).toHaveBeenCalledTimes(1);
  await scheduler.stop();
});
it('bounds distinct queued work and removes unleased queued work without running it', async () => {
  const scheduler = new MediaScheduler<string>();
  let finish!: (value: string) => void;
  const active = scheduler.acquire(
    'active',
    'active',
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const run = vi.fn(async () => 'queued');
  const queued = Array.from({ length: 8 }, (_, i) => scheduler.acquire('queued' + i, 'q' + i, run));
  await expect(scheduler.acquire('overflow', 'overflow', run)).rejects.toThrow('preview-queue-limit');
  const cancel = expect(queued[0]).rejects.toThrow('preview-cancelled');
  await scheduler.release('q0');
  await cancel;
  expect(scheduler.pending).toBe(7);
  finish('done');
  expect(await active).toBe('done');
  await Promise.all(queued.slice(1));
  await tick();
  expect(run).toHaveBeenCalledTimes(7);
  await scheduler.stop();
});
it('retires a synchronous runner failure and continues with queued work', async () => {
  const scheduler = new MediaScheduler<string>();
  await expect(
    scheduler.acquire('broken', 'a', () => {
      throw Error('broken');
    }),
  ).rejects.toThrow('broken');
  expect(await scheduler.acquire('next', 'b', async () => 'ready')).toBe('ready');
  await scheduler.stop();
});
it('runs a reader selection before queued conversation thumbnails and frees a cancelled thumbnail slot (D106)', async () => {
  const scheduler = new MediaScheduler<string>();
  let finish!: (value: string) => void;
  const order: string[] = [];
  const active = scheduler.acquire(
    'active',
    'active',
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const thumb = (n: number) =>
    scheduler.acquire(
      'thumb' + n,
      't' + n,
      async () => {
        order.push('thumb' + n);
        return 'thumb';
      },
      'low',
    );
  // Thumbnails wait in their own, larger queue: more than the reader's 8 fit.
  const thumbs = Array.from({ length: 12 }, (_, n) => thumb(n));
  const detail = scheduler.acquire('detail', 'd', async () => {
    order.push('detail');
    return 'detail';
  });
  const cancelled = expect(thumbs[0]).rejects.toThrow('preview-cancelled');
  await scheduler.release('t0');
  await cancelled;
  expect(scheduler.pending).toBe(12);
  finish('done');
  await active;
  await detail;
  await Promise.all(thumbs.slice(1));
  await tick();
  expect(order[0]).toBe('detail');
  expect(order).toHaveLength(12);
  expect(order).not.toContain('thumb0');
  await scheduler.stop();
});
