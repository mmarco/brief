/**
 * Knowledge keeps selected files in one pane and opens only verified PDFs in the embedded viewer. Gmail goes through
 * the browser session and the fixture Gmail web app (add-browser-session-sources task 17.1): a message with files of
 * the shared media corpus is in the fixture Gmail before the Google sign-in.
 */
import { test, expect, _electron as electron, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, fixtureFile } from './helpers/gmailFixtureMail';
import { launchServices } from './helpers/launchServices';
import { createTestProfile } from './helpers/profileOwnership';
import { settledInboxFixtures } from './helpers/inbox';

/** Stock Electron on macOS and Linux; the Windows launcher on Windows. */
const launch = async (profile: string, root: string) => {
  const env = { BRIEF_GMAIL_FIXTURE: '1' };
  return process.platform === 'win32'
    ? launchServices(profile, env)
    : electron.launch({ args: ['.', `--user-data-dir=${profile}`], env: { ...process.env, ...env }, timeout: 30_000 });
};

const MEDIA = join(process.cwd(), 'src', 'connectors', 'testing', 'media');

/** Signs in to Google with one message that carries a PNG and a 2-page PDF of the shared media corpus. */
async function connectMediaMail(app: Awaited<ReturnType<typeof launch>>, page: Page, profile: string): Promise<void> {
  await connectGoogleFixture(app, page, profile, undefined, {
    beforeSignIn: () =>
      addGmailMessages(app, [
        {
          id: '18c00000000002a1',
          from: '"Fixture Media" <media@fixture.example>',
          subject: 'UAT media',
          text: 'UAT media: owned synthetic files.\n',
          minutesAgo: 2,
          files: [
            fixtureFile('photo.png', 'image/png', readFileSync(join(MEDIA, 'photo.png'))),
            fixtureFile('document.pdf', 'application/pdf', readFileSync(join(MEDIA, 'formats', 'document.pdf'))),
          ],
        },
      ]),
  });
}

const go = (page: Page, hash: string) =>
  page.evaluate((target) => {
    location.hash = target;
  }, hash);

async function guestEvaluate<T>(app: Awaited<ReturnType<typeof launch>>, script: string): Promise<T | null> {
  return app.evaluate(async ({ webContents }, code) => {
    for (const contents of webContents.getAllWebContents()) {
      if (contents.isDestroyed()) continue;
      try {
        const result = await contents.executeJavaScript(
          `document.documentElement.classList.contains('brief-pdf-knowledge') ? (${code}) : null`,
        );
        if (result !== null) return result as T;
      } catch {
        /* Other web contents can disappear during the check. */
      }
    }
    return null;
  }, script);
}

async function footerStaysOutsideDocumentScroll(app: Awaited<ReturnType<typeof launch>>): Promise<boolean> {
  return (
    (await guestEvaluate<boolean>(
      app,
      `(() => {
          const footer = document.querySelector('#briefFooter');
          const documentPane = document.querySelector('#viewerContainer');
          if (!footer || !documentPane) return false;
          const first = footer.getBoundingClientRect();
          const documentBounds = documentPane.getBoundingClientRect();
          documentPane.scrollTop += 100;
          const second = footer.getBoundingClientRect();
          return first.height >= 20 && first.top >= 0 && first.bottom <= innerHeight + 1 &&
            documentBounds.bottom <= first.top + 2 && Math.abs(first.top - second.top) < 1;
        })()`,
    )) ?? false
  );
}

async function pageControlsWork(app: Awaited<ReturnType<typeof launch>>): Promise<boolean | null> {
  return guestEvaluate<boolean>(
    app,
    `(() => {
      const viewer = window.PDFViewerApplication?.pdfViewer;
      const previous = document.querySelector('#briefFooter #previous');
      const next = document.querySelector('#briefFooter #next');
      const fit = document.querySelector('#briefFooter #briefFitWidth');
      if (!previous || !next || !fit || viewer?.pagesCount !== 2) return false;
      viewer.currentPageNumber = 1;
      const firstPage = previous.disabled && !next.disabled;
      next.click();
      const lastPage = viewer.currentPageNumber === 2 && !previous.disabled && next.disabled;
      previous.click();
      fit.click();
      return firstPage && lastPage && viewer.currentPageNumber === 1 && viewer.currentScaleValue === 'page-width';
    })()`,
  );
}

