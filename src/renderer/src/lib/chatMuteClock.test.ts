import { afterEach, expect, it, vi } from 'vitest';
import { ChatMuteClock } from './chatMuteClock';
import { chatMuted } from '../../../shared/web/chat';
afterEach(() => vi.useRealTimers());
it('expires finite mute without touching permanent/unknown state, resumes after sleep and cleans timers', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  const changed = vi.fn(),
    clock = new ChatMuteClock((now) => (now < 2000 ? 2000 : null), changed);
  expect(chatMuted({ state: 'until', until: 2000 }, 1000)).toBe(true);
  expect(chatMuted({ state: 'permanent' }, 3000)).toBe(true);
  expect(chatMuted({ state: 'unknown' }, 1000)).toBe(false);
  clock.schedule();
  await vi.advanceTimersByTimeAsync(1000);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(chatMuted({ state: 'until', until: 2000 }, Date.now())).toBe(false);
  vi.setSystemTime(5000);
  clock.resume();
  expect(changed).toHaveBeenCalledTimes(2);
  clock.stop();
  clock.resume();
  expect(changed).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});
