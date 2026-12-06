import { test, expect, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  assertOwnedTestProfile,
  createTestProfile,
  launchBriefForTest,
  launchSlackFixtureForTest,
} from './helpers/platformLaunch';
import { acquiredMediaRecord, publishMediaFixture } from './helpers/mediaFixtures';
import { captureFinder, finderPaths } from './helpers/attachmentNames';
import { captureFoundationControls } from './helpers/foundationCapture';
import { openSettings } from './helpers/settings';

async function reopen(page: Page, id: string): Promise<void> {
  await page.evaluate(() => {
    location.hash = '/';
  });
  await expect(page.getByTestId('content-detail')).toHaveCount(0);
  await page.evaluate((record) => {
    location.hash = `/content/${encodeURIComponent(record)}`;
  }, id);
}

function transferState(profile: string, source: 'gmail' | 'slack', attachment: string, state?: 'pending'): string {
  assertOwnedTestProfile(profile);
  const db = new Database(join(profile, 'brief.db'), { readonly: state === undefined });
  try {
    if (state)
      db.prepare(`UPDATE ${source}_attachment_downloads SET state=? WHERE attachment_id=?`).run(state, attachment);
    return db
      .prepare(`SELECT state FROM ${source}_attachment_downloads WHERE attachment_id=?`)
      .pluck()
      .get(attachment) as string;
  } finally {
    db.close();
  }
}

for (const source of ['gmail', 'slack'] as const) {
  test(`${source} attachment rows preserve native file actions and disconnected recovery`, async ({}, info) => {
    test.setTimeout(240_000);
    const owned = createTestProfile();
    const app = await (source === 'slack' ? launchSlackFixtureForTest : launchBriefForTest)({
      profileDir: owned.profileDir,
      fixtureEnv: {
        BRIEF_SETUP_FIXTURE: 'skipped',
        ...(source === 'gmail' ? { BRIEF_GMAIL_FIXTURE: '1' } : { BRIEF_SLACK_FIXTURE: '1' }),
      },
    });
    try {
      const page = await app.firstWindow();
      await expect(page.getByTestId('app-shell')).toBeVisible();
      await page.setViewportSize({ width: 1440, height: 1000 });
      if (source === 'gmail') await page.evaluate(() => window.brief.connectConnector('gmail'));
      else {
        await openSettings(page, 'slack');
        await page.getByTestId('add-slack-workspace').click();
        await page.getByTestId('slack-sign-in-start').click();
        await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
        await page.getByTestId('slack-picker-save').click();
      }
      await expect
        .poll(
          () => {
            try {
              return acquiredMediaRecord(owned.profileDir, source).id;
            } catch {
              return '';
            }
          },
          { timeout: 90_000 },
        )
        .not.toBe('');
      const record = acquiredMediaRecord(owned.profileDir, source);
      const filename = `A long ${source} attachment filename with spaces and unicode résumé for narrow readers.txt`;
      const bytes = Buffer.from('Owned fixture attachment bytes');
      publishMediaFixture(owned.profileDir, source, record, filename, 'text/plain', bytes);
      await reopen(page, record.id);
      // Gmail draws a chip whose menu holds Reveal and Save a copy (unify-inbox-reader-headers D4); Slack keeps rows.
      const chip = source === 'gmail';
      const row = page
        .locator(chip ? '.mail-attachment-chips li' : '.content-inspector__attachments > li')
        .filter({ hasText: filename });
      const revealName = process.platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder';
      const menu = row.getByRole('button', { name: 'File actions', exact: true });
      const reveal = chip ? menu : row.getByRole('button', { name: revealName, exact: true });
      const save = chip ? menu : row.getByRole('button', { name: 'Save a copy', exact: true });
      // The keyboard path to an action: the row's own button, or the chip's menu and then its item.
      const choose = async (button: typeof reveal, item: string, key: 'Enter' | 'Space'): Promise<void> => {
        await button.press(key);
        if (chip) await page.getByRole('menuitem', { name: item, exact: true }).press('Enter');
      };
      await expect(reveal).toBeEnabled();
      await expect(save).toHaveAccessibleDescription(new RegExp(filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        await page.evaluate((value) => {
          localStorage.setItem('brief.appearance', value);
          window.dispatchEvent(new Event('brief:appearance-change'));
        }, theme);
        await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', theme);
        await captureFoundationControls(
          page,
          row,
          save,
          info,
          'complete-component-consolidation',
          `${source}-${theme}`,
        );
      }
      await captureFinder(app);
      await reveal.focus();
      expect(await finderPaths(app)).toHaveLength(0);
      await choose(reveal, revealName, 'Enter');
      await expect.poll(async () => (await finderPaths(app)).length).toBe(1);
      expect(readFileSync((await finderPaths(app))[0]!).equals(bytes)).toBe(true);
      const destination = join(owned.profileDir, `${source}-saved.txt`);
      await app.evaluate(({ dialog }, filePath) => {
        dialog.showSaveDialog = (async () => ({
          canceled: false,
          filePath,
        })) as unknown as typeof dialog.showSaveDialog;
      }, destination);
      await choose(save, 'Save a copy', 'Space');
      await expect.poll(() => existsSync(destination)).toBe(true);
      expect(readFileSync(destination).equals(bytes)).toBe(true);

      await page.evaluate(
        ({ source, accountId }) => window.brief.disconnectConnector(source, { retention: 'keep', accountId }),
        { source, accountId: record.account },
      );
      transferState(owned.profileDir, source, record.attachment, 'pending');
      await reopen(page, record.id);
      const cancel = row.getByRole('button', { name: 'Cancel download', exact: true });
      await cancel.press('Space');
      await expect.poll(() => transferState(owned.profileDir, source, record.attachment)).toBe('cancelled');
      const retry = row.getByRole('button', {
        name: source === 'slack' ? 'Sign in again to retry' : 'Reconnect to retry',
        exact: true,
      });
      await expect(retry).toBeDisabled();
      await retry.press('Enter');
      expect(transferState(owned.profileDir, source, record.attachment)).toBe('cancelled');
      expect(await finderPaths(app)).toHaveLength(1);
      await row.screenshot({ path: info.outputPath(`${source}-disconnected.png`) });
    } finally {
      await app.close();
      owned.cleanup();
    }
  });
}
