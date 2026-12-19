import { test, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { connectGoogleFixture, GOOGLE_FIXTURE_EMAIL } from './helpers/googleBrowserFixture';
import { createTestProfile } from './helpers/profileOwnership';
import { openSettings } from './helpers/settings';
import { launchStockElectron } from './helpers/stockElectronLaunch';

test('a saved Google identity recovers an old sync warning at launch and a signed-out identity needs repair', async () => {
  test.setTimeout(180_000);
  const profile = createTestProfile();
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  try {
    app = await launchStockElectron(profile.profileDir, { BRIEF_GMAIL_FIXTURE: '1' });
    let page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await connectGoogleFixture(app, page, profile.profileDir);
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts?.[0]?.count,
          ),
        { timeout: 60_000 },
      )
      .toBe(4);
    const gmailId = await page.evaluate(
      async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts?.[0]?.id,
    );
    expect(gmailId).toBeTruthy();
    await app.close();
    app = undefined;

    const db = new Database(join(profile.profileDir, 'brief.db'), { fileMustExist: true });
    try {
      const held = db
        .prepare(
          `INSERT INTO source_sync_schedule(account_id, generation, blocked_reason, error_code, failed_at)
           SELECT account_id, generation, 'reconnect-required', 'sign-in-needed', ? FROM source_connections WHERE account_id=?
           ON CONFLICT(account_id) DO UPDATE SET generation=excluded.generation, blocked_reason=excluded.blocked_reason,
             error_code=excluded.error_code, failed_at=excluded.failed_at`,
        )
        .run(Date.now(), gmailId);
      expect(held.changes).toBe(1);
    } finally {
      db.close();
    }

    app = await launchStockElectron(profile.profileDir, { BRIEF_GMAIL_FIXTURE: 'signed-in' });
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const first = await page.evaluate(async () => {
      const connectors = await window.brief.listConnectorStatus();
      return connectors.find((source) => source.id === 'gmail')?.accounts?.[0];
    });
    expect(first?.verification).toMatch(/^(checking|verified)$/);
    const observeAccount = await page.evaluateHandle((email) => {
      const selector = `[data-testid="google-account-${email}-status"]`;
      let offeredSignIn = false;
      const observer = new MutationObserver(() => {
        if (document.querySelector(selector)?.textContent?.includes('Sign in again')) offeredSignIn = true;
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      return () => {
        observer.disconnect();
        return offeredSignIn;
      };
    }, GOOGLE_FIXTURE_EMAIL);
    await openSettings(page, 'google');
    const status = page.getByTestId(`google-account-${GOOGLE_FIXTURE_EMAIL}-status`);
    await expect(status).toBeVisible();
    await expect(status).toHaveText(/Checking connection|Connected/);
    await expect(status).toContainText('Connected', { timeout: 60_000 });
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const rows = await window.brief.listSourceSyncStatus();
          return rows.some((row) => row.source === 'gmail' && row.status === 'reconnect-required');
        }),
      )
      .toBe(false);
    expect((await page.evaluate(() => window.brief.browserRepairCandidates())).count).toBe(0);
    const checks = page.getByTestId('connection-checks');
    await expect(checks).toContainText(/connected/i, { timeout: 30000 });
    const checkAll = checks.getByRole('button', { name: 'Check all connections' });
    await expect(checkAll).toBeEnabled();
    const lastCheck = await page.evaluate(
      async () =>
        (await window.brief.listSourceSyncStatus()).find((row) => row.source === 'gmail')?.connection?.verifiedAt,
    );
    await checkAll.click();
    await expect
      .poll(
        () =>
          page.evaluate(
            async () =>
              (await window.brief.listSourceSyncStatus()).find((row) => row.source === 'gmail')?.connection
                ?.verifiedAt ?? 0,
          ),
        { timeout: 60000 },
      )
      .toBeGreaterThan(lastCheck ?? 0);
    await expect(checks).toContainText(/connected/i, { timeout: 30000 });
    expect(await observeAccount.evaluate((finish) => finish())).toBe(false);
    await app.close();
    app = undefined;

    // The default fixture starts without a signed-in browser session.
    app = await launchStockElectron(profile.profileDir, { BRIEF_GMAIL_FIXTURE: '1' });
    page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await openSettings(page, 'google');
    await expect(page.getByTestId(`google-account-${GOOGLE_FIXTURE_EMAIL}-status`)).toContainText('Sign in again', {
      timeout: 60_000,
    });
    expect((await page.evaluate(() => window.brief.browserRepairCandidates())).count).toBe(1);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
