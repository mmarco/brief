/**
 * Settings shows what a Google import reads, and a second Google account imports beside the first
 * (show-import-progress D1-D8). The Gmail fixture's slow walk (BRIEF_GMAIL_FIXTURE_SLOW_WALK=1: 406 messages, each
 * read slowed) keeps the first account importing; the fake sign-in grants the second mailbox on the next Add.
 * Google Calendar, Contacts and Drive have no Electron fixture: their steps and rulers are pinned by unit tests.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSettings } from './helpers/settings';

const ME = 'fixture-user@gmail.com';
const WORK = 'fixture-work@example.com';
const SLOW_WALK_TOTAL = 406;

test('a Gmail import shows its steps, a second account imports beside it, and the row folds when caught up', async () => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-import-progress-'));
  let app: ElectronApplication | undefined;
  const counts = (page: Page) =>
    page.evaluate(async () =>
      Object.fromEntries(
        (await window.brief.inspectionSummaries())
          .filter((s) => s.source === 'gmail')
          .map((s) => [s.label, s.count] as const),
      ),
    );
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: {
        ...process.env,
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_GMAIL_FIXTURE_SLOW_WALK: '1',
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
      },
      timeout: 30_000,
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);

    await page.evaluate(() => window.brief.connectConnector('gmail', { backfillDays: 365 }));
    await openSettings(page, 'google');
    const status = page.getByTestId(`account-gmail-${ME}-status`);
    const entry = page.getByTestId(`account-gmail-${ME}-import`);

    // While it reads: the status line, Reading as the current step, no listing step, no ruler.
    await expect(status).toContainText(/Importing · [\d,]+ messages so far/, { timeout: 60_000 });
    await expect(entry).toBeVisible();
    await expect(entry.locator('li[data-state="now"]')).toHaveText('Reading messages');
    await expect(entry.locator('li')).toHaveText(['Signed in', 'Reading messages', 'Preparing search']);
    await expect(entry.locator('.settings-reach')).toHaveCount(0);
    // Reading starts before the slow fixture commits its first batch.
    await expect(entry.locator('.settings-import__facts')).toContainText(/Latest batch|No new messages/, {
      timeout: 60_000,
    });

    // A second Google account imports beside the first: it finishes while the first still reads.
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect.poll(async () => (await counts(page))[WORK], { timeout: 60_000 }).toBe(1);
    expect((await counts(page))[ME]).toBeLessThan(SLOW_WALK_TOTAL);
    await expect(status).toContainText('Importing ·');

    // Caught up: the entry closes and the line folds to the oldest date held inside the window.
    await expect.poll(async () => (await counts(page))[ME], { timeout: 180_000 }).toBe(SLOW_WALK_TOTAL);
    await expect(entry).toHaveCount(0, { timeout: 60_000 });
    await expect(status).toContainText(/^Connected · 406 messages · back to [A-Z][a-z]{2} \d{1,2}, \d{4} · checked/, {
      timeout: 30_000,
    });
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
