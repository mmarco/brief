import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
/** Actual shipped decoder/control paths using existing acquisition fixtures only. */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { cpSync, readdirSync, readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { join, resolve } from 'node:path';
import {
  mediaSources,
  acquiredMediaRecord,
  publishMediaFixture,
  ensureInboxMediaRecord,
  type FixtureMediaRecord,
} from './helpers/mediaFixtures';
import { openSettings } from './helpers/settings';
import { readerBody, settledInboxFixtures } from './helpers/inbox';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { connectAppleFixture, holdAppleCalendarBack } from './helpers/appleBrowserFixture';
import { pairWhatsappFixture } from './helpers/whatsappSending';
/** The first Apple Mail file the import listed, if any. */
const appleMailAttachment = (profile: string): string | undefined => {
  const db = new Database(join(profile, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    return (db.prepare('SELECT id FROM apple_mail_attachments LIMIT 1').get() as { id: string } | undefined)?.id;
  } finally {
    db.close();
  }
};
const cacheFiles = (profile: string, digest?: string): number => {
  const walk = (path: string): number => {
    try {
      return readdirSync(path, { withFileTypes: true }).reduce(
        (sum, entry) =>
          sum +
          (entry.isDirectory()
            ? walk(join(path, entry.name))
            : digest
              ? entry.name.endsWith('.json') &&
                JSON.parse(readFileSync(join(path, entry.name), 'utf8')).originalDigest === digest
                ? 1
                : 0
              : /^[a-f0-9]{64}$/.test(entry.name)
                ? 1
                : 0),
        0,
      );
    } catch {
      return 0;
    }
  };
  return walk(join(profile, 'media-previews'));
};
test('format previews use library controls, selected pages, local PDF windows and current leases', async ({}, info) => {
  test.setTimeout(300_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir,
    originals = join(profile, 'Attachments');
  cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
  if (process.platform === 'win32')
    await seedRetainedAppleFixtures(profile, { imessage: true, appleMail: true, attachmentsRoot: originals });
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_APPLE_MAIL_FIXTURE: '1',
        BRIEF_IMESSAGE_FIXTURE: '1',
        BRIEF_WHATSAPP_FIXTURE: '1',
        IMSG_STUB_ATTACHMENTS_ROOT: originals,
        IMSG_STUB_NOW: String(Date.now()),
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const outgoingPdf: string[] = [];
    app.on('window', (pdf) =>
      pdf.on('request', (request) => {
        if (/^https?:/.test(request.url())) outgoingPdf.push(request.url());
      }),
    );
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const records: Record<string, FixtureMediaRecord> = {};
    for (const source of mediaSources) {
      // Each browser-session source signs in through its visible fixture window; Messages keeps its stub.
      const running = app;
      if (source === 'whatsapp') {
        await openSettings(page, 'whatsapp');
        await pairWhatsappFixture(running, profile, () => page.getByTestId('add-whatsapp-account').click());
      } else if (source === 'gmail') await connectGoogleFixture(running, page, profile);
      else if (source === 'apple-mail' && process.platform !== 'win32') {
        const result = await connectAppleFixture(running, page, profile);
        expect(result.status, result.error).toBe('connected');
        await holdAppleCalendarBack(page, profile);
        // The fixture iCloud's file (fixture.txt) waits on demand: the iCloud page gives no size for it. The user
        // starts its download, as the reader's Download does.
        await expect.poll(() => appleMailAttachment(profile), { timeout: 60_000 }).toBeTruthy();
        await page.evaluate((id) => window.brief.attachmentAction(id, 'fetch'), appleMailAttachment(profile)!);
      } else if (process.platform !== 'win32')
        expect((await page.evaluate((s) => window.brief.connectConnector(s), source)).status).toBe('connected');
      await expect
        .poll(
          () => {
            try {
              return acquiredMediaRecord(profile, source);
            } catch {
              return null;
            }
          },
          { timeout: 45_000 },
        )
        .not.toBeNull();
      records[source] = acquiredMediaRecord(profile, source);
    }
    await settledInboxFixtures(page, process.platform === 'win32' ? ['gmail', 'whatsapp'] : mediaSources);
    for (const source of mediaSources) ensureInboxMediaRecord(profile, source, records[source]!.id);
    const open = async (source: (typeof mediaSources)[number], name: string, mime: string, inbox = false) => {
      await page.evaluate(() => {
        location.hash = '/content?source=gmail';
      });
      await expect(page.getByTestId('content-media')).toHaveCount(0);
      const record = records[source]!;
      publishMediaFixture(profile, source, record, 'formats/' + name, mime);
      const before = cacheFiles(profile);
      await page.getByTestId('content-list').getByRole('link').first().hover();
      expect(cacheFiles(profile)).toBe(before);
      await page.evaluate(
        (path) => {
          location.hash = path;
        },
        inbox
          ? `/inbox?source=${source}&account=${record.account}&record=${encodeURIComponent(record.id)}`
          : '/content/' + encodeURIComponent(record.id),
      );
      if (mime === 'application/pdf' && (source === 'gmail' || source === 'apple-mail')) {
        await expect(page.getByTestId('content-media')).toBeAttached();
        await expect(page.locator('button.reader-attachment').filter({ hasText: name })).toBeEnabled();
      } else await expect(page.getByTestId('content-media')).toBeVisible();
      return record;
    };
    for (const source of mediaSources) {
      await open(source, 'photo.heic', 'image/heic', true);
      await expect
        .poll(
          () => page.locator('.yarl__slide_current img').evaluate((image: HTMLImageElement) => image.naturalWidth),
          { timeout: 30_000 },
        )
        .toBe(128);
      await expect(page.getByTestId('content-body').locator('img,video,audio')).toHaveCount(0);
      await page.getByTestId('inbox-close-reader').click();
      await expect(page.getByTestId('content-media')).toHaveCount(0);
    }
    for (const [name, mime] of [
      ['primary-images.heif', 'image/heif'],
      ['pages.tiff', 'image/tiff'],
    ] as const) {
      await open('gmail', name, mime);
      const gallery = page.getByTestId('content-media');
      await expect
        .poll(() => gallery.locator('.yarl__slide_current img').evaluate((i: HTMLImageElement) => i.naturalWidth), {
          timeout: 30_000,
        })
        .toBe(128);
      const fixtureDigest = JSON.parse(readFileSync('src/connectors/testing/media/formats/manifest.json', 'utf8')).find(
        (item: { name: string }) => item.name === name,
      ).sha256;
      const first = cacheFiles(profile, fixtureDigest);
      await expect(gallery.locator('.yarl__slide_title')).toContainText('Image 1 of 2');
      await gallery.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(gallery.locator('.yarl__slide_title')).toContainText('Image 2 of 2');
      await expect
        .poll(() => gallery.locator('.yarl__slide_current img').evaluate((i: HTMLImageElement) => i.naturalWidth), {
          timeout: 30_000,
        })
        .toBe(128);
      expect(cacheFiles(profile, fixtureDigest)).toBe(first + 1);
      await gallery.getByRole('button', { name: 'Previous', exact: true }).click();
      await expect
        .poll(() => gallery.locator('.yarl__slide_current img').evaluate((i: HTMLImageElement) => i.naturalWidth))
        .toBe(128);
      expect(cacheFiles(profile, fixtureDigest)).toBe(first + 1);
    }
    await open('gmail', 'static.svg', 'image/svg+xml');
    await expect
      .poll(() => page.locator('.yarl__slide_current img').evaluate((i: HTMLImageElement) => i.naturalWidth))
      .toBe(128);
    expect(await page.locator('.yarl__slide_current img').getAttribute('src')).toMatch(/^brief-media:/);
    await open('gmail', 'static.svg', 'image/png');
    await expect(
      page.getByText('static.svg: This file has no supported media header. Use Reveal below.'),
    ).toBeVisible();
    await expect(page.locator('.yarl__slide_current img')).toHaveCount(0);
    await expect(
      page
        .getByRole('button', { name: process.platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder' })
        .first(),
    ).toBeVisible();
    await page.evaluate(() => {
      location.hash = '/content?source=gmail';
    });
    await expect(page.getByTestId('content-media')).toHaveCount(0);
    const slow = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="4000">' +
        Array.from(
          { length: 50000 },
          (_, i) => `<rect x="${i % 4000}" y="${Math.floor(i / 4000) * 200}" width="200" height="200" fill="red"/>`,
        ).join('') +
        '</svg>',
    );
    publishMediaFixture(profile, 'gmail', records.gmail!, 'owned-slow.svg', 'image/svg+xml', slow);
    await page.evaluate((id) => {
      location.hash = '/content/' + encodeURIComponent(id);
    }, records.gmail!.id);
    await expect
      .poll(() =>
        app!.evaluate(({ app }) =>
          app
            .getAppMetrics()
            .filter((metric) => metric.name === 'Brief media')
            .map((metric) => metric.pid),
        ),
      )
      .not.toEqual([]);
    await expect(readerBody(page)).toBeVisible();
    const responsiveness = Date.now();
    await page.evaluate(() => {
      location.hash = '/content?source=gmail';
    });
    await expect(page.getByTestId('content-list')).toBeVisible();
    expect(Date.now() - responsiveness).toBeLessThan(5000);
    await expect
      .poll(() =>
        app!.evaluate(({ app }) => app.getAppMetrics().filter((metric) => metric.name === 'Brief media').length),
      )
      .toBe(0);
    for (const [name, mime] of [
      ['tone.mp3', 'audio/mpeg'],
      ['tone.m4a', 'audio/mp4'],
      ['tone.aac', 'audio/aac'],
      ['tone.ogg', 'audio/ogg'],
      ['tone.wav', 'audio/wav'],
      ['tone.flac', 'audio/flac'],
    ] as const) {
      await open('gmail', name, mime);
      const audio = page.locator('.yarl__slide_current audio');
      await expect(page.locator('.yarl__slide_current .plyr__controls')).toBeVisible();
      await expect
        .poll(() => audio.evaluate((a: HTMLAudioElement) => a.readyState), { timeout: 30_000 })
        .toBeGreaterThanOrEqual(1);
      expect(await audio.evaluate((a: HTMLAudioElement) => a.paused)).toBe(true);
      await page.locator('.yarl__slide_current .plyr__controls [data-plyr=play]').click();
      await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime)).toBeGreaterThan(0);
      await audio.evaluate((a: HTMLAudioElement) => {
        a.pause();
        a.currentTime = 0.25;
      });
      await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime)).toBeGreaterThanOrEqual(0.2);
    }
    // Request the real normalized audio representation through the declared IPC,
    // then let a top-frame native decoder exercise its capability and byte ranges.
    const normalized = await page.evaluate(async (id) => {
      const manifest = (await window.brief.contentMedia(id))!,
        file = manifest.attachments.find((a) => a.kind === 'audio')!;
      const requestId = Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) =>
        v.toString(16).padStart(2, '0'),
      ).join('');
      const result = await window.brief.prepareContentMedia({
        grantId: manifest.grantId,
        fileId: file.id,
        requestId,
        page: 0,
        normalize: true,
      });
      return { grant: manifest.grantId, url: result?.url, mime: result?.mimeType };
    }, records.gmail!.id);
    expect(normalized.mime).toBe('audio/mp4');
    expect(normalized.url).toMatch(/^brief-media:/);
    await page.evaluate(async (url) => {
      const a = new Audio();
      a.preload = 'metadata';
      document.body.append(a);
      (window as unknown as { ownedNormalizedAudio: HTMLAudioElement }).ownedNormalizedAudio = a;
      a.src = url!;
      await a.play();
      a.currentTime = 0.5;
    }, normalized.url);
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { ownedNormalizedAudio: HTMLAudioElement }).ownedNormalizedAudio.currentTime,
        ),
      )
      .toBeGreaterThanOrEqual(0.5);
    expect(
      await page.evaluate(async (url) => {
        try {
          await fetch(url!);
          return true;
        } catch {
          return false;
        }
      }, normalized.url),
    ).toBe(false);
    await page.evaluate(async (grant) => {
      const a = (window as unknown as { ownedNormalizedAudio: HTMLAudioElement }).ownedNormalizedAudio;
      a.pause();
      a.removeAttribute('src');
      a.load();
      a.remove();
      await window.brief.releaseContentMedia(grant);
    }, normalized.grant);
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate(() => {
        localStorage.setItem('brief.appearance', 'system');
        window.dispatchEvent(new Event('brief:appearance-change'));
      });
      await page.setViewportSize({ width: 1024, height: 720 });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
      expect(await page.getByTestId('content-media').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await expect(page.locator('.plyr__controls')).toBeVisible();
      await page.locator('.plyr__controls').scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('audio-' + theme + '-zoom200.png') });
      expect(
        await page
          .locator('.yarl__slide_current .yarl__slide_title')
          .evaluate(
            (el) =>
              el.getBoundingClientRect().left >=
              document.querySelector('.yarl__counter')!.getBoundingClientRect().right,
          ),
      ).toBe(true);
      await page.locator('.yarl__slide_current audio').evaluate((a: HTMLAudioElement) => {
        a.currentTime = 0;
      });
      await page.locator('.plyr__controls [data-plyr=play]').click();
      await expect
        .poll(() => page.locator('.yarl__slide_current audio').evaluate((a: HTMLAudioElement) => a.currentTime))
        .toBeGreaterThan(0);
      await page.locator('.yarl__slide_current audio').evaluate((a: HTMLAudioElement) => a.pause());
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.yarl__slide_current audio').evaluate(async (a: HTMLAudioElement) => {
      (window as unknown as { retiredAudio: HTMLAudioElement }).retiredAudio = a;
      await a.play();
    });
    for (const [name, mime] of [
      ['clip.avi', 'video/x-msvideo'],
      ['clip.mkv', 'video/x-matroska'],
      ['clip.wmv', 'video/x-ms-wmv'],
      ['clip.flv', 'video/x-flv'],
      ['clip.mpeg', 'video/mpeg'],
      ['clip.3gp', 'video/3gpp'],
      ['unsupported.mp4', 'video/mp4'],
      ['unsupported.mov', 'video/quicktime'],
    ] as const) {
      await open('gmail', name, mime);
      const video = page.locator('.yarl__slide_current video');
      await expect(video).toBeVisible({ timeout: 30_000 });
      await expect
        .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 30_000 })
        .toBeGreaterThanOrEqual(1);
      expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
      expect(await video.evaluate((v: HTMLVideoElement) => v.videoWidth / v.videoHeight)).toBeCloseTo(128 / 96, 1);
      await video.evaluate((v: HTMLVideoElement) => v.play());
      await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0);
    }
    expect(
      await page.evaluate(() => (window as unknown as { retiredAudio: HTMLAudioElement }).retiredAudio.paused),
    ).toBe(true);
    for (const [name, mime] of [
      ['corrupt.heic', 'image/heic'],
      ['page-limit.tiff', 'image/tiff'],
      ['pixel-limit.svg', 'image/svg+xml'],
    ] as const) {
      await open('gmail', name, mime);
      await expect(page.locator('.yarl__slide_current [role=status]')).not.toHaveText('Preparing local preview…', {
        timeout: 30_000,
      });
      await expect(
        page
          .getByRole('button', { name: process.platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder' })
          .first(),
      ).toBeVisible();
    }
    const record = await open('gmail', 'document.pdf', 'application/pdf');
    expect(app.windows()).toHaveLength(1);
    const pdfWindow = app.waitForEvent('window');
    await page.locator('button.reader-attachment').filter({ hasText: 'document.pdf' }).click();
    const pdf = await pdfWindow;
    await pdf.waitForFunction(() => window.PDFViewerApplication?.pdfDocument?.numPages === 2, null, {
      timeout: 30_000,
    });
    await expect(pdf.locator('.page canvas').first()).toBeVisible();
    expect(await pdf.evaluate(() => ({ node: typeof window.require, brief: typeof window.brief }))).toEqual({
      node: 'undefined',
      brief: 'undefined',
    });
    await pdf.locator('#viewFindButton').click();
    await pdf.locator('#findInput').fill('Owned');
    await pdf.waitForFunction(() => document.querySelectorAll('.highlight').length > 0);
    await pdf.locator('#next').click();
    await pdf.waitForFunction(() => window.PDFViewerApplication.page === 2);
    await pdf.locator('#zoomInButton').click();
    await pdf.screenshot({ path: info.outputPath('complete-local-pdf.png') });
    const documentUrl = await pdf.evaluate(() => window.PDFViewerApplication.url);
    expect(
      await pdf.evaluate(async (url) => {
        const head = await fetch(url, { method: 'HEAD', headers: { Range: 'bytes=0-15' } }),
          range = await fetch(url, { headers: { Range: 'bytes=0-7' } }),
          invalid = await fetch(url, { headers: { Range: 'bytes=999999-' } });
        return {
          head: head.status,
          length: head.headers.get('content-length'),
          headBody: await head.text(),
          range: range.status,
          bytes: Array.from(new Uint8Array(await range.arrayBuffer())),
          invalid: invalid.status,
        };
      }, documentUrl),
    ).toEqual({
      head: 206,
      length: '16',
      headBody: '',
      range: 206,
      bytes: Array.from(Buffer.from('%PDF-1.3')),
      invalid: 416,
    });
    expect(
      await page.evaluate(async (url) => {
        try {
          await fetch(url);
          return true;
        } catch {
          return false;
        }
      }, documentUrl),
    ).toBe(false);
    await page.evaluate(() => {
      location.hash = '/content?source=gmail';
    });
    await expect.poll(() => app!.windows().length).toBe(1);
    await open('gmail', 'protected.pdf', 'application/pdf');
    const protectedWindow = app.waitForEvent('window');
    await page.locator('button.reader-attachment').filter({ hasText: 'protected.pdf' }).click();
    const protectedPage = await protectedWindow;
    await protectedPage.locator('#passwordDialog[open]').waitFor();
    await protectedPage.locator('#password').fill('fixture-password');
    await protectedPage.locator('#passwordSubmit').click();
    await protectedPage.waitForFunction(() => window.PDFViewerApplication?.pdfDocument?.numPages === 2);
    await page.evaluate(() => {
      location.hash = '/content?source=gmail';
    });
    await expect.poll(() => app!.windows().length).toBe(1);
    await open('gmail', 'corrupt.pdf', 'application/pdf');
    const badWindow = app.waitForEvent('window');
    const nativeError = new Promise<string>((resolve) =>
      app!.once('window', (pdfPage) =>
        pdfPage.once('dialog', async (dialog) => {
          resolve(dialog.message());
          await dialog.accept();
        }),
      ),
    );
    await page.locator('button.reader-attachment').filter({ hasText: 'corrupt.pdf' }).click();
    const bad = await badWindow;
    await bad.waitForFunction(() => !!window.PDFViewerApplication);
    expect(await nativeError).toMatch(/PDF/i);
    await page.evaluate(() => {
      location.hash = '/content?source=gmail';
    });
    await expect.poll(() => app!.windows().length).toBe(1);
    await open('gmail', 'actions.pdf', 'application/pdf');
    await app.evaluate(({ shell }) => {
      (globalThis as { pdfExternal?: string[] }).pdfExternal = [];
      shell.openExternal = async (url) => {
        (globalThis as { pdfExternal: string[] }).pdfExternal.push(url);
      };
    });
    const actionsWindow = app.waitForEvent('window');
    await page.locator('button.reader-attachment').filter({ hasText: 'actions.pdf' }).click();
    const actions = await actionsWindow;
    await actions.waitForFunction(() => window.PDFViewerApplication?.pdfDocument?.numPages === 1);
    await expect(actions.locator('.annotationLayer a[href="https://example.invalid/manual"]')).toBeVisible();
    expect(await app.evaluate(() => (globalThis as { pdfExternal: string[] }).pdfExternal)).toEqual([]);
    const guessed =
      actions
        .url()
        .replace(/brief-pdf:\/\/[^/]+/, 'brief-pdf://' + 'f'.repeat(64))
        .split('/web/')[0] + '/document';
    expect(
      await actions.evaluate(async (url) => {
        try {
          const response = await fetch(url);
          return response.ok;
        } catch {
          return false;
        }
      }, guessed),
    ).toBe(false);

    await expect(actions.locator('#viewAttachments')).toBeHidden();
    await expect(actions.locator('#downloadButton')).toBeHidden();
    const capUrl = await actions.evaluate(() => window.PDFViewerApplication.url);
    expect(
      await app.evaluate(async ({ BrowserWindow }, details) => {
        const own = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('brief-pdf:'))!;
        const foreign = new BrowserWindow({
          show: false,
          webPreferences: {
            session: own.webContents.session,
            sandbox: true,
            nodeIntegration: false,
            contextIsolation: true,
          },
        });
        try {
          await foreign.loadURL('data:text/html,<body>Foreign</body>');
          return await foreign.webContents.executeJavaScript(
            'fetch(' + JSON.stringify(details) + ').then(()=>true,()=>false)',
          );
        } catch {
          return false;
        } finally {
          foreign.destroy();
        }
      }, capUrl),
    ).toBe(false);
    // Same-session foreign/child frames have no document authority. Creating a
    // child also revokes the viewer, because Electron can attribute its loader
    // to the parent instead of supplying a trustworthy requesting frame.
    await actions.locator('.annotationLayer a[href="https://example.invalid/manual"]').click();
    await expect
      .poll(() => app!.evaluate(() => (globalThis as { pdfExternal: string[] }).pdfExternal))
      .toEqual(['https://example.invalid/manual']);
    const fileLink = actions.locator('.annotationLayer a[href="file:///private/brief-unrelated"]');
    if (await fileLink.count()) await fileLink.click();
    await actions.evaluate(() => window.open('file:///private/brief-unrelated'));
    expect(await app.evaluate(() => (globalThis as { pdfExternal: string[] }).pdfExternal)).toEqual([
      'https://example.invalid/manual',
    ]);
    const childClosed = actions.waitForEvent('close');
    await actions
      .evaluate(() => {
        const frame = document.createElement('iframe');
        frame.src = 'about:blank';
        document.body.append(frame);
      })
      .catch(() => {});
    await childClosed;
    await page.evaluate(() => {
      location.hash = '/content?source=gmail';
    });
    await open('gmail', 'document.pdf', 'application/pdf');
    const crashWindow = app.waitForEvent('window');
    await page.locator('button.reader-attachment').filter({ hasText: 'document.pdf' }).click();
    const crashPdf = await crashWindow;
    await crashPdf.waitForFunction(() => window.PDFViewerApplication?.pdfDocument?.numPages === 2);
    // Playwright's waitForEvent rejects immediately on a renderer crash. Observe
    // the actual window disposal separately so the assertion tests our controller.
    const crashed = new Promise<void>((resolve) => crashPdf.once('close', () => resolve()));
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((window) => window.webContents.getURL().startsWith('brief-pdf:'))!
        .webContents.forcefullyCrashRenderer(),
    );
    await crashed;
    await expect.poll(() => app!.windows().length).toBe(1);
    await expect(readerBody(page)).toBeVisible();
    await page.evaluate(() => {
      location.hash = '/content?source=gmail';
    });
    // A retained copy remains usable, and deletion removes its cache after all
    // current leases have retired without recreating the account directory.
    await open('gmail', 'photo.heic', 'image/heic', true);
    await expect
      .poll(() => page.locator('.yarl__slide_current img').evaluate((i: HTMLImageElement) => i.naturalWidth))
      .toBe(128);
    await page.evaluate(
      (account) => window.brief.disconnectConnector('gmail', { retention: 'keep', accountId: account }),
      records.gmail!.account,
    );
    await expect
      .poll(() => page.locator('.yarl__slide_current img').evaluate((i: HTMLImageElement) => i.naturalWidth))
      .toBe(128);
    await page.evaluate(
      (account) => window.brief.deleteSourceData('gmail', { accountId: account }),
      records.gmail!.account,
    );
    await expect
      .poll(() => {
        try {
          return readdirSync(join(profile, 'media-previews/gmail', records.gmail!.account)).length;
        } catch {
          return -1;
        }
      })
      .toBe(-1);
    expect(record.attachment).toHaveLength(64);
    expect(errors).toEqual([]);
    expect(outgoingPdf).toEqual([]);
    console.log(
      'Expanded four-source media, audio/video, selected pages, PDF password/error and lifetime matrix passed',
    );
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});
