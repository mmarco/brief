/**
 * Waits until counted IPC requests stop changing for `quietMs` before a spec
 * takes its baseline. Background passes keep committing after a fixture's
 * acquisition reports done: the Contact projection runs every 1 to 5 s and,
 * when names change, announces `contacts`, which re-reads Chat labels,
 * conversations and threads. A baseline taken mid-pass counts those reads as
 * the action's own (chat-threads, left-nav-recent).
 */
import type { Page } from '@playwright/test';

export async function waitForQuietRequests(
  page: Page,
  read: () => Promise<Record<string, number>>,
  quietMs = 1500,
  timeoutMs = 20_000,
): Promise<Record<string, number>> {
  const step = 250,
    deadline = Date.now() + timeoutMs;
  let last = JSON.stringify(await read()),
    quietFor = 0;
  while (quietFor < quietMs && Date.now() < deadline) {
    await page.waitForTimeout(step);
    const now = JSON.stringify(await read());
    quietFor = now === last ? quietFor + step : 0;
    last = now;
  }
  return JSON.parse(last) as Record<string, number>;
}
