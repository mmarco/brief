import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import { createTestProfile, launchBriefForTest } from './helpers/platformLaunch';

async function openInbox(page: Page): Promise<void> {
  await page.evaluate(() => {
    location.hash = '/inbox';
  });
  const filters = page.getByTestId('inbox-filters-toggle');
  await expect(filters).toBeVisible();
  if ((await filters.getAttribute('aria-expanded')) === 'false') await filters.click();
}

test('Inbox keeps custom months across navigation and restores 30 days after a full relaunch', async () => {
  test.setTimeout(90_000);
  const owned = createTestProfile();
  const launch = () =>
    launchBriefForTest({
      profileDir: owned.profileDir,
      fixtureEnv: { BRIEF_NOTESTORE_PATH: join(owned.profileDir, 'absent') },
    });
  try {
    const first = await launch();
    try {
      const page = await first.firstWindow();
      await openInbox(page);
      const range = page.getByTestId('inbox-date-range');
      await expect(range).toHaveAccessibleName('Date range: Last 30 days');
      await range.click();
      const popup = page.getByRole('dialog', { name: 'Inbox date range' });
      const options = popup.getByRole('button');
      const labels = ['Last 30 days', 'Last 3 months', 'Last 12 months', 'Last year', 'Year to date', 'Custom…'];
      await expect(options).toHaveCount(labels.length);
      for (const [position, label] of labels.entries()) await expect(options.nth(position)).toHaveAccessibleName(label);
      await popup.getByRole('button', { name: 'Custom…' }).click();
      const months = popup.getByLabel('Number of months');
      await expect(months).toBeFocused();
      await months.fill('0');
      await popup.getByRole('button', { name: 'Apply' }).click();
      await expect(popup.getByRole('alert')).toHaveText('Enter a positive whole number of months.');
      await months.fill('2');
      await months.press('Enter');
      await expect(range).toHaveAccessibleName('Date range: Last 2 months');

      await page.evaluate(() => {
        location.hash = '/today';
      });
      await expect(range).toHaveCount(0);
      await openInbox(page);
      await expect(range).toHaveAccessibleName('Date range: Last 2 months');
    } finally {
      await first.close();
    }

    const relaunched = await launch();
    try {
      const page = await relaunched.firstWindow();
      await openInbox(page);
      await expect(page.getByTestId('inbox-date-range')).toHaveAccessibleName('Date range: Last 30 days');
    } finally {
      await relaunched.close();
    }
  } finally {
    owned.cleanup();
  }
});
