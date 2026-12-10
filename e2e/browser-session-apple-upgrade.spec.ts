/**
 * The Apple upgrade of the browser session (add-browser-session-sources D9 step 5, spec "Earlier local Apple data is
 * removed at the upgrade"): on a profile with earlier local Apple Mail and Apple Contacts data, Brief removes nothing
 * before Settings shows the upgrade notice, then removes that data through the source-scoped deletion.
 */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { openSettings } from './helpers/settings';

test('the upgrade notice shows before the earlier local Apple data is removed', async () => {
  test.setTimeout(120_000);
  const owner = createTestProfile();
  let app: ElectronApplication | undefined;
  const live = (source: string): number => {
    const db = new Database(join(owner.profileDir, 'brief.db'), { readonly: true });
    try {
      return db
        .prepare("SELECT count(*) FROM source_records WHERE kind=? AND state='live'")
        .pluck()
        .get(source) as number;
    } finally {
      db.close();
    }
  };
  try {
    await seedRetainedAppleFixtures(owner.profileDir, { imessage: true, appleMail: true, contacts: true });
    const imessage = live('imessage');
    expect(imessage).toBeGreaterThan(0);
    // The 4 Apple sources use the browser session by default (task 17.9).
    app = await electron.launch({
      args: ['.', `--user-data-dir=${owner.profileDir}`],
      timeout: 30_000,
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));

    // Scenario "Notice before removal": main reports the notice, and nothing is removed while no Settings showed it.
    await expect
      .poll(() => page.evaluate(() => window.brief.browserUpgradeNotice()))
      .toEqual({ appleSources: ['apple-mail', 'apple-contacts'], signInAgain: 0 });
    await page.waitForTimeout(1_000);
    expect(live('apple-mail')).toBe(3);
    expect(live('apple-contacts')).toBe(5);

    await openSettings(page, 'general');
    const notice = page.getByTestId('browser-upgrade-notice');
    await expect(notice).toContainText('Apple Mail and Apple Contacts');
    await expect(notice).toContainText('The apps on your Mac do not change.');

    // The removal runs after the notice showed, and only for the Apple sources.
    await expect.poll(() => live('apple-mail'), { timeout: 30_000 }).toBe(0);
    await expect.poll(() => live('apple-contacts'), { timeout: 30_000 }).toBe(0);
    expect(live('imessage')).toBe(imessage);
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: 'Dismiss' }).click();
    await expect(notice).toBeHidden();
    expect(await page.evaluate(() => window.brief.browserUpgradeNotice())).toBeNull();
  } finally {
    await app?.close();
    owner.cleanup();
  }
});
