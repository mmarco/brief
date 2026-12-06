import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { acquiredMediaRecord, publishMediaFixture } from './helpers/mediaFixtures';

test('Windows packaged PDF uses the pinned read-only host in a sandbox without developer PATH', async () => {
  test.skip(process.platform !== 'win32' || process.arch !== 'arm64', 'Native Windows ARM64 package acceptance');
  test.setTimeout(90000);
  const folder = resolve(process.env.BRIEF_PACKAGED_TEST_DIR ?? 'release/windows-arm64/win-arm64-unpacked');
  const executablePath = join(folder, 'Brief.exe');
  expect(existsSync(executablePath), 'Build the Windows ARM64 package first').toBe(true);
  const owner = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    await seedRetainedAppleFixtures(owner.profileDir, { appleMail: true });
    const record = acquiredMediaRecord(owner.profileDir, 'apple-mail');
    publishMediaFixture(owner.profileDir, 'apple-mail', record, 'formats/document.pdf', 'application/pdf');
    const home = join(owner.root, 'packaged home Ω &');
    mkdirSync(home);
    const system32 = join(process.env.SystemRoot!, 'System32');
    app = await electron.launch({
      executablePath,
      args: ['--user-data-dir=' + owner.profileDir],
      env: {
        SystemRoot: process.env.SystemRoot!,
        WINDIR: process.env.SystemRoot!,
        PATH: system32,
        TEMP: owner.root,
        TMP: owner.root,
        HOME: home,
        USERPROFILE: home,
        APPDATA: join(home, 'AppData/Roaming'),
        LOCALAPPDATA: join(home, 'AppData/Local'),
      },
    });
    const identity = await app.evaluate(({ app }) => ({
      packaged: app.isPackaged,
      resources: process.resourcesPath,
      profile: app.getPath('userData'),
      path: process.env.PATH,
    }));
    expect(identity.packaged).toBe(true);
    expect(realpathSync(identity.resources)).toBe(realpathSync(join(folder, 'resources')));
    expect(realpathSync(identity.profile)).toBe(realpathSync(owner.profileDir));
    expect(identity.path).toBe(system32);
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate((id) => {
      location.hash = '/content/' + encodeURIComponent(id);
    }, record.id);
    const opening = page.context().waitForEvent('page');
    await page.locator('button.reader-attachment').filter({ hasText: 'document.pdf' }).click();
    const pdf = await opening;
    await pdf.waitForFunction(
      () => {
        const viewer = (window as unknown as { PDFViewerApplication?: { pdfDocument?: { numPages: number } } })
          .PDFViewerApplication;
        return viewer?.pdfDocument?.numPages === 2;
      },
      null,
      { timeout: 30000 },
    );
    await expect(pdf.locator('.page canvas').first()).toBeVisible();
    expect(await pdf.evaluate(() => ({ node: typeof window.require, brief: typeof window.brief }))).toEqual({
      node: 'undefined',
      brief: 'undefined',
    });
    for (const control of ['#downloadButton', '#printButton', '#editorModeButtons'])
      await expect(pdf.locator(control)).toBeHidden();
    await pdf.close();
  } finally {
    await app?.close();
    owner.cleanup();
  }
});
