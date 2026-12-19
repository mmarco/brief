import { expect, test, type Page } from '@playwright/test';
import { createTestProfile, launchBriefForTest } from './helpers/platformLaunch';

async function openInbox(page: Page): Promise<void> {
  await page.evaluate(() => {
    location.hash = '/inbox';
  });
  const filters = page.getByTestId('inbox-filters-toggle');
  await expect(filters).toBeVisible();
  if ((await filters.getAttribute('aria-expanded')) === 'false') await filters.click();
}

test('Inbox keeps custom months across navigation and restores 14 days in Prioritized after a full relaunch', async () => {
  test.setTimeout(90_000);
  const owned = createTestProfile();
  const launch = () => launchBriefForTest({ profileDir: owned.profileDir });
  try {
    const first = await launch();
    try {
      const page = await first.firstWindow();
      await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
      const accountMode = page.getByTestId('account-mode');
      const label = accountMode.locator('.sidebar__context-name');
      await expect(label).toHaveText('All accounts');
      expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const [trigger, chevron, settings] = await Promise.all([
        accountMode.boundingBox(),
        accountMode.locator(':scope > :last-child').boundingBox(),
        page.locator('.sidebar__settings').boundingBox(),
      ]);
      expect(chevron!.x + chevron!.width).toBeLessThanOrEqual(trigger!.x + trigger!.width + 1);
      expect(trigger!.x + trigger!.width).toBeLessThanOrEqual(settings!.x + 1);
      await openInbox(page);
      const range = page.getByTestId('inbox-date-range');
      await expect(range).toHaveAccessibleName('Date range: Last 14 days');
      await page.getByTestId('inbox-filter-unread').click();
      const clear = page.getByRole('button', { name: 'Clear filters' });
      await expect(clear).toBeVisible();
      await expect(page.getByTestId('inbox-list-summary')).toHaveCount(0);
      const filterRow = page.getByTestId('inbox-filters-row');
      const controls = await filterRow.getByRole('button').evaluateAll((buttons) =>
        buttons.map((b) => {
          const { top, left, right } = b.getBoundingClientRect();
          return { top, left, right };
        }),
      );
      const edge = await filterRow.evaluate(
        (el) => el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight),
      );
      expect(Math.abs(controls.at(-1)!.right - edge)).toBeLessThanOrEqual(1);
      const gaps = controls.slice(1).map((b, i) => b.left - controls[i]!.right);
      expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
      expect(Math.max(...controls.map((b) => b.top)) - Math.min(...controls.map((b) => b.top))).toBeLessThanOrEqual(1);
      await clear.focus();
      await clear.press('Enter');
      await expect(clear).toHaveCount(0);
      await expect(range).toBeFocused();
      await page.getByRole('tab', { name: 'Standard', exact: true }).click();
      await expect(range).toHaveAccessibleName('Date range: Last 30 days');
      await page.getByRole('tab', { name: 'Prioritized', exact: true }).click();
      await range.click();
      const popup = page.getByRole('dialog', { name: 'Inbox date range' });
      const options = popup.getByRole('button');
      const labels = [
        'Last 14 days',
        'Last 30 days',
        'Last 3 months',
        'Last 12 months',
        'Last year',
        'Year to date',
        'Custom…',
      ];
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
      await page.getByTestId('inbox-filter-unread').click();
      await expect(range).toHaveAccessibleName('Date range: Last 2 months');
      await page.getByTestId('inbox-filter-unread').click();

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
      await expect(page.getByTestId('inbox-date-range')).toHaveAccessibleName('Date range: Last 14 days');
    } finally {
      await relaunched.close();
    }
  } finally {
    owned.cleanup();
  }
});
