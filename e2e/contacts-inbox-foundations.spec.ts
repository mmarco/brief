import { test, expect, type Page, type Locator, type TestInfo } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile, launchBriefForTest } from './helpers/platformLaunch';
import { launchStockElectron } from './helpers/stockElectronLaunch';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { defaultSixWithQ3Files } from './helpers/gmailFixtureMail';
import { openContactDetails } from './helpers/contactDetails';
import { acquiredMediaRecord } from './helpers/mediaFixtures';
import { captureFinder, finderPaths } from './helpers/attachmentNames';

async function appearance(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.evaluate((value) => {
    localStorage.setItem('brief.appearance', value);
    window.dispatchEvent(new Event('brief:appearance-change'));
  }, theme);
  await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', theme);
}

async function captureMatrix(page: Page, control: Locator, info: TestInfo, name: string): Promise<void> {
  for (const width of [1440, 736, 358]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ['light', 'dark'] as const) {
      await appearance(page, theme);
      await control.scrollIntoViewIfNeeded();
      await control.focus();
      await expect(control).toBeFocused();
      await expect(control).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath(`${name}-${width}-${theme}.png`) });
    }
  }
}

function readState(profile: string, record: string): number | null {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return (
      (db.prepare('SELECT read FROM record_read_state WHERE record_id=?').pluck().get(record) as number | undefined) ??
      null
    );
  } finally {
    db.close();
  }
}

function mailState(profile: string, attachment: string, next?: 'failed' | 'pending'): string {
  const db = new Database(join(profile, 'brief.db'), { readonly: next === undefined });
  try {
    if (next) db.prepare('UPDATE gmail_attachment_downloads SET state=? WHERE attachment_id=?').run(next, attachment);
    return db
      .prepare('SELECT state FROM gmail_attachment_downloads WHERE attachment_id=?')
      .pluck()
      .get(attachment) as string;
  } finally {
    db.close();
  }
}

async function reopenContent(page: Page, id: string): Promise<void> {
  await page.evaluate(() => {
    location.hash = '/';
  });
  await expect(page.getByTestId('content-detail')).toHaveCount(0);
  await page.evaluate((recordId) => {
    location.hash = `/content/${encodeURIComponent(recordId)}`;
  }, id);
}

