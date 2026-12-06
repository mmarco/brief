import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';
import { createTestProfile } from './helpers/profileOwnership';
import { acquiredMediaRecord, publishMediaFixture, type FixtureMediaRecord } from './helpers/mediaFixtures';

test('Windows reader uses native image/AV decoders and an isolated PDF window whose document is revoked on Delete', async () => {
  test.skip(process.platform !== 'win32', 'Native Windows acceptance');
  test.setTimeout(300000);
  const profile = createTestProfile();
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile.profileDir, {
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_NOTESTORE_PATH: join(profile.root, 'absent'),
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    expect((await page.evaluate(() => window.brief.connectConnector('gmail'))).status).toBe('connected');
    let record: FixtureMediaRecord | undefined;
    await expect
      .poll(
        () => {
          try {
            record = acquiredMediaRecord(profile.profileDir, 'gmail');
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 45000 },
      )
      .toBe(true);
    const open = async (name: string, mime: string) => {
      await page.evaluate(() => {
        location.hash = '/content?source=gmail';
      });
      await expect(page.getByTestId('content-media')).toHaveCount(0);
      publishMediaFixture(profile.profileDir, 'gmail', record!, 'formats/' + name, mime);
      await page.evaluate((id) => {
        location.hash = '/content/' + encodeURIComponent(id);
      }, record!.id);
      if (mime === 'application/pdf') {
        await expect(page.locator('button.reader-attachment').filter({ hasText: name })).toBeEnabled();
      } else await expect(page.getByTestId('content-media')).toBeVisible();
    };
    for (const [name, mime] of [
      ['photo.heic', 'image/heic'],
      ['primary-images.heif', 'image/heif'],
      ['pages.tiff', 'image/tiff'],
      ['static.svg', 'image/svg+xml'],
    ] as const) {
      await open(name, mime);
      await expect
        .poll(
          () => page.locator('.yarl__slide_current img').evaluate((image: HTMLImageElement) => image.naturalWidth),
          { timeout: 30000 },
        )
        .toBe(128);
      await expect(page.getByTestId('content-body').locator('img,video,audio')).toHaveCount(0);
      if (name === 'primary-images.heif' || name === 'pages.tiff') {
        const gallery = page.getByTestId('content-media');
        await expect(gallery.locator('.yarl__slide_title')).toContainText('Image 1 of 2');
        await gallery.getByRole('button', { name: 'Next', exact: true }).click();
        await expect(gallery.locator('.yarl__slide_title')).toContainText('Image 2 of 2');
        await expect
          .poll(() =>
            gallery.locator('.yarl__slide_current img').evaluate((image: HTMLImageElement) => image.naturalWidth),
          )
          .toBe(128);
      }
    }
    for (const [name, mime, kind] of [
      ['tone.mp3', 'audio/mpeg', 'audio'],
      ['tone.m4a', 'audio/mp4', 'audio'],
      ['tone.aac', 'audio/aac', 'audio'],
      ['tone.ogg', 'audio/ogg', 'audio'],
      ['tone.wav', 'audio/wav', 'audio'],
      ['tone.flac', 'audio/flac', 'audio'],
      ['clip.avi', 'video/x-msvideo', 'video'],
      ['clip.mkv', 'video/x-matroska', 'video'],
      ['clip.wmv', 'video/x-ms-wmv', 'video'],
      ['clip.flv', 'video/x-flv', 'video'],
      ['clip.mpeg', 'video/mpeg', 'video'],
      ['clip.3gp', 'video/3gpp', 'video'],
      ['unsupported.mp4', 'video/mp4', 'video'],
      ['unsupported.mov', 'video/quicktime', 'video'],
    ] as const) {
      await open(name, mime);
      const media = page.locator('.yarl__slide_current ' + kind);
      try {
        await expect
          .poll(() => media.evaluate((element: HTMLMediaElement) => element.readyState), { timeout: 30000 })
          .toBeGreaterThanOrEqual(1);
      } catch (error) {
        const count = await media.count();
        const state = count
          ? await media.evaluate((element: HTMLMediaElement) => ({
              ready: element.readyState,
              network: element.networkState,
              error: element.error?.code,
              message: element.error?.message,
              source: element.currentSrc,
              flac: element.canPlayType('audio/flac'),
              mp4: element.canPlayType('video/mp4; codecs=\"avc1.42E01E\"'),
            }))
          : { count };
        throw new Error(
          name +
            ' media readiness ' +
            JSON.stringify(state) +
            '; ' +
            (await page.getByTestId('content-media').innerText()),
          { cause: error },
        );
      }
      expect(await media.evaluate((element: HTMLMediaElement) => element.paused)).toBe(true);
      if (kind === 'audio') await expect(page.locator('.yarl__slide_current .plyr__controls')).toBeVisible();
      await media.evaluate((element: HTMLMediaElement) => element.play());
      await expect.poll(() => media.evaluate((element: HTMLMediaElement) => element.currentTime)).toBeGreaterThan(0);
      await media.evaluate((element: HTMLMediaElement) => element.pause());
    }
    await open('static.svg', 'image/png');
    await expect(page.getByRole('button', { name: 'Show in File Explorer' }).first()).toBeVisible();
    await open('document.pdf', 'application/pdf');
    const pdfOpening = page.context().waitForEvent('page');
    await page.locator('button.reader-attachment').filter({ hasText: 'document.pdf' }).click();
    const pdf = await pdfOpening;
    await pdf.waitForFunction(() => window.PDFViewerApplication?.pdfDocument?.numPages === 2, null, { timeout: 30000 });
    await expect(pdf.locator('.page canvas').first()).toBeVisible();
    expect(await pdf.evaluate(() => ({ node: typeof window.require, brief: typeof window.brief }))).toEqual({
      node: 'undefined',
      brief: 'undefined',
    });
    const documentUrl = await pdf.evaluate(() => window.PDFViewerApplication.url);
    expect(
      await pdf.evaluate(async (url) => {
        const response = await fetch(url, { headers: { Range: 'bytes=0-7' } });
        return { status: response.status, bytes: Array.from(new Uint8Array(await response.arrayBuffer())) };
      }, documentUrl),
    ).toEqual({ status: 206, bytes: Array.from(Buffer.from('%PDF-1.3')) });
    expect(
      await page.evaluate(async (url) => {
        try {
          return (await fetch(url)).ok;
        } catch {
          return false;
        }
      }, documentUrl),
    ).toBe(false);
    await pdf.locator('#viewFindButton').click();
    await pdf.locator('#findInput').fill('Owned');
    await pdf.waitForFunction(() => document.querySelectorAll('.highlight').length > 0);
    await pdf.locator('#next').click();
    await pdf.waitForFunction(() => window.PDFViewerApplication.page === 2);
    const closed = pdf.waitForEvent('close');
    await page.evaluate(
      (accountId) => window.brief.disconnectConnector('gmail', { accountId, retention: 'delete' }),
      record!.account,
    );
    await closed;
    await expect
      .poll(() =>
        app!.evaluate(
          ({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().startsWith('brief-pdf:')).length,
        ),
      )
      .toBe(0);
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