test('Knowledge previews acquired and added PDFs and keeps fallback file actions', async () => {
  test.setTimeout(180_000);
  const owned = createTestProfile();
  const dir = owned.root;
  const profile = owned.profileDir;
  const pdf = join(process.cwd(), 'seeds', 'obsidian-fixture', 'vault', '_attachments', 'report.pdf');
  const textFile = join(dir, 'preview-fallback.txt');
  writeFileSync(textFile, 'The original file remains available without a PDF preview.\n');
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(profile, dir);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await connectMediaMail(app, page, profile);
    await settledInboxFixtures(page, ['gmail']);
    await go(page, '#/knowledge');
    await page.getByRole('button', { name: 'UAT media, 2 files' }).click();
    const attached = page.locator('.knowledge-row__open').filter({ hasText: 'document.pdf' }).first();
    await attached.click();
    await expect(page.getByTestId('knowledge-file-preview')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open source message' })).toBeVisible();
    // The file uses the shared reader header: source line, then the filename as the title, then one origin line.
    const frame = page.getByTestId('knowledge-detail').getByTestId('conversation-reader-frame');
    await expect(page.getByRole('complementary', { name: 'Source message' })).toBeVisible();
    await page.getByRole('button', { name: 'Hide message' }).click();
    await expect(page.getByTestId('knowledge-file-preview')).toBeVisible();
    await page.getByRole('button', { name: 'Show message' }).click();
    await expect(frame.locator('.reader-pane-title')).toHaveText('document.pdf');
    await expect(
      frame.getByTestId('knowledge-file-origin').getByRole('button', { name: 'Open source message' }),
    ).toBeVisible();
    await expect(frame.getByTestId('reader-header-end').getByRole('button', { name: 'Close reader' })).toBeVisible();
    await expect(page.getByTestId('knowledge-file-origin').locator('.brief-icon')).toHaveCount(0);
    const searchDetails = page.getByTestId('knowledge-search-details');
    await searchDetails.locator('summary').click();
    await expect(searchDetails.getByRole('heading', { name: 'Document details' })).toBeVisible();
    await expect(searchDetails.getByRole('heading', { name: /Page search details/ })).toBeVisible();
    await expect(page.getByTestId('knowledge-pdf-host')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => footerStaysOutsideDocumentScroll(app!), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => pageControlsWork(app!), { timeout: 30_000 }).toBe(true);
    await expect(page.locator('.knowledge-row--selected').filter({ hasText: 'document.pdf' })).toBeVisible();
    await expect
      .poll(
        () =>
          guestEvaluate<boolean>(
            app!,
            `(() => {
      PDFViewerApplication.pdfViewer.currentScale = 1.75;
      const pane = document.querySelector('#viewerContainer');
      pane.scrollTop = 220;
      pane.dispatchEvent(new Event('scroll'));
      return pane.scrollTop > 50;
    })()`,
          ),
        { timeout: 30_000 },
      )
      .toBe(true);
    await page.waitForTimeout(350);
    await page.getByRole('button', { name: 'Open source message' }).click();
    await expect(page.getByRole('button', { name: 'Back to file' })).toBeVisible();
    await page.getByRole('button', { name: 'Back to file' }).click();
    await expect(page.getByTestId('knowledge-pdf-host')).toBeVisible();
    await expect
      .poll(
        () =>
          guestEvaluate<boolean>(
            app!,
            `(() => {
      const pane = document.querySelector('#viewerContainer');
      return PDFViewerApplication.pdfViewer.currentScale > 1.6 && pane.scrollTop > 50;
    })()`,
          ),
        { timeout: 30_000 },
      )
      .toBe(true);
    await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith('file:'));
      if (!main) throw Error('Missing Brief window');
      main.webContents.setZoomFactor(2);
    });
    await expect(page.getByRole('button', { name: 'Open source message' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'File actions' })).toBeVisible();
    await expect.poll(() => footerStaysOutsideDocumentScroll(app!), { timeout: 30_000 }).toBe(true);
    await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith('file:'));
      if (!main) throw Error('Missing Brief window');
      main.webContents.setZoomFactor(1);
    });
    await page.setViewportSize({ width: 390, height: 844 });
    const toggle = page.getByRole('button', { name: 'Show message', exact: true });
    await toggle.click();
    await expect(page.getByRole('dialog', { name: 'Source message' })).toBeVisible();
    const dialog = page.getByRole('dialog', { name: 'Source message' });
    await dialog.getByRole('button', { name: 'Close message pane' }).focus();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(toggle).toBeFocused();
    await expect(page.getByRole('button', { name: 'Open source message' })).toBeVisible();
    await page.getByRole('button', { name: 'File actions' }).click();
    await expect(page.getByRole('menu', { name: 'File actions' })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByTestId('knowledge-detail').getByRole('button', { name: 'Close reader' }).click();

    await page.setViewportSize({ width: 1440, height: 900 });
    await app.evaluate(
      ({ dialog }, paths) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
      },
      [pdf, textFile],
    );
    await page.getByRole('button', { name: 'Add files' }).click();
    const addedPdf = page
      .locator('.knowledge-row')
      .filter({ hasText: 'Added to Brief' })
      .filter({ hasText: 'report.pdf' })
      .locator('.knowledge-row__open');
    await expect(addedPdf).toBeVisible({ timeout: 30_000 });
    await addedPdf.click();
    await expect(page.getByTestId('knowledge-pdf-host')).toBeVisible();
    await expect.poll(() => footerStaysOutsideDocumentScroll(app!), { timeout: 30_000 }).toBe(true);
    await expect(page.getByTestId('knowledge-file-preview')).toContainText('Added to Brief');
    await expect(page.getByRole('button', { name: 'Open source message' })).toHaveCount(0);
    await page.getByTestId('knowledge-detail').getByRole('button', { name: 'Close reader' }).click();

    await page.locator('.knowledge-row__open').filter({ hasText: 'preview-fallback.txt' }).click();
    await expect(page.getByRole('button', { name: 'File actions' })).toBeVisible();
    await expect(page.getByTestId('knowledge-pdf-host')).toHaveCount(0);
    await page.getByRole('button', { name: 'File actions' }).click();
    await expect(page.getByRole('menuitem', { name: 'Save a copy' })).toBeVisible();
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

