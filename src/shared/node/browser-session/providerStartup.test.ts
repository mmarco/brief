import { expect, it, vi } from 'vitest';
import { providerStartup } from './providerStartup';

it('subtracts navigation time and never passes zero as an unlimited Playwright timeout', async () => {
  vi.useFakeTimers();
  try {
    const startup = providerStartup(new AbortController().signal);
    // Waiting for a provider's pacing permit must not consume the new page's window.
    await vi.advanceTimersByTimeAsync(90_000);
    const goto = vi.fn(async () => null);
    await startup.navigate({ goto }, 'https://example.test/');
    expect(goto).toHaveBeenCalledWith('https://example.test/', { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await vi.advanceTimersByTimeAsync(31_000);
    expect(startup.remaining()).toBe(44_000);
    expect(startup.remaining(10_000)).toBe(10_000);
    await vi.advanceTimersByTimeAsync(44_000);
    expect(() => startup.remaining()).toThrow('provider-startup-timeout');
  } finally {
    vi.useRealTimers();
  }
});

it('respects a shorter navigation limit and never replays an unsuccessful navigation', async () => {
  const startup = providerStartup(new AbortController().signal);
  const goto = vi.fn(async () => {
    throw new Error('offline');
  });
  await expect(startup.navigate({ goto }, 'https://example.test/', 100)).rejects.toThrow('offline');
  expect(goto).toHaveBeenCalledTimes(1);
  expect(goto).toHaveBeenCalledWith('https://example.test/', { waitUntil: 'domcontentloaded', timeout: 100 });
});

it('drops a pending read and its deadline immediately on cancellation', async () => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    const startup = providerStartup(controller.signal);
    const pending = startup.read(() => new Promise(() => {}));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('does not navigate a cancelled tab', async () => {
  const startup = providerStartup(AbortSignal.abort());
  const goto = vi.fn(async () => null);
  await expect(startup.navigate({ goto }, 'https://example.test/')).rejects.toMatchObject({ name: 'AbortError' });
  expect(goto).not.toHaveBeenCalled();
});
