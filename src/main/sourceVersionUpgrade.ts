/**
 * Main's schedule for the bounded upgrade of existing data (retain-deleted-source-records, plan section 8; design
 * Decision 6). Launch starts it after the deletions a previous launch accepted have resumed, and never waits for it:
 * main asks the existing backfill worker for one page at a time (`backfill-source-versions`, at most 50 items in one
 * transaction on the worker's own connection) and pauses between pages, so imports, purges and every other request
 * interleave. Progress is durable in the profile, so a quit simply stops between pages and the next launch resumes.
 * No corpus scan runs on main or in the startup migration, and nothing here reaches a source.
 */
import type { SourceVersionBackfillStatus } from '../shared/web/sourceLifecycle.js';
import type { SourceVersionBackfillPage } from './workers/backfill-protocol.js';

export interface SourceVersionUpgradePorts {
  /** One page, on the worker (or in process under BRIEF_BACKFILL_IN_PROCESS). */
  runPage(): Promise<SourceVersionBackfillPage>;
  /** Yield between pages. */
  pause(): Promise<void>;
}

/** The pause between pages: long enough for a waiting import page or purge request to go first. */
export const UPGRADE_PAGE_PAUSE_MS = 25;

export const pauseBetweenPages = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, UPGRADE_PAGE_PAUSE_MS);
  });

/**
 * Run the upgrade's pages until it reports done; resolves with its final progress, or null when `signal` stopped it
 * between pages (the next launch resumes from the durable cursor). A page failure rejects; the caller logs it.
 */
export async function runSourceVersionUpgrade(
  ports: SourceVersionUpgradePorts,
  signal?: AbortSignal,
): Promise<SourceVersionBackfillStatus | null> {
  for (;;) {
    if (signal?.aborted) return null;
    const page = await ports.runPage();
    if (page.done) return page.status;
    if (signal?.aborted) return null;
    await ports.pause();
  }
}
