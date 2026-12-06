/** P1 only: visual foundation against a disposable copy of the owned real-data snapshot. */
import { test, expect, _electron as electron, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';

const snapshot = process.env.BRIEF_MANUSCRIPT_PROFILE;
const sql = (db: string, query: string): string =>
  execFileSync('/usr/bin/sqlite3', ['-readonly', db, query], { encoding: 'utf8' }).trim();

/** The weakest status-mark label on the Apple Settings page against its page (the FDA badge became a status mark). */
async function measuredBadgeContrast(page: Page): Promise<number> {
  const ratios = await page.locator('[data-testid="settings-brand-apple"] .brief-status-mark').evaluateAll((marks) =>
    marks.map((badge) => {
      const row = badge.closest('.settings-page')!;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = getComputedStyle(document.body).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      ctx.fillStyle = getComputedStyle(row).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      ctx.fillStyle = getComputedStyle(badge).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
      const background = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = getComputedStyle(badge).color;
      ctx.fillRect(0, 0, 1, 1);
      const foreground = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
      const luminance = (rgb: number[]): number =>
        rgb
          .map((value) => {
            const n = value / 255;
            return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
          })
          .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
      const [bright, dim] = [luminance(background), luminance(foreground)].sort((a, b) => b - a);
      return (bright! + 0.05) / (dim! + 0.05);
    }),
  );
  return Math.min(...ratios);
}

test('P1 local assets, contrast and long real data survive themes and compact width', async () => {
  test.skip(!snapshot, 'Set BRIEF_MANUSCRIPT_PROFILE to the owned P0 snapshot');
  test.setTimeout(300_000);
  for (const flag of [
    'BRIEF_GMAIL_FIXTURE',
    'BRIEF_IMESSAGE_FIXTURE',
    'BRIEF_APPLE_MAIL_FIXTURE',
    'BRIEF_APPLE_NOTES_FIXTURE',
    'BRIEF_CONTACTS_FIXTURE',
  ]) {
    expect(process.env[flag], `real-data run has ${flag}`).toBeUndefined();
  }
  const prepared = snapshot!;
  const meta = JSON.parse(readFileSync(join(prepared, 'snapshot-summary.json'), 'utf8')) as {
    createdAt: string;
    schema: number;
  };
  const evidence = join(prepared, 'evidence');
  mkdirSync(evidence, { recursive: true, mode: 0o700 });
  const db = join(prepared, 'brief.db');
  const longContactId = sql(
    db,
    'SELECT id FROM contacts WHERE length(display_name)>30 ORDER BY length(display_name) DESC LIMIT 1',
  );
  const longMessageId = sql(
    db,
    'SELECT record_id FROM gmail_messages WHERE length(title)>80 ORDER BY length(title) DESC LIMIT 1',
  );
  const aggregate = {
    longContacts: Number(sql(db, 'SELECT count(*) FROM contacts WHERE length(display_name)>30')),
    longSubjects: Number(sql(db, 'SELECT count(*) FROM gmail_messages WHERE length(title)>80')),
    contactsWithPhoto: Number(sql(db, 'SELECT count(*) FROM contacts WHERE avatar_uri IS NOT NULL')),
  };
  expect(longContactId).not.toBe('');
  expect(longMessageId).not.toBe('');
  const run = mkdtempSync(join(tmpdir(), 'brief-manuscript-p1-run-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  let launchAttempted = false;
  try {
    cpSync(db, join(run, 'brief.db'));
    if (existsSync(join(prepared, 'preferences.json')))
      cpSync(join(prepared, 'preferences.json'), join(run, 'preferences.json'));
    if (existsSync(join(prepared, 'source-files')))
      cpSync(join(prepared, 'source-files'), join(run, 'source-files'), { recursive: true });
    launchAttempted = true;
    app = await launchServices(run, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief), null, { timeout: 60_000 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.clock.setFixedTime(new Date(meta.createdAt));
    const requests: string[] = [];
    page.on('request', (request) => requests.push(request.url()));
    await page.context().setOffline(true);
    await page.reload();
    await page.waitForFunction(() => Boolean(window.brief), null, { timeout: 60_000 });
    const environment = await page.evaluate(() => ({
      locale: navigator.language,
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      dpr: devicePixelRatio,
      viewport: [innerWidth, innerHeight],
    }));
    expect(environment).toEqual({ locale: 'en-US', zone: 'America/New_York', dpr: 1, viewport: [1440, 900] });

    await page.evaluate((id) => {
      location.hash = `/contact/${encodeURIComponent(id)}`;
    }, longContactId);
    const name = page.locator('.contact-header__name');
    await expect(name).toBeVisible();
    expect((await name.textContent())?.length).toBeGreaterThan(30);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(evidence, 'p1-long-person-light.png') });
    await page.evaluate((id) => {
      location.hash = `/content/${encodeURIComponent(id)}`;
    }, longMessageId);
    await expect(page.getByTestId('content-detail')).toBeVisible();
    const subject = page.getByTestId('content-detail').locator('h1').first();
    await expect(subject).toBeVisible();
    expect((await subject.textContent())?.length).toBeGreaterThan(80);
    await page.screenshot({ path: join(evidence, 'p1-long-subject-light.png') });

    await page.evaluate(() => {
      location.hash = '/settings/apple';
    });
    await expect(page.getByTestId('settings-brand-apple')).toBeVisible();
    // Settings shows each app's local artwork on its row (settings-brand-accounts).
    // App rows render once connector status loads, which takes a while on a large profile.
    await expect
      .poll(() => page.locator('[data-testid="settings-brand-apple"] .brief-source-logo img').count(), {
        timeout: 60_000,
      })
      .toBeGreaterThan(0);
    const logoCount = await page.locator('[data-testid="settings-brand-apple"] .brief-source-logo img').count();
    const lightBadgeContrast = await measuredBadgeContrast(page);
    expect(lightBadgeContrast).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: join(evidence, 'p1-settings-light.png') });
    await page.evaluate(() => {
      location.hash = '/settings/general';
    });
    await page.getByTestId('appearance-system').click();
    await page.evaluate(() => {
      location.hash = '/settings/apple';
    });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');
    const dark = await page.locator('[data-testid="app-shell"]').evaluate((element) => {
      const css = getComputedStyle(element);
      return {
        paper: css.getPropertyValue('--brief-paper').trim(),
        ink: css.getPropertyValue('--brief-ink').trim(),
        focus: css.getPropertyValue('--brief-focus').trim(),
      };
    });
    expect(dark).toEqual({ paper: '#191a18', ink: '#f4f3ee', focus: '#a6c3ff' });
    const darkBadgeContrast = await measuredBadgeContrast(page);
    expect(darkBadgeContrast).toBeGreaterThanOrEqual(4.5);
    await page.screenshot({ path: join(evidence, 'p1-settings-dark.png') });

    await page.evaluate((id) => {
      location.hash = `/contact/${encodeURIComponent(id)}`;
    }, longContactId);
    await expect(name).toBeVisible();
    await page.setViewportSize({ width: 1024, height: 720 });
    await page.screenshot({ path: join(evidence, 'p1-long-person-compact.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(requests.filter((url) => /^https?:/.test(url))).toEqual([]);

    const codeRevision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const dirty =
      execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).trim().length > 0;
    writeFileSync(
      join(evidence, 'p1-foundation-summary.json'),
      `${JSON.stringify(
        {
          codeRevision,
          codeTreeDirty: dirty,
          snapshotAt: meta.createdAt,
          schema: meta.schema,
          environment,
          aggregate,
          logoCount,
          dark,
          settingsBadgeContrast: { light: lightBadgeContrast, dark: darkBadgeContrast },
          offlineHttpRequests: 0,
          photoCoverageGap: aggregate.contactsWithPhoto === 0,
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
  } finally {
    if (app) {
      await app.close();
      rmSync(run, { recursive: true, force: true });
    } else if (!launchAttempted) {
      rmSync(run, { recursive: true, force: true });
    } else {
      console.warn(`Isolated profile retained after launch failure: ${run}`);
    }
  }
});

test('P1 local source artwork, fonts and contrast survive native 200 percent zoom', async () => {
  test.skip(!snapshot, 'Set BRIEF_MANUSCRIPT_PROFILE to the owned P0 snapshot');
  test.setTimeout(180_000);
  const prepared = snapshot!;
  const db = join(prepared, 'brief.db');
  const evidence = join(prepared, 'evidence');
  const run = mkdtempSync(join(tmpdir(), 'brief-manuscript-p1-zoom-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  let launchAttempted = false;
  try {
    cpSync(db, join(run, 'brief.db'));
    if (existsSync(join(prepared, 'preferences.json')))
      cpSync(join(prepared, 'preferences.json'), join(run, 'preferences.json'));
    launchAttempted = true;
    app = await electron.launch({ args: ['.', `--user-data-dir=${run}`], env: { ...process.env } });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setContentSize(1440, 900);
      window.webContents.setZoomFactor(2);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(720);
    const requests: string[] = [];
    page.on('request', (request) => requests.push(request.url()));
    await page.context().setOffline(true);
    await page.evaluate(() => {
      location.hash = '/settings/apple';
    });
    await expect(page.getByTestId('settings-page')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const logos = page.locator('[data-testid="settings-brand-apple"] .brief-source-logo img');
    await expect.poll(() => logos.count(), { timeout: 60_000 }).toBeGreaterThan(0);
    await expect
      .poll(() =>
        logos.evaluateAll((images) =>
          images.every(
            (image) =>
              (image as HTMLImageElement).complete &&
              (image as HTMLImageElement).naturalWidth > 0 &&
              Boolean(image.closest('[role="img"]')?.getAttribute('aria-label')),
          ),
        ),
      )
      .toBe(true);
    const badgeContrast = await measuredBadgeContrast(page);
    expect(badgeContrast).toBeGreaterThanOrEqual(4.5);
    const fontChecks = await page.evaluate(async () => {
      const faces = ['16px Newsreader', '16px Lato', '16px "IBM Plex Mono"', '16px "Material Symbols Outlined"'];
      await Promise.all(faces.map((face) => document.fonts.load(face)));
      return Object.fromEntries(faces.map((face) => [face, document.fonts.check(face)]));
    });
    expect(Object.values(fontChecks).every(Boolean)).toBe(true);
    expect(requests.filter((url) => /^https?:/.test(url))).toEqual([]);
    await page.screenshot({ path: join(evidence, 'p1-settings-native-zoom.png') });
    writeFileSync(
      join(evidence, 'p1-zoom-foundation-summary.json'),
      `${JSON.stringify(
        {
          nativeZoom: 2,
          viewportWidthCss: 720,
          logos: await logos.count(),
          badgeContrast,
          fontChecks,
          offlineHttpRequests: 0,
          shellAndContactLayout: 'P2',
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
  } finally {
    await app?.close();
    if (app) rmSync(run, { recursive: true, force: true });
    else if (!launchAttempted) rmSync(run, { recursive: true, force: true });
    else console.warn(`Isolated profile retained after launch failure: ${run}`);
  }
});