test('Contacts fields preserve native editing, error recovery and compact layout', async ({}, info) => {
  test.setTimeout(180_000);
  const owned = createTestProfile();
  const app = await launchBriefForTest({
    profileDir: owned.profileDir,
    fixtureEnv: { BRIEF_SETUP_FIXTURE: 'skipped' },
  });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    const contact = await page.evaluate(() => window.brief.createContact({ name: 'Pilot Contact', identities: [] }));
    await page.evaluate((id) => {
      location.hash = `/contact/${encodeURIComponent(id)}`;
    }, contact.contactId);
    await openContactDetails(page, contact.contactId);
    const name = page.getByTestId('contact-name-input');
    await expect(name).toHaveAccessibleName('Name in Brief');
    await expect(name).toHaveAttribute('maxlength', '120');
    await name.fill('Pilot Saved');
    await name.press('Enter');
    await expect
      .poll(() => page.evaluate(async (id) => (await window.brief.getContact(id))?.displayName, contact.contactId))
      .toBe('Pilot Saved');
    await name.fill('Unsaved text');
    await name.press('Escape');
    await expect(name).toHaveValue('Pilot Saved');
    await name.fill('Pilot Blur');
    await name.press('Tab');
    await expect
      .poll(() => page.evaluate(async (id) => (await window.brief.getContact(id))?.displayName, contact.contactId))
      .toBe('Pilot Blur');
    const relationship = page.getByTestId('relationship-input');
    await relationship.fill('Colleague');
    await relationship.press('Enter');
    expect(await relationship.evaluate((el) => document.getElementById(el.getAttribute('list')!)?.tagName)).toBe(
      'DATALIST',
    );
    await page.getByTestId('contact-attach').click();
    const identity = page.getByTestId('attach-identity-value');
    await identity.fill('invalid-address');
    await identity.press('Enter');
    await expect(page.getByTestId('attach-identity').getByRole('alert')).toContainText('not a valid email');
    await expect(identity).toHaveValue('invalid-address');
    // New associations fail on the pre-adoption baseline after the keyboard invariants above pass.
    await expect(name).toHaveAccessibleDescription(/leave it empty to use the automatic name/);
    await expect(identity).toHaveAccessibleDescription(/not a valid email/);
    await expect(identity).not.toHaveAttribute('aria-invalid', 'true');
    await identity.fill('pilot@example.test');
    await identity.press('Enter');
    await expect(page.getByTestId('attach-identity').getByRole('alert')).toHaveCount(0);
    await expect(identity).not.toHaveAttribute('aria-describedby');
    await expect(page.getByTestId('attach-identity-confirm')).toBeEnabled();
    await captureMatrix(page, identity, info, 'contacts');
    await page.setViewportSize({ width: 1440, height: 900 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
    await identity.scrollIntoViewIfNeeded();
    await expect(identity).toBeInViewport();
    await page.screenshot({ path: info.outputPath('contacts-zoom-200.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    await page.getByTestId('attach-identity').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(identity).toHaveCount(0);
    await expect(name).toHaveValue('Pilot Blur');
  } finally {
    await app.close();
    owned.cleanup();
  }
});

test('Inbox stars retain independent activation, shortcut and coarse targets', async ({}, info) => {
  test.setTimeout(180_000);
  const owned = createTestProfile();
  const app = await launchStockElectron(owned.profileDir, { BRIEF_GMAIL_FIXTURE: '1', BRIEF_SETUP_FIXTURE: 'skipped' });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    // Gmail signs in through the browser-session fixture with the removed gog fixture's default six.
    await connectGmailDefaultSix(app, page, owned.profileDir);
    await page.evaluate(() => {
      location.hash = '/inbox?source=gmail&mode=standard';
    });
    const item = page
      .locator('.brief-inbox__item')
      .filter({ has: page.getByTestId('inbox-row-more') })
      .first();
    const row = item.getByTestId('inbox-row');
    const more = item.getByTestId('inbox-row-more');
    const star = item.getByTestId('inbox-row-star');
    await expect(row).toBeVisible();
    const record = (await row.getAttribute('data-inbox-record'))!;
    const before = readState(owned.profileDir, record);
    const date = item.locator('.inbox-row__date');
    // At rest More and an unset star take no space: the date sits at the end edge (unify-inbox-stars D7). The window
    // can open under the system pointer, so park the pointer off the rows first.
    await page.mouse.move(0, 0);
    await expect(more).toBeHidden();
    await expect(star).toBeHidden();
    const restDate = (await date.boundingBox())!;
    const restHeight = (await item.boundingBox())!.height;
    const sources = page.getByTestId('inbox-sources');
    expect(await sources.evaluate((button) => getComputedStyle(button).borderTopColor)).toBe(
      await sources.evaluate((button) => {
        const mark = document.createElement('span');
        button.append(mark);
        mark.style.color = 'var(--brief-outline)';
        const color = getComputedStyle(mark).color;
        mark.remove();
        return color;
      }),
    );
    await row.hover();
    await expect(star).toBeVisible();
    await expect(more).toBeVisible();
    // Under the pointer the star and More show at the end edge and the date moves toward the start; the row's
    // height does not change.
    const dateBox = (await date.boundingBox())!;
    expect(dateBox.x + dateBox.width).toBeLessThan(restDate.x + restDate.width);
    expect((await item.boundingBox())!.height).toBe(restHeight);
    await expect(star).toHaveAccessibleName('Star');
    await more.press('Enter');
    await expect(page.getByRole('menu').getByTestId('inbox-row-star')).toHaveCount(0);
    await page.keyboard.press('Escape');
    // Escape gives focus back to More once the menu has closed; the star is pressed after that.
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(more).toBeFocused();
    await star.press('Enter');
    await expect(star).toBeFocused();
    await expect(item.locator('.brief-star-button--set')).toBeVisible();
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(star).toHaveAccessibleName('Remove star');
    await star.press('Enter');
    await expect(item.locator('.brief-star-button--set')).toHaveCount(0);
    expect(await date.boundingBox()).toEqual(dateBox);
    expect(readState(owned.profileDir, record)).toBe(before);
    expect(page.url()).not.toContain('record=');
    expect(Math.round((await more.boundingBox())!.width)).toBe(28);
    expect(Math.round((await more.boundingBox())!.height)).toBe(28);
    await captureMatrix(page, more, info, 'inbox-star');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await expect.poll(() => page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    expect((await more.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await star.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    expect((await star.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await star.boundingBox())!.x + (await star.boundingBox())!.width).toBeLessThan(
      (await more.boundingBox())!.x,
    );
    const geometry = await star.evaluate((button) => {
      const a = button.getBoundingClientRect();
      const row = button.closest('.brief-inbox__item')!.querySelector('[data-testid="inbox-row"]')!;
      // The row's two lines (compact-inbox-density-and-controls D1).
      const regions = [...row.querySelectorAll('.inbox-row__line1 > *, .inbox-row__line2 > *')];
      return {
        rowClass: row.className,
        row: row.getBoundingClientRect().toJSON(),
        parent: row.parentElement!.getBoundingClientRect().toJSON(),
        sizing: getComputedStyle(row).boxSizing,
        minimum: getComputedStyle(row).minWidth,
        padding: getComputedStyle(row).paddingRight,
        star: a.toJSON(),
        regions: regions.map((region) => ({
          className: region.className,
          rect: region.getBoundingClientRect().toJSON(),
        })),
        overlaps: regions
          .filter((region) => {
            const b = region.getBoundingClientRect();
            const line = region.closest('.inbox-row__line2');
            const right = line
              ? Math.min(b.right, line.getBoundingClientRect().right - parseFloat(getComputedStyle(line).paddingRight))
              : b.right;
            return b.left < a.right && right > a.left && b.top < a.bottom && b.bottom > a.top;
          })
          .map((region) => region.className),
      };
    });
    expect(geometry.overlaps, JSON.stringify(geometry)).toEqual([]);
    await star.click();
    await expect(item.locator('.brief-star-button--set')).toBeVisible();
    expect(readState(owned.profileDir, record)).toBe(before);
    expect(page.url()).not.toContain('record=');
    await star.click();
    await expect(item.locator('.brief-star-button--set')).toHaveCount(0);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await cdp.detach();
    await page.setViewportSize({ width: 1440, height: 900 });
    await row.click();
    // A mail reader shows one star, the selected message's, in its sender line (unify-inbox-reader-headers D3, #302).
    const readerStar = page
      .locator('[data-selected-email-actions]')
      .getByRole('group', { name: 'Message actions' })
      .getByRole('button', { name: 'Star', exact: true });
    await expect(readerStar).toBeVisible();
    await readerStar.focus();
    await readerStar.press('s');
    await expect(readerStar).toHaveAttribute('aria-pressed', 'true');
    await readerStar.press('Space');
    await expect(readerStar).toHaveAttribute('aria-pressed', 'false');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
    await expect(readerStar).toBeInViewport();
    await page.screenshot({ path: info.outputPath('inbox-star-zoom-200.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
  } finally {
    await app.close();
    owned.cleanup();
  }
});

test('Mail file actions retain exact native activation and disconnected recovery', async ({}, info) => {
  test.setTimeout(180_000);
  const owned = createTestProfile();
  const app = await launchStockElectron(owned.profileDir, { BRIEF_GMAIL_FIXTURE: '1', BRIEF_SETUP_FIXTURE: 'skipped' });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    // The default six with report.pdf on "Q3 launch sync", as the removed in-process Gmail fixture held it.
    await connectGmailDefaultSix(app, page, owned.profileDir, defaultSixWithQ3Files());
    await expect
      .poll(
        () => {
          try {
            return acquiredMediaRecord(owned.profileDir, 'gmail').id;
          } catch {
            return '';
          }
        },
        { timeout: 60_000 },
      )
      .not.toBe('');
    const record = acquiredMediaRecord(owned.profileDir, 'gmail');
    await captureFinder(app);
    await page.evaluate((id) => {
      location.hash = `/content/${encodeURIComponent(id)}`;
    }, record.id);
    // A mail file is a chip whose File actions menu holds Reveal and Save a copy (unify-inbox-reader-headers D4, #302).
    const file = page.locator(`.mail-attachment-chips li[data-attachment-id="${record.attachment}"]`);
    const revealName = process.platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder';
    const save = file.getByRole('button', { name: 'File actions', exact: true });
    /** The keyboard path to a file action: the chip's menu, then its item. */
    const choose = async (item: string, key: 'Enter' | 'Space'): Promise<void> => {
      await save.press(key);
      await page.getByRole('menuitem', { name: item, exact: true }).press('Enter');
    };
    await expect(save).toBeVisible();
    await choose(revealName, 'Enter');
    await expect.poll(async () => (await finderPaths(app)).length).toBe(1);
    const original = readFileSync((await finderPaths(app))[0]!);
    const destination = join(owned.profileDir, 'pilot-copy.bin');
    await app.evaluate(({ dialog }, filePath) => {
      const state = globalThis as typeof globalThis & { pilotSaveCalls: number };
      state.pilotSaveCalls = 0;
      dialog.showSaveDialog = (async () => {
        state.pilotSaveCalls++;
        return { canceled: false, filePath };
      }) as unknown as typeof dialog.showSaveDialog;
    }, destination);
    await choose('Save a copy', 'Space');
    await expect.poll(() => existsSync(destination)).toBe(true);
    expect(readFileSync(destination).equals(original)).toBe(true);
    expect(
      await app.evaluate(() => (globalThis as typeof globalThis & { pilotSaveCalls: number }).pilotSaveCalls),
    ).toBe(1);
    await expect(save).toHaveAccessibleDescription(/\S/);
    await captureMatrix(page, save, info, 'mail-files');
    await page.setViewportSize({ width: 1440, height: 900 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
    await save.scrollIntoViewIfNeeded();
    await expect(save).toBeInViewport();
    await page.screenshot({ path: info.outputPath('mail-files-zoom-200.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    // Seed transfer states only in this owned fixture profile; dispatch through the real UI and main handlers.
    mailState(owned.profileDir, record.attachment, 'failed');
    await reopenContent(page, record.id);
    const availableRetry = page.getByRole('button', { name: 'Retry download', exact: true }).first();
    await expect(availableRetry).toBeEnabled();
    await availableRetry.focus();
    expect(mailState(owned.profileDir, record.attachment)).toBe('failed');
    await availableRetry.press('Enter');
    await expect.poll(() => mailState(owned.profileDir, record.attachment), { timeout: 30_000 }).toBe('downloaded');
    await page.evaluate(
      (accountId) => window.brief.disconnectConnector('gmail', { retention: 'keep', accountId }),
      record.account,
    );
    mailState(owned.profileDir, record.attachment, 'pending');
    await reopenContent(page, record.id);
    const cancel = page.getByRole('button', { name: 'Cancel download', exact: true }).first();
    await cancel.press('Space');
    await expect.poll(() => mailState(owned.profileDir, record.attachment)).toBe('cancelled');
    const retry = page.getByRole('button', { name: 'Reconnect to retry', exact: true }).first();
    await expect(retry).toBeDisabled();
    await retry.press('Enter');
    await expect(retry).toBeDisabled();
    expect((await finderPaths(app)).length).toBe(1);
  } finally {
    await app.close();
    owned.cleanup();
  }
});
