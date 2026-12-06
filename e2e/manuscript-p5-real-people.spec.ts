/** P5 People acceptance against a disposable copy of the owned real snapshot. */
import { test, expect, _electron as electron } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { openContactDetails } from './helpers/contactDetails';

const snapshot = process.env.BRIEF_MANUSCRIPT_PROFILE;
const flags = [
  'BRIEF_GMAIL_FIXTURE',
  'BRIEF_IMESSAGE_FIXTURE',
  'BRIEF_APPLE_MAIL_FIXTURE',
  'BRIEF_APPLE_NOTES_FIXTURE',
  'BRIEF_CONTACTS_FIXTURE',
];
const bundle = join(homedir(), 'Library', 'Application Support', 'Brief-Dev', 'Brief-Dev.app');
const cdhash = (): string => {
  const result = spawnSync('codesign', ['-dvvv', bundle], { encoding: 'utf8' });
  return /CDHash=([0-9a-f]+)/.exec(result.stdout + result.stderr)?.[1] ?? '';
};
const sql = (db: string, query: string): string =>
  execFileSync('/usr/bin/sqlite3', ['-readonly', db, query], { encoding: 'utf8' }).trim();

test('P5 People uses actual list, history, card links and disposable identity corrections', async () => {
  test.skip(!snapshot, 'Set BRIEF_MANUSCRIPT_PROFILE to an owned real-data snapshot');
  test.setTimeout(120_000);
  for (const flag of flags) expect(process.env[flag]).toBeUndefined();
  const prepared = snapshot!;
  const meta = JSON.parse(readFileSync(join(prepared, 'snapshot-summary.json'), 'utf8')) as {
    createdAt: string;
    schema: number;
  };
  const evidence = join(prepared, 'evidence');
  const run = mkdtempSync(join(tmpdir(), 'brief-manuscript-p5-run-'));
  const originalHash = cdhash();
  expect(originalHash).not.toBe('');
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  let zoomApp: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    cpSync(join(prepared, 'brief.db'), join(run, 'brief.db'));
    if (existsSync(join(prepared, 'preferences.json')))
      cpSync(join(prepared, 'preferences.json'), join(run, 'preferences.json'));
    if (existsSync(join(prepared, 'source-files')))
      cpSync(join(prepared, 'source-files'), join(run, 'source-files'), { recursive: true });
    app = await launchServices(run, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.evaluate(() => document.fonts.ready);
    const chatsBefore = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    const first = await page.evaluate(() => window.brief.listContactsPage({ limit: 100, filter: 'people' }));
    expect(first.total).toBeGreaterThan(100);
    expect(first.counts.all).toBeGreaterThan(first.counts.people);
    await page.evaluate(() => {
      location.hash = '/contacts';
    });
    await expect(page.getByTestId('people-list-page')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'People', exact: true })).toBeVisible();
    const listRailWidth = await page
      .locator('.brief-people__rail')
      .evaluate((element) => element.getBoundingClientRect().width);
    expect(Math.abs(listRailWidth - 380)).toBeLessThanOrEqual(2);
    await expect(page.locator('.contact-list__item').first()).toBeVisible();
    const listTitleSize = await page
      .locator('.brief-people .page__title')
      .evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    const listAvatarWidth = await page
      .locator('.contact-list__item .avatar')
      .first()
      .evaluate((element) => element.getBoundingClientRect().width);
    const listPadding = await page
      .locator('.brief-people__primary')
      .evaluate((element) => parseFloat(getComputedStyle(element).paddingLeft));
    expect(listTitleSize).toBe(24); // List title, 24px, the same as the Inbox heading
    expect(Math.abs(listAvatarWidth - 40)).toBeLessThanOrEqual(2);
    expect(listPadding).toBe(40);
    await page.screenshot({ path: join(evidence, 'p5-people-list-1440x900.png') });

    // Filters are complete server queries. A late People request must not
    // overwrite the selected service/all results.
    await page.getByRole('button', { name: /^Services \(/ }).click();
    await expect(page.locator('.brief-people__list-heading')).toContainText('service');
    const services = await page.evaluate(() => window.brief.listContactsPage({ limit: 50, filter: 'services' }));
    expect(services.total).toBeGreaterThan(0);
    await expect(page.locator('.contact-list__item').first()).toBeVisible();
    await page.getByRole('button', { name: /^All \(/ }).click();
    await expect(page.locator('.brief-people__list-heading')).toContainText('Contact');
    await page.getByRole('button', { name: /^People \(/ }).click();
    await expect(page.locator('.contact-list__item').first()).toBeVisible();

    // Real list pages hold at most 50 Contacts, and Back restores the page and the selected row.
    await expect(page.getByTestId('page-label')).toContainText('Page 1 of ');
    await page.getByTestId('page-next').click();
    await expect(page.getByTestId('page-label')).toContainText('Page 2 of ');
    expect(await page.locator('.contact-list__item').count()).toBeLessThanOrEqual(50);
    const pageTwoLabel = await page.getByTestId('page-label').innerText();
    const selected = page.locator('.contact-list__link').last();
    const selectedName = await selected.locator('.contact-list__name').innerText();
    const selectedId = await selected.getAttribute('data-contact-id');
    expect(selectedId).not.toBeNull();
    await selected.click();
    await expect(page.getByTestId('people-detail-page')).toBeVisible();
    await expect(page.locator('.contact-header__name')).toHaveText(selectedName);
    const detailRailWidth = await page
      .locator('.brief-contact__rail')
      .evaluate((element) => element.getBoundingClientRect().width);
    expect(Math.abs(detailRailWidth - 400)).toBeLessThanOrEqual(2);
    const detailTitleSize = await page
      .locator('.contact-header__name')
      .evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    const profileAvatarWidth = await page
      .locator('.contact-header__profile .avatar')
      .evaluate((element) => element.getBoundingClientRect().width);
    expect(detailTitleSize).toBe(40); // Display, 30pt (tighten-manuscript-design)
    expect(Math.abs(profileAvatarWidth - 64)).toBeLessThanOrEqual(2); // DESIGN.md Avatars: 64px in the Contact header
    await expect(page.getByTestId('contact-content')).toBeVisible();
    await page.screenshot({ path: join(evidence, 'p5-people-detail-1440x900.png') });
    await page
      .getByRole('link', { name: /^People\b/ })
      .last()
      .click();
    await expect(page.getByTestId('people-list-page')).toBeVisible();
    const returned = page
      .locator('.contact-list__link')
      .filter({ has: page.locator('.contact-list__name', { hasText: selectedName }) });
    await expect(returned).toBeVisible();
    await expect(returned).toBeFocused();
    await expect(page.getByTestId('page-label')).toHaveText(pageTwoLabel);
    expect(await page.locator('.contact-list__item').count()).toBeLessThanOrEqual(50);

    await page.getByRole('button', { name: /^Services \(/ }).click();
    await expect(page.locator('.brief-people__list-heading')).toContainText('service');
    const serviceLink = page.locator('.contact-list__link').first();
    const serviceId = await serviceLink.getAttribute('data-contact-id');
    expect(serviceId).not.toBeNull();
    await serviceLink.click();
    await expect(page.getByTestId('people-detail-page')).toBeVisible();
    await page
      .getByRole('link', { name: /^People\b/ })
      .last()
      .click();
    await expect(page.getByRole('button', { name: /^Services \(/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-contact-id="' + serviceId + '"]')).toBeFocused();

    // A source card still resolves to the consolidated Contact.
    const appleCard = sql(
      join(prepared, 'brief.db'),
      'SELECT a.record_id FROM apple_contacts_cards a JOIN contact_source_cards c ON c.record_id=a.record_id LIMIT 1',
    );
    expect(appleCard).not.toBe('');
    await page.evaluate((id) => {
      location.hash = '/content?tab=apple-cards&record=' + encodeURIComponent(id);
    }, appleCard);
    await expect(page.getByRole('region', { name: 'Apple card detail' })).toBeVisible();
    await page.getByRole('link', { name: 'View Contact in Brief' }).click();
    await expect(page.getByTestId('people-detail-page')).toBeVisible();

    // Use a real Contact with history; changing kind is confined to the copy.
    const withHistory = first.items.find((item) => item.contentCount > 0 && item.kind === 'person');
    expect(withHistory).toBeDefined();
    await page.evaluate(() => {
      location.hash = '/contacts';
    });
    await expect(page.getByTestId('people-list-page')).toBeVisible();
    await page.locator('.contact-list__link[data-contact-id="' + withHistory!.id + '"]').click();
    await expect(page.locator('.contact-header__name')).toHaveText(withHistory!.displayName);
    // The conversation opens at the newest record; the old Message form stays gone (polish-manuscript-red-screens).
    await expect(page.locator('.contact-conversation__record').first()).toBeVisible();
    await expect(page.getByRole('form', { name: 'Message ' + withHistory!.displayName })).toHaveCount(0);
    // Person or Service is in the Contact details pane, behind the header's Edit (add-contact-ask-and-reply D144).
    await openContactDetails(page, withHistory!.id);
    await expect(
      page.getByRole('group', { name: 'Person or Service' }).getByRole('button', { name: 'Service', exact: true }),
    ).toBeVisible();
    await page
      .getByRole('group', { name: 'Person or Service' })
      .getByRole('button', { name: 'Service', exact: true })
      .click();
    await expect(
      page.getByRole('group', { name: 'Person or Service' }).getByRole('button', { name: 'Service', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await page
      .getByRole('link', { name: /^People\b/ })
      .last()
      .click();
    await expect(page.getByTestId('people-list-page')).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'People (' + (first.counts.people - 1).toLocaleString() + ')' }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Services (' + (first.counts.services + 1).toLocaleString() + ')' }),
    ).toBeVisible();
    await page.evaluate((id) => {
      location.hash = '/contact/' + encodeURIComponent(id);
    }, withHistory!.id);
    await openContactDetails(page, withHistory!.id);
    await expect(
      page.getByRole('group', { name: 'Person or Service' }).getByRole('button', { name: 'Service', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await page
      .getByRole('group', { name: 'Person or Service' })
      .getByRole('button', { name: 'Person', exact: true })
      .click();
    await expect(
      page.getByRole('group', { name: 'Person or Service' }).getByRole('button', { name: 'Person', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => window.brief.listChats({ cursor: null }))).toEqual(chatsBefore);

    // Read existing profile variants without inventing a name or a history.
    let emptyContact: typeof withHistory | undefined;
    let namedContact: typeof withHistory | undefined;
    let contactCursor: string | null = null;
    for (let index = 0; index < 15 && (!emptyContact || !namedContact); index++) {
      const pageOfContacts = await page.evaluate(
        (cursor) => window.brief.listContactsPage({ limit: 100, filter: 'all', ...(cursor ? { cursor } : {}) }),
        contactCursor,
      );
      emptyContact ??= pageOfContacts.items.find((item) => item.contentCount === 0);
      if (index > 0)
        namedContact ??= pageOfContacts.items.find(
          (item) => item.nameKnown && item.contentCount > 0 && item.id !== withHistory!.id,
        );
      contactCursor = pageOfContacts.nextCursor;
      if (!contactCursor) break;
    }
    expect(emptyContact).toBeDefined();
    expect(namedContact).toBeDefined();
    await page.evaluate((id) => {
      location.hash = '/contact/' + encodeURIComponent(id);
    }, namedContact!.id);
    await expect(page.locator('.contact-header__name')).toHaveText(namedContact!.displayName);
    // Only the source chips sit above the conversation; they never crowd it out.
    const historyHeaderHeight = await page
      .locator('.contact-conversation__header')
      .evaluate((element) => element.getBoundingClientRect().height);
    expect(historyHeaderHeight).toBeLessThan(150);
    await expect(page.locator('.contact-content__filters')).toHaveCount(0);
    await page.screenshot({ path: join(evidence, 'p5-people-detail-named-1440x900.png') });
    await page.evaluate((id) => {
      location.hash = '/contact/' + encodeURIComponent(id);
    }, withHistory!.id);
    await expect(page.locator('.contact-header__name')).toHaveText(withHistory!.displayName);
    await openContactDetails(page, withHistory!.id);
    await page.getByRole('button', { name: 'Merge with…' }).click();
    await page.getByPlaceholder('Search Contacts').fill(namedContact!.displayName);
    await expect(page.getByRole('button', { name: namedContact!.displayName, exact: true })).toBeVisible();
    await page.evaluate((id) => {
      location.hash = '/contact/' + encodeURIComponent(id);
    }, emptyContact!.id);
    await expect(page.locator('.contact-header__name')).toHaveText(emptyContact!.displayName);
    await expect(page.locator('.contact-conversation__empty')).toBeVisible();
    await page.locator('.contact-conversation__empty').scrollIntoViewIfNeeded();
    await expect(page.locator('.contact-conversation__empty')).toBeInViewport();
    await page.screenshot({ path: join(evidence, 'p5-people-detail-empty-1440x900.png') });
    const redirectedId = sql(join(prepared, 'brief.db'), 'SELECT old_contact_id FROM contact_id_redirects LIMIT 1');
    expect(redirectedId).not.toBe('');
    await page.evaluate((id) => {
      location.hash = '/contact/' + encodeURIComponent(id);
    }, redirectedId);
    await expect.poll(() => page.evaluate(() => location.hash)).not.toContain(redirectedId);
    await expect(page.getByTestId('people-detail-page')).toBeVisible();
    await page.screenshot({ path: join(evidence, 'p5-people-detail-redirected-1440x900.png') });

    for (const [width, height] of [
      [1280, 800],
      [1024, 720],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => {
        location.hash = '/contacts';
      });
      await expect(page.getByTestId('people-list-page')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: join(evidence, 'p5-people-list-' + width + 'x' + height + '.png') });
      await page.evaluate((id) => {
        location.hash = '/contact/' + encodeURIComponent(id);
      }, withHistory!.id);
      await expect(page.getByTestId('contact-content')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await openContactDetails(page, withHistory!.id);
      const correction = page
        .getByRole('group', { name: 'Person or Service' })
        .getByRole('button', { name: 'Service', exact: true });
      await correction.scrollIntoViewIfNeeded();
      await correction.focus();
      await expect(correction).toBeFocused();
      await expect(correction).toBeInViewport();
      await page.screenshot({ path: join(evidence, 'p5-people-detail-' + width + 'x' + height + '.png') });
    }
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(() => {
      localStorage.setItem('brief.appearance', 'system');
      window.dispatchEvent(new Event('brief:appearance-change'));
    });
    await page.screenshot({ path: join(evidence, 'p5-people-detail-dark-corrections-1024.png') });
    await page.locator('.brief-contact__layout').evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(page.locator('.contact-header__name')).toBeInViewport();
    await page.screenshot({ path: join(evidence, 'p5-people-detail-dark-1024.png') });
    await app.close();
    app = undefined;

    // Native zoom uses a second stock Electron launch on this same disposable
    // profile after LaunchServices has closed, never the user's live profile.
    zoomApp = await electron.launch({ args: ['.', '--user-data-dir=' + run], env: { ...process.env } });
    const zoomPage = await zoomApp.firstWindow();
    await zoomPage.waitForFunction(() => Boolean(window.brief));
    await zoomApp.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setContentSize(1440, 900);
      window.webContents.setZoomFactor(2);
    });
    await expect.poll(() => zoomPage.evaluate(() => innerWidth)).toBe(720);
    await zoomPage.evaluate((id) => {
      location.hash = '/contact/' + encodeURIComponent(id);
    }, withHistory!.id);
    await expect(zoomPage.getByTestId('people-detail-page')).toBeVisible();
    expect(await zoomPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await openContactDetails(zoomPage, withHistory!.id);
    const zoomCorrection = zoomPage
      .getByRole('group', { name: 'Person or Service' })
      .getByRole('button', { name: 'Service', exact: true });
    await zoomCorrection.scrollIntoViewIfNeeded();
    await zoomCorrection.focus();
    await expect(zoomCorrection).toBeFocused();
    await expect(zoomCorrection).toBeInViewport();
    await zoomPage.screenshot({ path: join(evidence, 'p5-people-detail-native-zoom-corrections.png') });
    await zoomPage.locator('.brief-contact__layout').evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(zoomPage.locator('.contact-header__name')).toBeInViewport();
    await zoomPage.screenshot({ path: join(evidence, 'p5-people-detail-native-zoom.png') });

    // Inject a read failure only in this disposable Electron process to
    // capture the real renderer's error state without editing source records.
    await zoomApp.evaluate(({ BrowserWindow, ipcMain }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.webContents.setZoomFactor(1);
      window.setContentSize(1440, 900);
      ipcMain.removeHandler('brief:getContact');
      ipcMain.handle('brief:getContact', () => {
        throw new Error('Contact read unavailable');
      });
    });
    await zoomPage.evaluate(() => {
      location.hash = '/contact/p5-error-state';
    });
    await expect(zoomPage.getByText('Contact read unavailable')).toBeVisible();
    await zoomPage.screenshot({ path: join(evidence, 'p5-people-detail-error-1440x900.png') });
    await zoomApp.close();
    zoomApp = undefined;
    expect(cdhash()).toBe(originalHash);
    writeFileSync(
      join(evidence, 'p5-people-summary.json'),
      JSON.stringify(
        {
          snapshotAt: meta.createdAt,
          schema: meta.schema,
          sourceCounts: first.counts,
          listRailWidth,
          detailRailWidth,
          listTitleSize,
          detailTitleSize,
          listAvatarWidth,
          profileAvatarWidth,
          listPadding,
          pagedBeyond100: true,
          boundedRenderedRows: true,
          filters: ['people', 'services', 'all'],
          backFocusRestored: true,
          realCardToContact: true,
          realHistory: true,
          correctionOnDisposableCopy: true,
          mergePickerBeyondFirst100: true,
          profileStates: ['loaded', 'named', 'no-history', 'redirected', 'error'],
          compact: [1280, 1024],
          nativeZoom: 2,
          noNewChats: true,
          bundleHashUnchanged: true,
        },
        null,
        2,
      ) + '\n',
      { mode: 0o600 },
    );
  } finally {
    await zoomApp?.close();
    await app?.close();
    rmSync(run, { recursive: true, force: true });
  }
});

test('P5 long Contact names wrap in list and profile at compact widths', async ({}, testInfo) => {
  test.setTimeout(90_000);
  const run = mkdtempSync(join(tmpdir(), 'brief-manuscript-p5-long-name-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(run, { BRIEF_GMAIL_FIXTURE: '1', BRIEF_NOTESTORE_PATH: join(run, 'absent') });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.evaluate(() => window.brief.connectConnector('gmail'));
    await expect
      .poll(() =>
        page.evaluate(
          async () => (await window.brief.inspectionSummaries()).find((source) => source.source === 'gmail')?.phase,
        ),
      )
      .toBe('complete');
    // The Contact projection runs after the import completes; 5 s was not always enough.
    await expect
      .poll(
        () =>
          page.evaluate(async () => (await window.brief.listContactsPage({ limit: 100, filter: 'all' })).items.length),
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
    const first = await page.evaluate(() => window.brief.listContactsPage({ limit: 100, filter: 'all' }));
    const id = first.items[0]?.id;
    expect(id).toBeDefined();
    const longName = 'A'.repeat(180) + ' With a long unbroken surname ' + 'B'.repeat(180);
    // Establish a user-named Contact before injecting an oversized legacy title.
    // The name resolver requires a matching local identity for the official title.
    await page.evaluate(
      (contactId) => window.brief.updateContactProfile(contactId, { name: 'Long name layout test' }),
      id!,
    );
    const db = new Database(join(run, 'brief.db'));
    try {
      db.prepare('UPDATE contacts SET display_name=? WHERE id=?').run(longName, id);
      const renamed = db
        .prepare(
          "UPDATE contact_identities SET display_name=? WHERE contact_id=? AND identity_kind='local' AND name_source='user'",
        )
        .run(longName, id);
      expect(renamed.changes).toBe(1);
    } finally {
      db.close();
    }
    for (const width of [1440, 1024, 720]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => {
        location.hash = '/contacts?filter=all';
      });
      await expect(page.locator('.contact-list__name', { hasText: longName })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.evaluate((contactId) => {
        location.hash = '/contact/' + encodeURIComponent(contactId);
      }, id);
      await expect(page.locator('.contact-header__name')).toHaveText(longName);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath('p5-long-name-' + width + '.png') });
    }
  } finally {
    await app?.close();
    rmSync(run, { recursive: true, force: true });
  }
});
