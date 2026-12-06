/**
 * Slack's browser sign-in on macOS (slack-sign-in-macos-sheet), end to end
 * through the dialog, IPC and main with fixtures: no macOS sheet and no Slack.
 *
 *   - BRIEF_SLACK_FIXTURE=1: the fixture session stands in for the sheet and
 *     its hand-off (as it stands in for the window in slack.spec.ts), so
 *     "Sign in with your browser" reaches the picker.
 *   - BRIEF_SLACK_WEB_AUTH_FIXTURE=cancelled: the sheet is closed by the user.
 *   - BRIEF_SLACK_WEB_AUTH_FIXTURE=unavailable: the sheet cannot start.
 *
 * The real sheet and Slack's hand-off are checked on the owner's account
 * (task 9.1, docs/validation/slack-source-storage.md).
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { openSettings } from './helpers/settings';
import { SLACK_SIGN_IN_MESSAGES } from '../src/shared/web/slack';

test.skip(process.platform !== 'darwin', 'the browser sign-in is macOS only');

const ANCHOR = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);

async function withBrief(env: Record<string, string>, body: (page: Page, dir: string) => Promise<void>): Promise<void> {
  const profile = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile.profileDir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        SLACRAWL_STUB_NOW: ANCHOR,
        BRIEF_NOTESTORE_PATH: join(profile.profileDir, 'absent'),
        ...env,
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await body(page, profile.profileDir);
  } finally {
    await app?.close();
  }
}

/** Settings › Slack › Add Slack workspace, then "Sign in with your browser"; returns the dialog. */
async function signInWithBrowser(page: Page) {
  await openSettings(page, 'slack');
  await page.getByTestId('add-slack-workspace').click();
  const dialog = page.getByTestId('slack-sign-in-dialog');
  await expect(dialog.getByTestId('slack-disclosure')).toContainText('with your browser');
  await expect(dialog.getByTestId('slack-sign-in-start')).toHaveText('Use Brief’s window');
  await dialog.getByTestId('slack-sign-in-browser').click();
  return dialog;
}

const credentials = (dir: string): string[] => {
  const root = join(dir, 'connector-state', 'slack-accounts');
  return existsSync(root) ? readdirSync(root) : [];
};

test('Slack: sign in with your browser reaches the picker', async () => {
  test.setTimeout(120_000);
  await withBrief({ BRIEF_SLACK_FIXTURE: '1' }, async (page) => {
    await signInWithBrowser(page);
    // The picker opens when the user chooses it (show-import-progress D7).
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('account-slack-slack:T0FIXTURE:U0ME')).toBeVisible();
  });
});

test('Slack: a cancelled browser sign-in stores nothing', async () => {
  test.setTimeout(120_000);
  await withBrief({ BRIEF_SLACK_WEB_AUTH_FIXTURE: 'cancelled' }, async (page, dir) => {
    const dialog = await signInWithBrowser(page);
    await expect(dialog.getByTestId('slack-sign-in-cancelled')).toHaveText('Sign-in cancelled. Nothing was stored.');
    await expect(dialog.getByTestId('slack-sign-in-browser')).toBeVisible();
    expect(credentials(dir)).toEqual([]);
  });
});

test('Slack: a browser sign-in that cannot start offers the other ways in', async () => {
  test.setTimeout(120_000);
  await withBrief({ BRIEF_SLACK_WEB_AUTH_FIXTURE: 'unavailable' }, async (page, dir) => {
    const dialog = await signInWithBrowser(page);
    await expect(dialog.getByTestId('slack-sign-in-error')).toHaveText(SLACK_SIGN_IN_MESSAGES['browser-unavailable']);
    await expect(dialog.getByTestId('slack-sign-in-start')).toHaveText('Use Brief’s window');
    await expect(dialog.getByTestId('slack-sign-in-session')).toBeVisible();
    expect(credentials(dir)).toEqual([]);
  });
});
