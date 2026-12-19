import { requestAppleMediaFixture } from './helpers/appleMediaFixture';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
/** Real library/decoder flow over four existing source fixtures, in an owned profile. */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { cpSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { openSettings } from './helpers/settings';
import { settledInboxFixtures } from './helpers/inbox';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
import { DEFAULT_SIX_IDS, defaultSixWithQ3Files, fixtureFile } from './helpers/gmailFixtureMail';
import { connectAppleFixture, waitForAppleCalendarPause } from './helpers/appleBrowserFixture';
import { pairWhatsappFixture } from './helpers/whatsappSending';

test('four source readers use local library media only on detail open, with playback and safe lifecycle', async ({}, info) => {
  test.setTimeout(180_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir;
  const originals = join(profile, 'Attachments');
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
    const resources: string[] = [],
      remote: string[] = [];
    page.on('request', (r) => {
      if (r.url().startsWith('brief-media:')) resources.push(r.url());
      if (r.url().startsWith('https:')) remote.push(r.url());
    });
    const sources = ['gmail', 'apple-mail', 'imessage', 'whatsapp'] as const;
    for (const source of sources) {
      // Each browser-session source signs in through its visible fixture window; Messages keeps its stub.
      const running = app;
      if (source === 'whatsapp') {
        await openSettings(page, 'whatsapp');
        await pairWhatsappFixture(running, profile, () => page.getByTestId('add-whatsapp-account').click());
      } else if (source === 'gmail')
        // The Gmail record needs 2 files: the reader shows the first, and the second arrives while the reader is open.
        // The fixture Gmail's default mailbox has 1 file per message, so "Q3 launch sync" gets a second file.
        await connectGmailDefaultSix(
          running,
          page,
          profile,
          defaultSixWithQ3Files().map((m) =>
            m.id === DEFAULT_SIX_IDS.q3
              ? { ...m, files: [...(m.files ?? []), fixtureFile('notes.txt', 'text/plain', 'Second file.\n')] }
              : m,
          ),
        );
      else if (source === 'apple-mail' && process.platform !== 'win32') {
        const result = await connectAppleFixture(running, page, profile);
        expect(result.status, result.error).toBe('connected');
        await waitForAppleCalendarPause(page);
        await requestAppleMediaFixture(page, profile);
      } else if (process.platform !== 'win32') {
        const result = await page.evaluate((s) => window.brief.connectConnector(s), source);
        expect(result.status, result.error).toBe('connected');
      }
      const prefix = source.replace('-', '_'),
        table = source === 'imessage' ? 'imessage_attachment_copies' : `${prefix}_attachment_downloads`;
      await expect
        .poll(
          () => {
            const db = new Database(join(profile, 'brief.db'), { readonly: true });
            try {
              return (
                db.prepare(`SELECT count(*) n FROM ${table} WHERE state IN ('downloaded','copied')`).get() as {
                  n: number;
                }
              ).n;
            } finally {
              db.close();
            }
          },
          { timeout: 120_000, message: source + ' acquired fixture copies' },
        )
        .toBeGreaterThan(0);
    }
    await settledInboxFixtures(page, process.platform === 'win32' ? ['gmail', 'whatsapp'] : sources);
    expect(resources).toEqual([]);
    const db = new Database(join(profile, 'brief.db'));
    const records: Record<string, { id: string; account: string; attachment: string }> = {};
    try {
      for (const source of sources) {
        const prefix = source.replace('-', '_'),
          table = source === 'imessage' ? 'imessage_attachment_copies' : `${prefix}_attachment_downloads`;
        const file = db
          .prepare(
            `SELECT a.id,a.record_id record,d.account_id account,d.relative_path path FROM ${prefix}_attachments a JOIN ${table} d ON d.attachment_id=a.id WHERE d.state IN ('downloaded','copied') ${source === 'gmail' || source === 'apple-mail' ? 'AND a.body_format IS NULL' : ''} LIMIT 1`,
          )
          .get() as { id: string; record: string; account: string; path: string };
        expect(file).toBeDefined();
        records[source] = { id: file.record, account: file.account, attachment: file.id };
        // Media decoding is independent of direction/folder; use an eligible Inbox row.
        if (source === 'gmail') {
          db.prepare("DELETE FROM gmail_message_labels WHERE record_id=? AND label='DRAFT'").run(file.record);
          db.prepare("INSERT OR IGNORE INTO gmail_message_labels(record_id,label) VALUES(?,'INBOX')").run(file.record);
        } else if (source === 'apple-mail')
          db.prepare("UPDATE apple_mail_messages SET mailbox_key='imap://fixture/INBOX' WHERE record_id=?").run(
            file.record,
          );
        else if (source === 'imessage')
          db.prepare("UPDATE imessage_messages SET direction='incoming' WHERE record_id=?").run(file.record);
        else db.prepare("UPDATE whatsapp_messages SET direction='incoming' WHERE record_id=?").run(file.record);
        const jpeg = source === 'imessage',
          bytes = readFileSync('src/connectors/testing/media/' + (jpeg ? 'photo.jpg' : 'photo.png'));
        writeFileSync(join(profile, 'source-files', source, file.path), bytes);
        db.prepare(`UPDATE ${prefix}_attachments SET filename=?,mime_type=? WHERE id=?`).run(
          jpeg ? 'reader-photo.jpg' : 'reader-photo.png',
          jpeg ? 'image/jpeg' : 'image/png',
          file.id,
        );
        if (source === 'imessage')
          db.prepare("UPDATE imessage_attachments SET transfer_name='reader-photo.png' WHERE id=?").run(file.id);
        db.prepare(`UPDATE ${table} SET byte_count=?,digest=? WHERE attachment_id=?`).run(
          bytes.length,
          createHash('sha256').update(bytes).digest('hex'),
          file.id,
        );
      }
      db.prepare(
        // A plain-text body keeps the inert Markdown viewer; an HTML body shows in its original view (native-email-rendering).
        "UPDATE gmail_messages SET body_format='text', normalized_body='Readable prose ![tracker](https://tracker.invalid/pixel) <video src=\"file:///private\"></video>' WHERE record_id=?",
      ).run(records.gmail!.id);
    } finally {
      db.close();
    }
    // Lists, hover and Search have no media resource work.
    await page.evaluate(() => {
      location.hash = '/content?source=gmail';
    });
    await expect(page.getByTestId('content-list')).toBeVisible();
    await page.getByTestId('content-list').getByRole('link').first().hover();
    await page.evaluate(() => {
      location.hash = '/search?q=launch';
    });
    await expect(page.locator('.page--search')).toBeVisible();
    expect(resources).toEqual([]);
    for (const source of sources) {
      await page.evaluate((id) => {
        location.hash = '/content/' + encodeURIComponent(id);
      }, records[source]!.id);
      const gallery = page.getByTestId('content-media');
      await expect(gallery).toBeVisible();
      const image = gallery.locator('.yarl__slide_current img');
      await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(128);
      expect(await page.getByTestId('content-body').locator('img,video').count()).toBe(0);
      // Reveal is a button, or the item of a mail chip's File actions menu (MailAttachmentChips).
      await expect(
        page
          .getByRole('button', {
            name: new RegExp(
              `^(${process.platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder'}|File actions)$`,
            ),
          })
          .first(),
      ).toBeVisible();
      const filename = page.locator('.reader-attachment').first();
      await expect(filename).toBeVisible();
      await filename.focus();
      await expect(filename).toBeFocused();
      await page.screenshot({ path: info.outputPath(`${source}.png`) });
      // The same live reader is used in the Inbox split.
      const r = records[source]!;
      await page.evaluate(
        (path) => {
          location.hash = path;
        },
        `/inbox?source=${source}&account=${encodeURIComponent(r.account)}&record=${encodeURIComponent(r.id)}`,
      );
      // The Inbox reader shows a thumbnail strip; Preview opens the file in the viewer (message-attachment-previews).
      await page.getByRole('button', { name: /^Preview reader-photo\.(png|jpg)$/ }).click();
      await expect
        .poll(() =>
          page
            .getByTestId('pane-media-preview')
            .locator('.yarl__slide_current img')
            .evaluate((el: HTMLImageElement) => el.naturalWidth),
        )
        .toBe(128);
      await page.getByTestId('pane-media-preview').getByRole('button', { name: 'Close preview' }).click();
      await page.getByTestId('inbox-close-reader').click();
      await expect(page.getByTestId('content-media')).toHaveCount(0);
    }
    // Shipped controls: zoom, fullscreen/escape, both themes, narrow panes and 200% zoom.
    const gmail = records.gmail!;
    await page.evaluate(
      (path) => {
        location.hash = path;
      },
      `/inbox?source=gmail&account=${gmail.account}&record=${encodeURIComponent(gmail.id)}`,
    );
    await page.getByRole('button', { name: /^Preview reader-photo\.(png|jpg)$/ }).click();
    const gallery = page.locator('[data-testid=pane-media-preview], [data-testid=content-media]:has(.yarl__container)');
    await expect(gallery.getByRole('button', { name: 'Zoom in' })).toBeVisible();
    await gallery.getByRole('button', { name: 'Zoom in' }).click();
    await gallery.getByRole('button', { name: 'Zoom out' }).click();
    const preview = page.getByTestId('pane-media-preview');
    const frame = page.getByTestId('conversation-reader-frame');
    const windowState = () =>
      app!.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows()[0]!;
        return { bounds: w.getBounds(), fullscreen: w.isFullScreen() };
      });
    const before = await windowState();
    const checkBounds = async () => {
      const bounds = (await frame.boundingBox())!;
      const actual = (await preview.boundingBox())!;
      for (const k of ['x', 'y', 'width', 'height'] as const)
        expect(Math.abs(bounds[k] - actual[k])).toBeLessThanOrEqual(1);
      expect(await windowState()).toEqual(before);
      expect(await page.evaluate(() => document.fullscreenElement)).toBeNull();
    };
    await expect(preview).toBeVisible();
    await checkBounds();
    await preview.getByRole('button', { name: 'Full screen', exact: true }).click();
    await expect(preview.getByRole('button', { name: 'Close preview' })).toBeHidden();
    await checkBounds();
    await preview.hover();
    await expect(preview.getByRole('button', { name: 'Exit full screen' })).toBeVisible();
    const actions = preview.getByRole('button', { name: 'File actions' });
    await actions.click();
    await expect(page.getByRole('menuitem', { name: 'Save a copy' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(actions).toBeFocused();
    await expect(preview.getByRole('button', { name: 'Exit full screen' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(preview.getByRole('button', { name: 'Full screen', exact: true })).toBeVisible();
    await checkBounds();
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.evaluate(() => {
        localStorage.setItem('brief.appearance', 'system');
        window.dispatchEvent(new Event('brief:appearance-change'));
      });
      await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', theme);
      await page.setViewportSize({ width: 1024, height: 720 });
      expect(await gallery.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath(`inbox-${theme}-zoom-200.png`) });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    console.log('Media controls and layout checked');
    // Copied grants cannot be used by a foreign window or an iframe.
    const displayedUrl = await gallery.locator('.yarl__slide_current img').getAttribute('src');
    // Challenge a fresh, undecoded capability. Blink can reuse already-decoded pixels
    // inside the same origin without any resource request; that is not a file read.
    await page.evaluate((grant) => window.brief.releaseContentMedia(grant!), displayedUrl!.split('/')[3]);
    const challenge = await page.evaluate((id) => window.brief.contentMedia(id), gmail.id);
    const imageUrl = challenge!.attachments.find((a) => a.url)!.url;
    expect(
      await app.evaluate(async ({ BrowserWindow }, url) => {
        const w = new BrowserWindow({
          show: false,
          webPreferences: { contextIsolation: true, nodeIntegration: false },
        });
        try {
          await w.loadURL('data:text/html,<body>Foreign</body>');
          return await w.webContents.executeJavaScript(
            `new Promise(resolve=>{const i=new Image();i.onload=()=>resolve(i.naturalWidth);i.onerror=()=>resolve(0);i.src=${JSON.stringify(url)};document.body.append(i);})`,
          );
        } finally {
          w.close();
        }
      }, imageUrl),
    ).toBe(0);
    console.log('Foreign window denied');
    expect(imageUrl).not.toBe(displayedUrl);
    await page.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.name = 'foreign';
      frame.src = 'about:blank';
      document.body.append(frame);
    });
    // The foreign frame by name: an open email's original view is a child frame too (native-email-rendering).
    const child = page.frame({ name: 'foreign' })!;
    expect(child).toBeDefined();
    const iframe = await child.evaluate(async (url) => {
      const i = new Image();
      return await new Promise<number>((resolve) => {
        i.onload = () => resolve(i.naturalWidth);
        i.onerror = () => resolve(0);
        i.src = url!;
        document.body.append(i);
      });
    }, imageUrl);
    await page.locator('iframe[name="foreign"]').evaluate((el) => el.remove());
    console.log('Foreign iframe denied, including parent-loader attribution');
    expect(iframe).toBe(0);
    expect(
      await page.evaluate(async (url) => {
        const i = new Image();
        return await new Promise<number>((resolve) => {
          i.onload = () => resolve(i.naturalWidth);
          i.onerror = () => resolve(0);
          i.src = url!;
          document.body.append(i);
        });
      }, imageUrl),
    ).toBe(0);
    await page.evaluate((grant) => window.brief.releaseContentMedia(grant), challenge!.grantId);
    expect(await gallery.locator('.yarl__slide_current img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(
      128,
    );
    // Keep-disconnected leaves the verified copy readable and does not re-download.
    await page.evaluate(
      (accountId) => window.brief.disconnectConnector('gmail', { retention: 'keep', accountId }),
      gmail.account,
    );
    await expect
      .poll(() => gallery.locator('.yarl__slide_current img').evaluate((i: HTMLImageElement) => i.naturalWidth))
      .toBe(128);
    console.log('Retained copy checked');
    // A second existing attachment completes while the reader is open. No adjacent fetch.
    // The compact Inbox reader previews 1 file at a time (message-attachment-previews). The full reader in Content
    // shows every file of the record in one viewer, so the arrival of the second file is checked there.
    await page.evaluate((id) => {
      location.hash = '/content/' + encodeURIComponent(id);
    }, gmail.id);
    await expect
      .poll(() => gallery.locator('.yarl__slide_current img').evaluate((i: HTMLImageElement) => i.naturalWidth))
      .toBe(128);
    const mixed = new Database(join(profile, 'brief.db'));
    const second = mixed
      .prepare(
        "SELECT a.id,d.relative_path path FROM gmail_attachments a JOIN gmail_attachment_downloads d ON d.attachment_id=a.id WHERE a.record_id=? AND a.id<>? AND a.body_format IS NULL AND d.state='downloaded' LIMIT 1",
      )
      .get(gmail.id, gmail.attachment) as { id: string; path: string };
    expect(second).toBeDefined();
    const clip = readFileSync('src/connectors/testing/media/clip.webm');
    writeFileSync(join(profile, 'source-files', 'gmail', second.path), clip);
    mixed
      .prepare("UPDATE gmail_attachments SET mime_type='video/webm',filename='arriving-video.webm' WHERE id=?")
      .run(second.id);
    mixed
      .prepare("UPDATE gmail_attachment_downloads SET state='pending',byte_count=?,digest=? WHERE attachment_id=?")
      .run(clip.length, createHash('sha256').update(clip).digest('hex'), second.id);
    await app.evaluate(
      ({ BrowserWindow }, account) =>
        BrowserWindow.getAllWindows()[0]!.webContents.send('brief:source-data-changed', {
          accountId: account,
          sequence: 3,
        }),
      gmail.account,
    );
    await expect(page.getByRole('button', { name: 'Cancel download' })).toBeVisible();
    const beforeArrival = resources.length;
    mixed.prepare("UPDATE gmail_attachment_downloads SET state='downloaded' WHERE attachment_id=?").run(second.id);
    mixed.close();
    await app.evaluate(
      ({ BrowserWindow }, account) =>
        BrowserWindow.getAllWindows()[0]!.webContents.send('brief:source-data-changed', {
          accountId: account,
          sequence: 4,
        }),
      gmail.account,
    );
    await expect(gallery.getByRole('button', { name: 'Next' })).toBeEnabled();
    await expect
      .poll(() => gallery.locator('.yarl__slide_current img').evaluate((i: HTMLImageElement) => i.naturalWidth))
      .toBe(128);
    expect(resources.slice(beforeArrival).some((url) => url.endsWith('/' + second.id))).toBe(false);
    await gallery.getByRole('button', { name: 'Next' }).focus();
    await page.keyboard.press('Enter');
    await expect(gallery.locator('video')).toBeVisible();
    await expect
      .poll(() => gallery.locator('video').evaluate((v: HTMLVideoElement) => v.readyState))
      .toBeGreaterThanOrEqual(1);
    expect(await gallery.locator('video').evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    const nameEdit = new Database(join(profile, 'brief.db'));
    nameEdit.prepare("UPDATE gmail_attachments SET filename='updated-caption.webm' WHERE id=?").run(second.id);
    nameEdit.close();
    await app.evaluate(
      ({ BrowserWindow }, account) =>
        BrowserWindow.getAllWindows()[0]!.webContents.send('brief:source-data-changed', {
          accountId: account,
          sequence: 5,
        }),
      gmail.account,
    );
    await expect(gallery.locator('.yarl__slide_title')).toHaveText('updated-caption.webm');
    await expect(gallery.locator('video')).toBeVisible();
    await page.evaluate(() => {
      location.hash = '/content?source=imessage';
    });
    console.log('Mixed arrival and selection checked');
    // The existing acquired Gmail file becomes a synthetic video in this fixture profile.
    const g = records.gmail!,
      videoBytes = readFileSync('src/connectors/testing/media/clip.webm');
    const edit = new Database(join(profile, 'brief.db'));
    const path = (
      edit
        .prepare('SELECT relative_path path FROM gmail_attachment_downloads WHERE attachment_id=?')
        .get(g.attachment) as { path: string }
    ).path;
    writeFileSync(join(profile, 'source-files', 'gmail', path), videoBytes);
    edit
      .prepare("UPDATE gmail_attachments SET filename='reader-video.webm',mime_type='video/webm' WHERE id=?")
      .run(g.attachment);
    edit
      .prepare('UPDATE gmail_attachment_downloads SET byte_count=?,digest=? WHERE attachment_id=?')
      .run(videoBytes.length, createHash('sha256').update(videoBytes).digest('hex'), g.attachment);
    edit.close();
    await page.evaluate((id) => {
      location.hash = '/content/' + encodeURIComponent(id);
    }, g.id);
    const video = page.getByTestId('content-media').locator('.yarl__slide_current video');
    await expect(video).toBeVisible();
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(1);
    expect(
      await video.evaluate((v: HTMLVideoElement) => ({ paused: v.paused, autoplay: v.autoplay, controls: v.controls })),
    ).toEqual({ paused: true, autoplay: false, controls: true });
    await video.evaluate(async (v: HTMLVideoElement) => {
      await v.play();
      v.currentTime = 1;
    });
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThanOrEqual(1);
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.seeking)).toBe(false);
    await video.evaluate((v: HTMLVideoElement) => v.pause());
    const oldUrl = await video.locator('source').getAttribute('src');
    expect(oldUrl).toMatch(/^brief-media:/);
    await page.evaluate(() => {
      location.hash = '/content?source=gmail';
    });
    await expect(video).toHaveCount(0);
    // Decoder permission is narrower than generic fetch, including the application's own main fetch.
    expect(
      await app.evaluate(async ({ session }, url) => {
        try {
          return (await session.defaultSession.fetch(url!)).status;
        } catch {
          return 0;
        }
      }, oldUrl),
    ).not.toBe(200);
    await page.evaluate((id) => {
      location.hash = '/content/' + encodeURIComponent(id);
    }, g.id);
    await expect(video).toBeVisible();
    expect(await video.locator('source').getAttribute('src')).not.toBe(oldUrl);
    expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
    // Replacing metadata revokes the previous grant, then re-reads the active item.
    const replacedUrl = await video.locator('source').getAttribute('src');
    const replacement = new Database(join(profile, 'brief.db'));
    replacement.prepare('UPDATE source_records SET revision=revision+1 WHERE id=?').run(g.id);
    replacement.close();
    await app.evaluate(
      ({ BrowserWindow }, account) =>
        BrowserWindow.getAllWindows()[0]!.webContents.send('brief:source-data-changed', {
          accountId: account,
          sequence: 1,
        }),
      g.account,
    );
    await expect.poll(() => video.locator('source').getAttribute('src')).not.toBe(replacedUrl);
    // A large local original keeps the independent body and list navigation responsive.
    await page.evaluate(() => {
      location.hash = '/content?source=gmail';
    });
    const largePath = join(profile, 'source-files', 'gmail', path);
    appendFileSync(largePath, Buffer.alloc(32 * 1024 * 1024));
    const largeDb = new Database(join(profile, 'brief.db')),
      largeBytes = readFileSync(largePath);
    largeDb
      .prepare('UPDATE gmail_attachment_downloads SET byte_count=?,digest=? WHERE attachment_id=?')
      .run(largeBytes.length, createHash('sha256').update(largeBytes).digest('hex'), g.attachment);
    largeDb.close();
    await page.evaluate((id) => {
      location.hash = '/content/' + encodeURIComponent(id);
    }, g.id);
    await expect(page.getByTestId('content-body')).toContainText('Readable prose');
    await expect(video).toBeVisible();
    const started = Date.now();
    await page.getByRole('button', { name: '← Content', exact: true }).click();
    await expect(page.getByTestId('content-list')).toBeVisible();
    expect(Date.now() - started).toBeLessThan(3000);
    // Rapid selection accepts only the final detail's media.
    await page.evaluate((id) => {
      location.hash = '/content/' + encodeURIComponent(id);
    }, g.id);
    const imsg = records.imessage!;
    await page.evaluate((id) => {
      location.hash = '/content/' + encodeURIComponent(id);
    }, imsg.id);
    const finalImage = page.getByTestId('content-media').locator('.yarl__slide_current img');
    await expect.poll(() => finalImage.getAttribute('src')).toMatch(new RegExp('/' + imsg.attachment + '$'));
    await expect.poll(() => finalImage.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(128);
    // A WhatsApp tombstone Brief holds no retained version for (written here directly, as a pre-upgrade profile has
    // it) removes its media without affecting another selected record. A retained Deleted at source message keeps
    // its verified media in the retained detail reader (src/db/contentMedia.test.ts, src/main/media/contentMedia.test.ts).
    const wa = records.whatsapp!;
    await page.evaluate((id) => {
      location.hash = '/content/' + encodeURIComponent(id);
    }, wa.id);
    await expect(page.getByTestId('content-media')).toBeVisible();
    const tombstone = new Database(join(profile, 'brief.db'));
    tombstone
      .prepare("UPDATE whatsapp_messages SET deleted_at=?,deletion_reason='sender-deleted' WHERE record_id=?")
      .run(Date.now(), wa.id);
    tombstone.close();
    await app.evaluate(
      ({ BrowserWindow }, account) =>
        BrowserWindow.getAllWindows()[0]!.webContents.send('brief:source-data-changed', {
          accountId: account,
          sequence: 2,
        }),
      wa.account,
    );
    await expect(page.getByTestId('whatsapp-deleted')).toBeVisible();
    await expect(page.getByTestId('content-media')).toHaveCount(0);
    await page.evaluate((id) => {
      location.hash = '/content/' + encodeURIComponent(id);
    }, g.id);
    await expect(video).toBeVisible();
    // Use an undecoded capability: Blink may reuse bytes already decoded under
    // the displayed URL without requesting the now-deleted file again.
    const deletionChallenge = await page.evaluate((id) => window.brief.contentMedia(id), g.id);
    const deletedUrl = deletionChallenge!.attachments.find((a) => a.id === g.attachment)!.url;
    expect(deletedUrl).not.toBe(await video.locator('source').getAttribute('src'));
    const removed = await page.evaluate(
      (accountId) => window.brief.deleteSourceData('gmail', { accountId }),
      g.account,
    );
    expect(removed.status, removed.error).toBe('not-connected');
    // retain-deleted-source-records: the open reader learns of the account Delete at once and shows Deleted from Brief.
    await expect(page.getByRole('heading', { name: 'Deleted from Brief' })).toBeVisible();
    await expect(page.getByTestId('content-media')).toHaveCount(0);
    expect(
      await page.evaluate(
        (url) =>
          new Promise<boolean>((resolve, reject) => {
            const probe = document.createElement('video');
            probe.preload = 'metadata';
            // Chromium retries a failed media resource before dispatching its terminal error.
            const timer = setTimeout(() => {
              probe.remove();
              reject(Error('Deleted media probe did not settle'));
            }, 35000);
            const done = (denied: boolean) => {
              clearTimeout(timer);
              probe.onloadedmetadata = null;
              probe.onerror = null;
              probe.removeAttribute('src');
              probe.load();
              probe.remove();
              resolve(denied);
            };
            probe.onloadedmetadata = () => done(false);
            probe.onerror = () => done(true);
            document.body.append(probe);
            probe.src = url!;
            probe.load();
          }),
        deletedUrl,
      ),
    ).toBe(true);
    expect(remote).toEqual([]);
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});
