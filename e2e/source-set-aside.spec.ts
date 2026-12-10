/**
 * A set-aside message on the Gmail row (make-source-imports-resilient 18.2, clarify-source-connection-settings D7) on
 * the fixture Gmail web app. 1 message of the fixture user's mailbox answers a raw download that is not a message.
 * The import sets that message aside and stores the others. The Gmail row says "… messages imported. 1 message set
 * aside.", the account stays connected, and "Show it" opens the list with 1 line that holds no id and no code.
 * Owned temporary profile; the dev bundle is not involved.
 */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectGoogleFixture, GOOGLE_FIXTURE_EMAIL as ME } from './helpers/googleBrowserFixture';
import { openSettings } from './helpers/settings';

/** The muted "Weekly digest" message of the default fixture mailbox. */
const BAD = '18c0000000000004';
const CODE = 'gmail-message-unreadable';

interface GmailFixtureControl {
  gmail: { setMessageFault(id: string, fault: 'not-a-message' | null): void };
}

test('a Gmail account with 1 bad message shows it set aside, stays connected, and lists it with no id or code', async () => {
  test.setTimeout(180_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-source-set-aside-')));
  const profileDir = join(dir, 'profile');
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profileDir}`],
      timeout: 30_000,
      env: { ...process.env, BRIEF_GMAIL_FIXTURE: '1' },
    });
    const running = app;
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1280, height: 860 });

    // The fault is set while the sign-in window is open, before the first import reads the mailbox.
    await connectGoogleFixture(app, page, profileDir, ME, {
      beforeSignIn: () =>
        running.evaluate(
          (_electron, id) =>
            (
              globalThis as unknown as { __briefBrowserFixture: GmailFixtureControl }
            ).__briefBrowserFixture.gmail.setMessageFault(id, 'not-a-message'),
          BAD,
        ),
    });

    await openSettings(page, 'google');
    const row = page.getByTestId(`account-gmail-${ME}`);
    await expect(row.getByTestId(`account-gmail-${ME}-status`)).toHaveText(
      /^[\d,]+ messages imported\. 1 message set aside\.$/,
      { timeout: 90_000 },
    );
    // The set-aside part stays on its app row: the account stays connected.
    await expect(page.getByTestId(`google-account-${ME}-status`)).toContainText(/^Connected\./);
    await expect(page.getByTestId(`reconnect-google-${ME}`)).toHaveCount(0);
    expect(
      await page.evaluate(
        async (key) =>
          (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts?.find((a) => a.key === key)
            ?.state,
        ME,
      ),
    ).toBe('connected');

    // "Show it" opens the list: 1 line, with its kind, reason and times, and no id and no code.
    const show = page.getByTestId(`account-gmail-${ME}-set-aside`);
    await expect(show).toHaveText('Show it');
    await show.click();
    const sheet = page.getByTestId(`account-gmail-${ME}-set-aside-sheet`);
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('heading')).toHaveText('Gmail: 1 message set aside');
    const list = page.getByTestId(`account-gmail-${ME}-set-aside-list`);
    await expect(list.locator('li')).toHaveCount(1);
    await expect(list.locator('li')).toContainText(/First failed/);
    const text = (await sheet.innerText()).toLowerCase();
    expect(text).not.toContain(BAD);
    expect(text).not.toContain(CODE);
    expect(text).not.toMatch(/msg-f:|thread-f:|\b18c[0-9a-f]{13}\b/);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
