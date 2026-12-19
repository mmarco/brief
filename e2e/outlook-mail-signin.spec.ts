/**
 * A cancelled Microsoft sign-in end to end (add-microsoft-outlook-mail 12.2) on the browser path with fixture pages
 * (add-browser-session-sources task 17.3): Add Microsoft account opens the visible sign-in window, and the user does
 * not sign in. Cancel closes the window: no account appears, no other source shows an error, and a second Add can start
 * (and is cancelled the same way).
 *
 * The spec reads the count of Microsoft sign-in pages through the dev-only hook `globalThis.__briefBrowserFixture`
 * (src/main/devFixtures.ts). Owned temporary profile on the stock Electron.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { visibleChromePid } from '../src/main/browser-session/testing/fakes';
import { waitForSignInWindow } from './helpers/browserSessionWindow';
import { openSettings } from './helpers/settings';

/** The dev-only hook src/main/devFixtures.ts sets in main while a browser fixture runs. */
type Hooked = typeof globalThis & { __briefBrowserFixture: { signInPagesServed(provider: string): number } };

test('Microsoft sign-in: Cancel leaves no account and no error, and a second Add can start', async ({}, info) => {
  test.setTimeout(180_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-outlook-signin-e2e-')));
  let app: ElectronApplication | undefined;
  const logs: string[] = [];
  const n = (sql: string): number => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return (db.prepare(sql).get() as { n: number }).n;
    } finally {
      db.close();
    }
  };
  /** Every source's status and error, as the window has them. */
  const statuses = (page: Page) =>
    page.evaluate(async () =>
      (await window.brief.listConnectorStatus()).map((s) => [s.id, s.status, s.error ?? null, s.accounts?.length ?? 0]),
    );
  const summaries = (page: Page) => page.locator('[data-testid^="settings-summary-"]').allTextContents();
  const signInPages = () =>
    app!.evaluate(() => (globalThis as Hooked).__briefBrowserFixture.signInPagesServed('microsoft'));
  const windowOpen = () => visibleChromePid(dir) !== null;
  const add = (page: Page) => page.getByTestId('add-microsoft');
  const takeover = (page: Page) => page.getByTestId('browser-sign-in-takeover');
  const cancel = (page: Page) => takeover(page).getByRole('button', { name: 'Cancel' });

  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_OUTLOOK_MAIL_FIXTURE: '1',
      },
    });
    app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 960 });

    await openSettings(page, 'microsoft');
    await expect(page.getByTestId('settings-summary-microsoft')).toHaveText('Not connected');
    const statusesBefore = await statuses(page);
    const summariesBefore = await summaries(page);
    expect(statusesBefore.find(([id]) => id === 'outlook-mail')).toEqual(['outlook-mail', 'not-connected', null, 0]);

    // ── Add Microsoft account opens the visible sign-in window; Cancel closes it ──
    await add(page).click();
    await expect(cancel(page)).toBeVisible();
    await waitForSignInWindow(dir);
    await expect(takeover(page)).toContainText('Sign in to Microsoft in Chrome.');
    await expect.poll(() => signInPages()).toBeGreaterThan(0);
    const firstPages = await signInPages();
    await cancel(page).click();
    await expect(takeover(page)).toHaveCount(0);
    await expect.poll(windowOpen, { timeout: 30_000 }).toBe(false);

    // No account appears, and no source (Outlook Mail included) shows an error.
    await expect(page.locator('[data-testid^="microsoft-account-"]')).toHaveCount(0);
    await expect(page.getByTestId('settings-summary-microsoft')).toHaveText('Not connected');
    await expect(page.locator('[data-testid^="account-note-outlook-mail-"]')).toHaveCount(0);
    await expect.poll(() => statuses(page)).toEqual(statusesBefore);
    expect(await summaries(page)).toEqual(summariesBefore);
    expect(n('SELECT count(*) n FROM microsoft_accounts')).toBe(0);
    expect(n("SELECT count(*) n FROM source_accounts WHERE source='outlook-mail'")).toBe(0);

    // ── A second Add can start, and is cancelled the same way ──
    await expect(add(page)).toBeEnabled();
    await add(page).click();
    await expect(cancel(page)).toBeVisible();
    await waitForSignInWindow(dir);
    await expect.poll(() => signInPages()).toBeGreaterThan(firstPages);
    await cancel(page).click();
    await expect(takeover(page)).toHaveCount(0);
    await expect.poll(windowOpen, { timeout: 30_000 }).toBe(false);
    await expect(page.locator('[data-testid^="microsoft-account-"]')).toHaveCount(0);
    await expect.poll(() => statuses(page)).toEqual(statusesBefore);
    expect(app.windows()).toHaveLength(1);
  } catch (error) {
    // Diagnostics only: a failure here never replaces the test's own error.
    try {
      const page = app?.windows()[0];
      if (page && !page.isClosed()) {
        await info.attach('outlook-signin-dom-at-failure', {
          body: await page.locator('body').innerText({ timeout: 5_000 }),
          contentType: 'text/plain',
        });
        await page.screenshot({ animations: 'disabled', path: info.outputPath('outlook-signin-failure.png') });
      }
    } catch {
      /* The window may be gone. */
    }
    throw error;
  } finally {
    await info.attach('outlook-signin-main-log', { body: logs.join('').slice(-40_000), contentType: 'text/plain' });
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
