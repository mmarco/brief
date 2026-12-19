/**
 * Settings shows what a Google import reads, and a second Google account imports beside the first
 * (show-import-progress D1-D8). Gmail goes through the browser session and the fixture Gmail web app
 * (add-browser-session-sources task 17.1): the user signs in to Google in the visible window. 100 more messages in the
 * first mailbox (104 in all), each read slowed (`__briefBrowserFixture.gmail.setReadDelay`), keep the first account
 * importing; a sign-in as a second address adds the fixture's second mailbox (2 messages). Google Calendar, Contacts
 * and Drive steps and rulers are pinned by unit tests.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSettings } from './helpers/settings';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, type FixtureGmailMessage } from './helpers/gmailFixtureMail';

const ME = 'fixture-user@gmail.com';
const WORK = 'fixture-work@example.com';
const SLOW_WALK_TOTAL = 104;
/** The first mailbox's reads wait this long each, so its import outlasts the second account's. */
const READ_DELAY_MS = 150;

/** 100 messages, 1 thread each, in the 12 hours before now. */
const walkMessages = (): FixtureGmailMessage[] =>
  Array.from({ length: 100 }, (_, i) => ({
    id: `18c0000000${(0x20000 + i).toString(16).padStart(6, '0')}`,
    from: `"Walk Sender ${i % 40}" <walk${i % 40}@example.com>`,
    subject: `Walk message ${i + 1}`,
    text: `Walk message ${i + 1}: owned synthetic mail.`,
    minutesAgo: 10 + i * 7,
  }));

test('a Gmail import shows its steps, a second account imports beside it, and the row folds when caught up', async () => {
  test.setTimeout(360_000);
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
      },
      timeout: 30_000,
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);

    const launched = app;
    await connectGoogleFixture(launched, page, dir, ME, {
      backfillDays: 365,
      beforeSignIn: async () => {
        await addGmailMessages(launched, walkMessages());
        await launched.evaluate(
          (_electron, o) =>
            (
              globalThis as unknown as {
                __briefBrowserFixture: { gmail: { setReadDelay(email: string, ms: number): void } };
              }
            ).__briefBrowserFixture.gmail.setReadDelay(o.email, o.ms),
          { email: ME, ms: READ_DELAY_MS },
        );
      },
    });
    await openSettings(page, 'google');
    const status = page.getByTestId(`account-gmail-${ME}-status`);
    const entry = page.getByTestId(`account-gmail-${ME}-import`);
    const detail = page.getByTestId(`account-gmail-${ME}-detail`);

    // While it reads: the status line, Reading as the current step, no listing step, no ruler.
    const progress = page.getByTestId(`account-gmail-${ME}-compact-progress`);
    await expect(progress.locator('summary')).toContainText('Reading messages', { timeout: 60_000 });
    await expect(entry).toBeHidden();
    await progress.locator('summary').click();
    await expect(entry).toBeVisible({ timeout: 60_000 });
    await expect(status).toHaveText(/Counting…|[\d,]+ messages/);
    await expect(entry.locator('li[data-state="now"]')).toHaveText('Reading messages');
    await expect(entry.locator('li')).toHaveText(['Signed in', 'Reading messages', 'Preparing search']);
    await expect(entry.locator('.settings-reach')).toHaveCount(0);
    // Reading starts before the slow fixture commits its first batch.
    await expect(entry.locator('.settings-import__facts')).toContainText(/Latest batch|No new messages/, {
      timeout: 60_000,
    });

    // Return to Settings while the fixture import is active. The status reader must refresh the current pass.
    await page.getByRole('link', { name: /^Inbox/ }).click();
    await openSettings(page, 'google');
    await expect(page.getByTestId(`account-gmail-${ME}-compact-progress`).locator('summary')).toContainText(
      'Reading messages',
      { timeout: 30_000 },
    );
    await expect(page.getByTestId(`account-gmail-${ME}-status`)).toHaveText(/Counting…|[\d,]+ messages/);

    // A second Google account imports beside the first: it finishes while the first still reads.
    await connectGoogleFixture(launched, page, dir, WORK);
    await expect.poll(async () => (await counts(page))[WORK], { timeout: 60_000 }).toBe(2);
    for (const address of [ME, WORK]) {
      await expect(page.getByRole('heading', { name: address, exact: true })).toBeVisible();
    }
    expect((await counts(page))[ME]).toBeLessThan(SLOW_WALK_TOTAL);
    await expect(progress.locator('summary')).toContainText('Reading messages');

    // Caught up: the entry closes and the line folds to the oldest date held inside the window.
    await expect.poll(async () => (await counts(page))[ME], { timeout: 180_000 }).toBe(SLOW_WALK_TOTAL);
    await expect(entry).toHaveCount(0, { timeout: 60_000 });
    await expect(status).toHaveText('104 messages', { timeout: 30_000 });
    await expect(detail).toContainText(/^Back to [A-Z][a-z]{2} \d{1,2}, \d{4} · checked/);
    await expect(page.getByTestId(`google-account-${ME}-status`)).toHaveText('Connected');
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
