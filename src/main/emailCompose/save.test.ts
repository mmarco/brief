import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ComposeSaveQueue } from './save';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
it('waits two seconds and coalesces pending revisions behind one flight', async () => {
  let finish: ((value: boolean) => void) | undefined;
  const calls: number[] = [];
  const queue = new ComposeSaveQueue<number>(async (revision) => {
    calls.push(revision);
    if (revision === 2)
      return new Promise<boolean>((resolve) => {
        finish = resolve;
      });
    return true;
  });
  queue.schedule(2);
  await vi.advanceTimersByTimeAsync(1_999);
  expect(calls).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(calls).toEqual([2]);
  queue.schedule(3);
  queue.schedule(4);
  finish!(true);
  await queue.flush();
  expect(calls).toEqual([2, 4]);
});
it('stops pending writes after uncertainty and never retries a rejected run', async () => {
  const calls: number[] = [];
  const queue = new ComposeSaveQueue<number>(async (revision) => {
    calls.push(revision);
    throw new Error('lost response');
  });
  queue.schedule(1);
  await vi.advanceTimersByTimeAsync(2_000);
  queue.schedule(2);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(calls).toEqual([1]);
  await queue.stop();
});