test('Automatic indexing restores eligible PDFs after Never and honors account exclusions', async () => {
  test.setTimeout(210_000);
  const owned = createTestProfile();
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(owned.profileDir, owned.root);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await connectMediaMail(app, page, owned.profileDir);
    await settledInboxFixtures(page, ['gmail']);
    await page.evaluate(() =>
      window.brief.setContactLevelDefaults({ unknown: 'quiet', everyone: 'quiet', services: 'quiet' }),
    );
    const coverage = () =>
      page.evaluate(() =>
        window.brief.fileIndexStatus().then((s) => s.coverage?.find((row) => row.source === 'gmail')),
      );
    await expect.poll(coverage, { timeout: 40000 }).toBeUndefined();
    await page.evaluate(() =>
      window.brief.setContactLevelDefaults({ unknown: 'usual', everyone: 'usual', services: 'usual' }),
    );
    await expect
      .poll(() => page.evaluate(() => window.brief.fileIndexStatus().then((s) => s.completed)), { timeout: 90000 })
      .toBeGreaterThanOrEqual(3);
    const lookup = () =>
      page.evaluate(async () =>
        (await window.brief.search('"local search fixture"')).files?.find((f) => f.title === 'document.pdf'),
      );
    await expect.poll(lookup).toMatchObject({ page: 2, pageCount: 2 });
    await expect.poll(coverage).toMatchObject({ local: 2, oldestLocal: expect.any(Number), provider: 0 });
    const hit = (await lookup())!;
    await go(page, '#/knowledge?' + new URLSearchParams({ file: hit.id, revision: hit.revision, page: '2' }));
    const details = page.getByTestId('knowledge-search-details');
    await details.locator('summary').click();
    await expect(details.getByRole('heading', { name: /Page search details.*Page 2/ })).toBeVisible();
    await expect(details).toContainText('local search fixture');
    await page.evaluate(() =>
      window.brief.setContactLevelDefaults({ unknown: 'quiet', everyone: 'quiet', services: 'quiet' }),
    );
    await expect.poll(lookup).toBeUndefined();
    await expect.poll(coverage, { timeout: 40000 }).toBeUndefined();
    await page.evaluate(() =>
      window.brief.setContactLevelDefaults({ unknown: 'usual', everyone: 'usual', services: 'usual' }),
    );
    await expect.poll(lookup, { timeout: 50000 }).toMatchObject({ page: 2 });
    await go(page, '#/settings/google');
    const menu = page.getByRole('button', { name: /Account actions for/ }).first();
    const choice = page.getByRole('menuitemcheckbox', { name: 'Include images and PDFs in Search and Ask' });
    await expect(page.getByText('Include images and PDFs in Search and Ask')).toHaveCount(0);
    await menu.click();
    await expect(choice).toBeChecked();
    await choice.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('account.png') });
    await choice.press('Space');
    await expect(page.getByText('Files from this account are excluded.')).toBeVisible();
    await expect.poll(lookup).toBeUndefined();
    await page.reload();
    await menu.click();
    await expect(choice).toBeVisible();
    await expect(choice).not.toBeChecked();
    expect(await page.evaluate(() => window.brief.fileIndexStatus().then((s) => s.used))).toBe(0);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

