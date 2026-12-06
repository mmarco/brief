/**
 * Renderer-side navigation timings for the WS-10 measurement specs (complete-uat-ws10-navigation-recovery D8):
 * `e2e/perf-navigation.spec.ts` (fixtures) and `e2e/qa-real-perf-navigation.spec.ts` (a copy of the real profile).
 *
 * Each timing starts in the renderer when the address changes (or Next is clicked) and ends when a MutationObserver
 * sees the destination's first row, so it includes React's render but not Playwright's polling. Nothing here reads or
 * returns a row's text: only times, counts and booleans leave the page.
 */
import type { Page } from '@playwright/test';

export const ROWS = {
  inbox: '[data-testid="inbox-row"]',
  content: '[data-testid="content-list"] > li',
  people: '.contact-list__link',
  ask: '.ask-answer__text',
  /** The home page (add-inbox-priorities D12 removed Today): attached as soon as the route renders. */
  priorities: '[data-testid="priorities-page"]',
} as const;

export const SLOW_READ = /\[reader\] (\S+) took \d+ ms/;
export const SLOW_IPC = /\[ipc\] (\S+) held the main thread \d+ ms/;

/** Nearest-rank percentile over the samples (with 5 runs, p95 is the slowest). */
export function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}
export const summarize = (samples: number[]) => ({
  runs: samples.length,
  medianMs: Math.round(percentile(samples, 50)),
  p95Ms: Math.round(percentile(samples, 95)),
});

/** Time from an address change to the first destination row, measured in the renderer. */
export function timeTo(page: Page, hash: string, selector: string): Promise<number> {
  return page.evaluate(
    ({ hash, selector }) =>
      new Promise<number>((resolveTime, reject) => {
        const t0 = performance.now();
        let observer: MutationObserver | undefined;
        const timer = setTimeout(() => {
          observer?.disconnect();
          reject(new Error(`no ${selector} after ${hash}`));
        }, 30_000);
        const done = (): boolean => {
          if (!document.querySelector(selector)) return false;
          clearTimeout(timer);
          observer?.disconnect();
          resolveTime(performance.now() - t0);
          return true;
        };
        location.hash = hash;
        // A row of the page being left must not count: the hash change unmounts it before the next task.
        setTimeout(() => {
          if (done()) return;
          observer = new MutationObserver(() => void done());
          observer.observe(document.body, { subtree: true, childList: true });
        }, 0);
      }),
    { hash, selector },
  );
}

/** Time from a Next click to page 2's label with rows, measured in the renderer. */
export function timeNextPage(page: Page, rows: string): Promise<number> {
  return page.evaluate(
    (rows) =>
      new Promise<number>((resolveTime, reject) => {
        const next = document.querySelector<HTMLButtonElement>('[data-testid="page-next"]');
        if (!next || next.disabled) {
          reject(new Error('no enabled Next'));
          return;
        }
        const t0 = performance.now();
        const timer = setTimeout(() => reject(new Error('no page 2')), 30_000);
        const done = (): boolean => {
          const label = document.querySelector('[data-testid="page-label"]');
          if (label?.getAttribute('data-page') !== '2' || !document.querySelector(rows)) return false;
          clearTimeout(timer);
          observer.disconnect();
          resolveTime(performance.now() - t0);
          return true;
        };
        const observer = new MutationObserver(() => void done());
        observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
        next.click();
      }),
    rows,
  );
}

/** Watch the Inbox list for a false zero: rows vanishing or the head counting 0 conversations. */
export async function startZeroWatch(page: Page): Promise<void> {
  await page.evaluate((rows) => {
    const w = window as unknown as { __perfZero?: { minRows: number; zeroHead: boolean; stop: () => void } };
    const state = { minRows: Number.POSITIVE_INFINITY, zeroHead: false, stop: () => undefined as void };
    const check = () => {
      state.minRows = Math.min(state.minRows, document.querySelectorAll(rows).length);
      const head = document.querySelector('[data-testid="inbox-list-head"]')?.textContent ?? '';
      if (/(^|[^\d])0 conversations/.test(head)) state.zeroHead = true;
    };
    const observer = new MutationObserver(check);
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    state.stop = () => observer.disconnect();
    check();
    w.__perfZero = state;
  }, ROWS.inbox);
}
export async function stopZeroWatch(page: Page): Promise<{ minRows: number; zeroHead: boolean }> {
  return page.evaluate(() => {
    const w = window as unknown as { __perfZero: { minRows: number; zeroHead: boolean; stop: () => void } };
    w.__perfZero.stop();
    return { minRows: w.__perfZero.minRows, zeroHead: w.__perfZero.zeroHead };
  });
}

/** Count the slow-read and slow-IPC lines in main's output, by read or request name (names only). */
export function countSlowLines(line: string, slowRead: Record<string, number>, slowIpc: Record<string, number>): void {
  const read = SLOW_READ.exec(line);
  if (read) slowRead[read[1]!] = (slowRead[read[1]!] ?? 0) + 1;
  const ipc = SLOW_IPC.exec(line);
  if (ipc) slowIpc[ipc[1]!] = (slowIpc[ipc[1]!] ?? 0) + 1;
}

/** Median and p95 per row; a row with no finite sample reports runs: 0. */
export function summarizeRows(
  samples: Record<string, number[]>,
): Record<string, ReturnType<typeof summarize> | { runs: 0 }> {
  return Object.fromEntries(
    Object.entries(samples).map(([row, values]) => {
      const measured = values.filter((v) => Number.isFinite(v));
      return [row, measured.length ? summarize(measured) : { runs: 0 as const }];
    }),
  );
}
