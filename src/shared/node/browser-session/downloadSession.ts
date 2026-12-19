import type { Frame, Page } from 'playwright-core';

/** Pass only the page's observed data to the next file grant. The new client owns its own signal and pacing.
 * Taking an entry consumes it. Only a successful read can hand it on again. */
export function downloadSessions<T extends { origin: string }>() {
  const entries = new WeakMap<Page, { account: string; value: T; signal: AbortSignal; clear(): void }>();
  return {
    take(page: Page, account: string, origin: string | undefined): T | undefined {
      const entry = entries.get(page);
      if (!entry) return;
      entry.clear();
      if (entry.signal.aborted || entry.account !== account || entry.value.origin !== origin || page.isClosed()) return;
      if (new URL(page.url()).origin === new URL(origin).origin) return entry.value;
    },
    remember(page: Page, account: string, signal: AbortSignal, value: T): void {
      entries.get(page)?.clear();
      if (signal.aborted || page.isClosed()) return;
      const navigate = (frame: Frame) => {
        if (frame === page.mainFrame()) clear();
      };
      const clear = () => {
        page.off('framenavigated', navigate);
        page.off('close', clear);
        page.off('crash', clear);
        entries.delete(page);
      };
      entries.set(page, { account, value, signal, clear });
      page.on('framenavigated', navigate);
      page.once('close', clear);
      page.once('crash', clear);
    },
  };
}
