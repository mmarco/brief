import { it, expect, vi } from 'vitest';
import { waitForFirstPass } from './connectionFirstPass';
it('opens immediately on settlement or abort and never waits longer than 10 seconds', async () => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    const pending = new Promise<void>(() => {});
    let released = 0;
    const hold = waitForFirstPass([pending], controller.signal).then(() => released++);
    await vi.advanceTimersByTimeAsync(9999);
    expect(released).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await hold;
    expect(released).toBe(1);
    await waitForFirstPass([], controller.signal);
    await waitForFirstPass([Promise.reject(new Error('offline'))], controller.signal);
    const stopped = waitForFirstPass([pending], controller.signal);
    controller.abort();
    await stopped;
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
