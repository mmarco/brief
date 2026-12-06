import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestProfile, launchBriefForTest } from './helpers/platformLaunch';

type RowBoxes = {
  row: DOMRect;
  identity: DOMRect;
  attention: DOMRect;
  manage: DOMRect;
};

/** The All contacts row (restructure-people-three-tabs): the Contact link, the attention level and Manage attention. */
async function boxes(row: Locator): Promise<RowBoxes> {
  return row.evaluate((item) => {
    const rect = (selector: string): DOMRect => item.querySelector(selector)!.getBoundingClientRect().toJSON();
    return {
      row: item.getBoundingClientRect().toJSON(),
      identity: rect('.contact-list__identity'),
      attention: rect('.brief-people__cell-attention'),
      manage: rect('.brief-people__cell-manage'),
    };
  });
}

async function goToPeople(page: Page): Promise<void> {
  await page.evaluate(() => {
    location.hash = '/contacts?filter=all&order=name';
  });
  await expect(page.getByTestId('people-list-page')).toBeVisible();
}

test('People rows keep the attention level and Manage attention in place with a long name', async ({}, info) => {
  test.setTimeout(120_000);
  const owned = createTestProfile();
  const app = await launchBriefForTest({
    profileDir: owned.profileDir,
    fixtureEnv: { BRIEF_SETUP_FIXTURE: 'skipped' },
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId('app-shell')).toBeVisible();
    const contacts = await page.evaluate(async () => {
      const plain = await window.brief.createContact({ name: 'Plain Person', identities: [] });
      const grouped = await window.brief.createContact({
        name: 'A Very Long Person Name That Must Wrap Without Moving The Row Actions',
        identities: [],
      });
      const group = await window.brief.createContactGroup('Colleagues');
      await window.brief.addContactToGroup(group.id, grouped.contactId);
      return { plain: plain.contactId, grouped: grouped.contactId };
    });
    await goToPeople(page);

    for (const width of [1440, 736]) {
      await page.setViewportSize({ width, height: 900 });
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        await page.evaluate((value) => {
          localStorage.setItem('brief.appearance', value);
          window.dispatchEvent(new Event('brief:appearance-change'));
        }, theme);
        await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', theme);
        for (const id of [contacts.plain, contacts.grouped]) {
          const row = page.locator(`.brief-people__row[data-row-id="${id}"]`);
          await expect(row).toBeVisible();
          const geometry = await boxes(row);
          if (width > 900) {
            expect(geometry.identity.right, `identity/attention gap at ${width}px`).toBeLessThanOrEqual(
              geometry.attention.left + 1,
            );
            expect(geometry.attention.right, `attention/manage order at ${width}px`).toBeLessThanOrEqual(
              geometry.manage.left + 1,
            );
          } else {
            expect(geometry.attention.top, `attention below identity at ${width}px`).toBeGreaterThanOrEqual(
              geometry.identity.bottom - 1,
            );
            expect(geometry.attention.left, `attention inside row at ${width}px`).toBeGreaterThanOrEqual(
              geometry.row.left - 1,
            );
          }
          expect(geometry.manage.right, `Manage attention inside row at ${width}px`).toBeLessThanOrEqual(
            geometry.row.right + 1,
          );
        }
        await page.screenshot({ path: info.outputPath(`people-groups-${width}-${theme}.png`) });
      }
    }
  } finally {
    await app.close();
    owned.cleanup();
  }
});