test('Knowledge previews the exact acquired PNG', async () => {
  test.setTimeout(120_000);
  const owned = createTestProfile();
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(owned.profileDir, owned.root);
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await connectMediaMail(app, page, owned.profileDir);
    await settledInboxFixtures(page, ['gmail']);
    await go(page, '#/knowledge');
    await page.getByRole('button', { name: 'UAT media, 2 files' }).click();
    await page.locator('.knowledge-row__open').filter({ hasText: 'photo.png' }).first().click();
    await expect(page.getByTestId('knowledge-file-preview').locator('img[alt="photo.png"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect
      .poll(() =>
        page
          .getByTestId('knowledge-file-preview')
          .locator('img[alt="photo.png"]')
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBeGreaterThan(0);
    await expect(page.getByTestId('knowledge-file-preview')).not.toContainText(
      'An embedded preview is unavailable for this file type.',
    );
    // A narrow pane (the Assistant open beside it) keeps Close inside the header: the date gives way first.
    const narrow = await page.evaluate(() => {
      const detail = document.querySelector<HTMLElement>('[data-testid="knowledge-detail"]')!;
      detail.style.width = '380px';
      detail.style.flex = 'none';
      const frame = document.querySelector('[data-testid="conversation-reader-frame"]')!.getBoundingClientRect();
      const close = document.querySelector('[data-testid="inbox-close-reader"]')!.getBoundingClientRect();
      detail.style.width = '';
      detail.style.flex = '';
      return { frame: Math.round(frame.right), close: Math.round(close.right), width: Math.round(frame.width) };
    });
    expect(narrow.close, JSON.stringify(narrow)).toBeLessThanOrEqual(narrow.frame);
    await page.getByTestId('knowledge-detail').getByRole('button', { name: 'Close reader' }).click();

    const addedPng = join(process.cwd(), 'src', 'connectors', 'testing', 'media', 'photo.png');
    const fakePng = join(owned.root, 'invalid.png');
    const largePng = join(owned.root, 'oversized.png');
    writeFileSync(fakePng, 'not a PNG');
    const oversized = Buffer.from(readFileSync(addedPng));
    oversized.writeUInt32BE(100_000, 16);
    oversized.writeUInt32BE(100_000, 20);
    writeFileSync(largePng, oversized);
    await app.evaluate(
      ({ dialog }, paths) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
      },
      [addedPng, fakePng, largePng],
    );
    await page.getByRole('button', { name: 'Add files' }).click();
    const added = page.locator('.knowledge-row').filter({ hasText: 'Added to Brief' }).filter({ hasText: 'photo.png' });
    await expect(added).toBeVisible();
    await added.locator('.knowledge-row__open').click();
    const preview = page.getByTestId('knowledge-file-preview').locator('img[alt="photo.png"]');
    await expect(preview).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await page.getByTestId('knowledge-detail').getByRole('button', { name: 'Close reader' }).click();
    await page.locator('.knowledge-row__open').filter({ hasText: 'invalid.png' }).click();
    await expect(page.getByTestId('knowledge-image-preview').locator('img')).toHaveCount(0);
    await expect(page.getByTestId('knowledge-file-preview')).toContainText('This image cannot be displayed in Brief.');
    await page.getByTestId('knowledge-detail').getByRole('button', { name: 'Close reader' }).click();
    await page.locator('.knowledge-row__open').filter({ hasText: 'oversized.png' }).click();
    await expect(page.getByTestId('knowledge-image-preview').locator('img')).toHaveCount(0);
    await expect(page.getByTestId('knowledge-file-preview')).toContainText('This image cannot be displayed in Brief.');
  } finally {
    await app?.close();
    owned.cleanup();
  }
});
