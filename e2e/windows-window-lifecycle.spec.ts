import { expect, test, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { acquiredMediaRecord, publishMediaFixture } from './helpers/mediaFixtures';

test.skip(process.platform !== 'win32', 'Windows main-window close and taskbar lifecycle');
async function openPdf(app: ElectronApplication, main: Page, recordId: string): Promise<Page> {
  await main.evaluate((id) => {
    location.hash = '/content/' + encodeURIComponent(id);
  }, recordId);
  const opened = app.waitForEvent('window');
  await main.locator('button.reader-attachment').filter({ hasText: 'document.pdf' }).click();
  const pdf = await opened;
  await expect(pdf.locator('.page canvas').first()).toBeVisible({ timeout: 30000 });
  return pdf;
}

test('main-window close quits with a PDF open while the renderer can still save, then the profile reopens', async () => {
  test.setTimeout(60000);
  const owner = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    await seedRetainedAppleFixtures(owner.profileDir, { appleMail: true });
    const record = acquiredMediaRecord(owner.profileDir, 'apple-mail');
    publishMediaFixture(owner.profileDir, 'apple-mail', record, 'formats/document.pdf', 'application/pdf');
    app = await electron.launch({ args: ['.', '--user-data-dir=' + owner.profileDir], env: { ...process.env } });
    const main = await app.firstWindow();
    await main.waitForFunction(() => !!window.brief);
    const pdf = await openPdf(app, main, record.id);
    // Closing the auxiliary viewer alone must leave the real main window usable.
    await pdf.close();
    await expect(main.getByTestId('app-shell')).toBeVisible();
    await openPdf(app, main, record.id);
    const receipt = join(owner.root, 'before-quit.json');
    const id = await app.evaluate(
      ({ BrowserWindow }, url) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === url)!.id,
      main.url(),
    );
    await app.evaluate(
      ({ app, BrowserWindow }, { id, receipt }) => {
        app.once('before-quit', () => {
          const main = BrowserWindow.fromId(id);
          process.getBuiltinModule('fs')!.writeFileSync(
            receipt,
            JSON.stringify({
              mainAlive: !!main && !main.isDestroyed(),
              rendererAlive: !!main && !main.webContents.isDestroyed(),
            }),
          );
        });
      },
      { id, receipt },
    );
    const closed = app.waitForEvent('close', { timeout: 15000 });
    await app.evaluate(({ BrowserWindow }, id) => {
      BrowserWindow.fromId(id)!.close();
    }, id);
    await closed;
    app = undefined;
    expect(JSON.parse(readFileSync(receipt, 'utf8'))).toEqual({ mainAlive: true, rendererAlive: true });
    app = await electron.launch({ args: ['.', '--user-data-dir=' + owner.profileDir], env: { ...process.env } });
    const reopened = await app.firstWindow();
    await reopened.waitForFunction(() => !!window.brief);
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  } finally {
    await app?.close();
    owner.cleanup();
  }
});

test('activation and a second launch restore the main window while a PDF is foreground', async () => {
  test.setTimeout(60000);
  const owner = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    await seedRetainedAppleFixtures(owner.profileDir, { appleMail: true });
    const record = acquiredMediaRecord(owner.profileDir, 'apple-mail');
    publishMediaFixture(owner.profileDir, 'apple-mail', record, 'formats/document.pdf', 'application/pdf');
    app = await electron.launch({ args: ['.', '--user-data-dir=' + owner.profileDir], env: { ...process.env } });
    const main = await app.firstWindow();
    await main.waitForFunction(() => !!window.brief);
    const pdf = await openPdf(app, main, record.id);
    const facts = await app.evaluate(({ BrowserWindow }, url) => {
      const main = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === url)!;
      main.minimize();
      return { id: main.id, executable: process.execPath };
    }, main.url());
    await pdf.bringToFront();
    await app.evaluate(({ app }) => {
      app.emit('activate');
    });
    await expect
      .poll(() =>
        app!.evaluate(
          ({ BrowserWindow }, id) => ({
            minimized: BrowserWindow.fromId(id)?.isMinimized(),
            focused: BrowserWindow.fromId(id)?.isFocused(),
          }),
          facts.id,
        ),
      )
      .toEqual({ minimized: false, focused: true });
    await app.evaluate(({ BrowserWindow }, id) => {
      BrowserWindow.fromId(id)!.minimize();
    }, facts.id);
    await pdf.bringToFront();
    const child = spawn(facts.executable, ['.', '--user-data-dir=' + owner.profileDir], {
      cwd: process.cwd(),
      env: { ...process.env },
      stdio: 'ignore',
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(Error('Second owned launch did not exit'));
      }, 20000);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('close', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    expect(code).toBe(0);
    await expect
      .poll(() =>
        app!.evaluate(({ BrowserWindow }, id) => {
          const main = BrowserWindow.fromId(id);
          return {
            minimized: main?.isMinimized(),
            focused: main?.isFocused(),
            windows: BrowserWindow.getAllWindows().length,
          };
        }, facts.id),
      )
      .toEqual({ minimized: false, focused: true, windows: 2 });
  } finally {
    await app?.close();
    owner.cleanup();
  }
});
