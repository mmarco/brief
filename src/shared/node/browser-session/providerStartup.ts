import type { Page } from 'playwright-core';

export class ProviderStartupTimeout extends Error {
  constructor() {
    super('provider-startup-timeout');
    this.name = 'TimeoutError';
  }
}

/** One cold document and its first readiness signals share a deadline. No action is retried here. */
export function providerStartup(signal: AbortSignal) {
  // A reader may queue for its provider's pacing permit before arming the first observer.
  let deadline: number | undefined;
  function until(limit = Infinity) {
    const now = Date.now();
    deadline ??= now + 75_000;
    return Math.min(deadline, now + limit);
  }
  function remaining(limit = Infinity): number {
    signal.throwIfAborted();
    const ms = Math.min(limit, until() - Date.now());
    // Playwright treats zero as unlimited.
    if (ms <= 0) throw new ProviderStartupTimeout();
    return ms;
  }
  async function navigate(page: Pick<Page, 'goto'>, url: string, maxMs = 45_000) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: remaining(maxMs) });
    remaining();
  }
  /** For passive reads without a Playwright timeout, e.g. the body of a membership response. */
  async function read<T>(work: () => Promise<T>): Promise<T> {
    const ms = remaining();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const stopped = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ProviderStartupTimeout()), ms);
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([work(), stopped]);
    } finally {
      clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }
  return { remaining, navigate, until, read };
}
