/**
 * Coverage refreshes on change, not by polling (refactoring-roadmap-2026-10 D6;
 * content-inspection delta). Owned fixture profile only.
 *
 * Inbox used to read coverage summaries every 2 s (30 a minute). Idle, it now
 * reads them on the 30 s fallback only; a run that commits re-reads them
 * within a second of its change event. Summary reads are counted where the
 * window asks for them, the IPC handler (each is one reader read), because
 * the reader logs only reads slower than 100 ms.
 *
 * The committing run is the Gmail fixture's second mailbox (Add Google
 * account): its import commits through the same announcement as every check
 * (announceRunChanges), and its coverage is new, so the read that shows it
 * must follow the event, not the fallback.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settledInboxFixtures } from './helpers/inbox';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';

const WORK = 'fixture-work@example.com';
interface SummaryRead {
  at: number;
  /** The Gmail accounts' coverage this read returned: label and count. */
  gmail: Array<[string, number]>;
}
type Probe = { reads: SummaryRead[]; pending: number };

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);
const reads = (app: ElectronApplication): Promise<SummaryRead[]> =>
  app.evaluate(() => (globalThis as unknown as { coverageProbe: Probe }).coverageProbe.reads);
const changes = (page: Page): Promise<number[]> =>
  page.evaluate(() => (window as unknown as { coverageChanges: number[] }).coverageChanges);

test('idle Inbox reads coverage on the fallback only, and a committing run re-reads it within a second', async () => {
  test.setTimeout(60_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-coverage-events-'));
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: { ...process.env, BRIEF_GMAIL_FIXTURE: '1' },
      timeout: 30_000,
    });
    const page = await app.firstWindow();
    // Install for the next document, before Inbox registers any polling timers.
    await page.clock.install();
    await page.reload();
    await page.waitForFunction(() => !!window.brief);
    // Gmail signs in to the fixture Gmail web app over the removed gog fixture's default six (browser session).
    await connectGmailDefaultSix(app, page, dir);
    await settledInboxFixtures(page, ['gmail']);

    await go(page, '/inbox?source=gmail&mode=standard');
    await expect(page.getByText('Q3 launch sync').first()).toBeVisible({ timeout: 15_000 });
    // Test-only wrapper: keeps the registry's validation and the real reader path, and records each read.
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      const original = handlers.get('brief:inspectionSummaries')!;
      const probe: Probe = { reads: [], pending: 0 };
      (globalThis as unknown as { coverageProbe: Probe }).coverageProbe = probe;
      ipcMain.removeHandler('brief:inspectionSummaries');
      ipcMain.handle('brief:inspectionSummaries', async (...args) => {
        probe.pending += 1;
        try {
          const at = Date.now();
          const rows = (await original(...args)) as Array<{
            source: string;
            accountId: string | null;
            label: string;
            count: number;
          }>;
          probe.reads.push({
            at,
            gmail: rows.filter((row) => row.source === 'gmail' && row.accountId).map((row) => [row.label, row.count]),
          });
          return rows;
        } finally {
          probe.pending -= 1;
        }
      });
    });

    // Every hint that may legitimately re-read coverage is recorded: a source change (not a
    // Contact decision) or a connector status change, which other views also answer with a read.
    await page.evaluate(() => {
      const w = window as unknown as { coverageChanges: number[]; statusHints: number };
      w.coverageChanges = [];
      w.statusHints = 0;
      window.brief.onSourceDataChanged((change) => {
        if (change.accountId !== 'contacts') w.coverageChanges.push(Date.now());
      });
      window.brief.onConnectorStatusChanged(() => {
        w.statusHints += 1;
      });
    });

    // Idle: no commit, no read choice, no retention. The 2 s poll made about 30 reads here; now the
    // 30 s fallback makes 2, plus at most one read per hint that arrived (usually none).
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1_000));
    for (let step = 0; step < 30; step += 1) {
      // runFor fires every interval; fastForward would collapse a regressed 2 s poll.
      await page.clock.runFor(2_000);
      await page.evaluate(() => window.brief.getPreferences());
      await expect
        .poll(() => app!.evaluate(() => (globalThis as unknown as { coverageProbe: Probe }).coverageProbe.pending))
        .toBe(0);
    }
    const idle = await reads(app);
    const hints = await page.evaluate(() => {
      const w = window as unknown as { coverageChanges: number[]; statusHints: number };
      return w.coverageChanges.length + w.statusHints;
    });
    console.log(`[coverage-events] inspectionSummaries reads in 60 s idle: ${idle.length} (change hints: ${hints})`);
    expect(idle.length).toBeLessThanOrEqual(2 + hints);
    expect(idle.length).toBeLessThan(10);
    expect(idle.length).toBeGreaterThanOrEqual(2);

    // Event latency compares renderer and main timestamps on the real wall clock.
    await page.clock.setSystemTime(new Date());
    await page.clock.resume();

    // A run that commits: its change event reaches the window, coverage is re-read within a second
    // of it, and the new account's coverage shows. (While the account imports, the 5 s poll may show
    // its rows first; the claim under test is the read that answers the event.)
    const connectedAt = Date.now();
    // Add Google account: the fixture user signs in as the second mailbox's address.
    await connectGoogleFixture(app, page, dir, WORK);
    await expect
      .poll(async () => (await reads(app!)).some((read) => read.gmail.some(([label, n]) => label === WORK && n > 0)), {
        timeout: 60_000,
      })
      .toBe(true);
    await expect
      .poll(async () => (await changes(page)).some((at) => at >= connectedAt), { timeout: 30_000 })
      .toBe(true);
    const event = (await changes(page)).find((at) => at >= connectedAt)!;
    await expect.poll(async () => (await reads(app!)).some((read) => read.at >= event), { timeout: 5_000 }).toBe(true);
    const answer = (await reads(app)).find((read) => read.at >= event)!;
    const lag = answer.at - event;
    console.log(`[coverage-events] coverage re-read ${lag} ms after the change event`);
    expect(lag).toBeLessThan(1_000);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
