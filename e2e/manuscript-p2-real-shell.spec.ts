/** P2 acceptance on a disposable copy of an owned, consistent real snapshot. */
import { test, expect, _electron as electron } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';

const snapshot = process.env.BRIEF_MANUSCRIPT_PROFILE;
const sql = (db: string, query: string): string =>
  execFileSync('/usr/bin/sqlite3', ['-readonly', db, query], { encoding: 'utf8' }).trim();
const flags = [
  'BRIEF_GMAIL_FIXTURE',
  'BRIEF_IMESSAGE_FIXTURE',
  'BRIEF_APPLE_MAIL_FIXTURE',
  'BRIEF_APPLE_NOTES_FIXTURE',
  'BRIEF_CONTACTS_FIXTURE',
];

function copiedProfile(prepared: string): string {
  const run = mkdtempSync(join(tmpdir(), 'brief-manuscript-p2-run-'));
  cpSync(join(prepared, 'brief.db'), join(run, 'brief.db'));
  if (existsSync(join(prepared, 'preferences.json')))
    cpSync(join(prepared, 'preferences.json'), join(run, 'preferences.json'));
  if (existsSync(join(prepared, 'source-files')))
    cpSync(join(prepared, 'source-files'), join(run, 'source-files'), { recursive: true });
  return run;
}

test('P2 native zoom opens a long real Contact in compact navigation', async () => {
  test.skip(!snapshot, 'Set BRIEF_MANUSCRIPT_PROFILE to an owned real-data snapshot');
  test.setTimeout(180_000);
  const prepared = snapshot!;
  const db = join(prepared, 'brief.db');
  const id = sql(
    db,
    'SELECT id FROM contacts WHERE length(display_name)>30 ORDER BY length(display_name) DESC LIMIT 1',
  );
  expect(id).not.toBe('');
  const evidence = join(prepared, 'evidence');
  const run = copiedProfile(prepared);
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ args: ['.', `--user-data-dir=${run}`], env: { ...process.env } });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.evaluate((contactId) => {
      location.hash = `/contact/${encodeURIComponent(contactId)}`;
    }, id);
    const heading = page.locator('.contact-header__name');
    await expect(heading).toBeVisible();
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setContentSize(1440, 900);
      window.webContents.setZoomFactor(2);
    });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(720);
    await page.evaluate(() => {
      location.hash = '/contacts';
    });
    await expect(page.getByRole('heading', { name: 'People', exact: true })).toBeVisible();
    await page.evaluate((contactId) => {
      location.hash = `/contact/${encodeURIComponent(contactId)}`;
    }, id);
    await expect(heading).toBeVisible();
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(720);
    await expect(page.getByTestId('app-shell')).toHaveClass(/shell--compact/);
    await expect(page.getByTestId('shell-nav-toggle')).toBeVisible();
    const geometry = await heading.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return {
        left: box.left,
        right: box.right,
        width: innerWidth,
        headingClientWidth: element.clientWidth,
        headingScrollWidth: element.scrollWidth,
        scrollWidth: document.documentElement.scrollWidth,
      };
    });
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(geometry.width + 1);
    expect(geometry.headingScrollWidth).toBeLessThanOrEqual(geometry.headingClientWidth + 1);
    expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width + 1);
    await page.getByTestId('shell-nav-toggle').click();
    await expect(page.getByTestId('shell-sidebar').getByRole('link', { name: 'People' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('shell-nav-toggle')).toBeFocused();
    await page.screenshot({ path: join(evidence, 'p2-long-person-native-zoom.png') });
    writeFileSync(
      join(evidence, 'p2-zoom-summary.json'),
      `${JSON.stringify(
        {
          nativeZoom: 2,
          viewportCss: 720,
          routeNavigationAtZoom: true,
          compactShell: true,
          longContactVisible: true,
          geometry,
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
  } finally {
    await app?.close();
    rmSync(run, { recursive: true, force: true });
  }
});

test('P2 People shell, card tabs, reader and saved Ask use actual stored data', async () => {
  test.skip(!snapshot, 'Set BRIEF_MANUSCRIPT_PROFILE to an owned real-data snapshot');
  test.setTimeout(300_000);
  for (const flag of flags) expect(process.env[flag]).toBeUndefined();
  const prepared = snapshot!;
  const db = join(prepared, 'brief.db');
  const evidence = join(prepared, 'evidence');
  mkdirSync(evidence, { recursive: true, mode: 0o700 });
  const apple = sql(
    db,
    'SELECT a.record_id FROM apple_contacts_cards a JOIN contact_source_cards c ON c.record_id=a.record_id LIMIT 1',
  );
  const google = sql(
    db,
    'SELECT g.account_id || char(10) || g.record_id FROM google_contacts_cards g JOIN contact_source_cards c ON c.record_id=g.record_id LIMIT 1',
  ).split('\n');
  const gmail = sql(db, 'SELECT record_id FROM gmail_messages WHERE length(title)>80 LIMIT 1');
  expect(apple).not.toBe('');
  expect(google).toHaveLength(2);
  expect(gmail).not.toBe('');
  const run = copiedProfile(prepared);
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(run, {});
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.setViewportSize({ width: 1440, height: 900 });
    const chatsBefore = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    await page.evaluate(() => {
      location.hash = '/contacts';
    });
    await expect(page.locator('aside.sidebar').getByRole('link', { name: 'People' })).toBeVisible();
    expect(await page.locator('aside.sidebar').getByRole('link', { name: 'People' }).count()).toBe(1);
    expect(
      await page
        .locator('aside.sidebar')
        .getByRole('link', { name: /Apple cards|Google cards/ })
        .count(),
    ).toBe(0);
    await page.keyboard.press('Meta+k');
    await expect(page.getByRole('combobox', { name: 'Search', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');

    await page.evaluate((id) => {
      location.hash = `/apple-contacts?record=${encodeURIComponent(id)}`;
    }, apple);
    await expect(page.getByRole('tab', { name: 'Apple cards' })).toHaveAttribute('data-state', 'active');
    await expect(page.getByRole('region', { name: 'Apple card detail' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'View Contact in Brief' })).toBeVisible();
    await page.getByRole('link', { name: 'View Contact in Brief' }).click();
    await expect(page.locator('.brief-contact__layout')).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('region', { name: 'Apple card detail' })).toBeVisible();

    await page.evaluate(([account, record]) => {
      location.hash = `/google-contacts?account=${encodeURIComponent(account!)}&record=${encodeURIComponent(record!)}`;
    }, google);
    await expect(page.getByRole('tab', { name: 'Google cards' })).toHaveAttribute('data-state', 'active');
    await expect(page.getByRole('region', { name: 'Google card detail' })).toBeVisible();
    await page.reload();
    await page.waitForFunction(() => Boolean(window.brief));
    await expect(page.getByRole('region', { name: 'Google card detail' })).toBeVisible();
    await page.getByRole('tab', { name: 'Records' }).click();
    await expect(page.getByRole('heading', { name: 'Content', exact: true })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('region', { name: 'Google card detail' })).toBeVisible();

    await page.evaluate((id) => {
      location.hash = `/content/${encodeURIComponent(id)}`;
    }, gmail);
    await expect(page.getByTestId('content-detail').locator('h1').first()).toBeVisible();
    expect(chatsBefore.rows.length).toBeGreaterThan(0);
    await page.evaluate((id) => {
      location.hash = `/ask/${encodeURIComponent(id)}`;
    }, chatsBefore.rows[0]!.id);
    await expect(page.getByTestId('ask-page')).toBeVisible();
    await expect(page.locator('.brief-ask .ask-answer').first()).toHaveAttribute('aria-label', 'Brief answer');
    await expect(page.locator('.brief-ask .brief-mark')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Saved sources' })).toHaveCount(0);
    await expect(page.getByTestId('ask-question')).toBeVisible();
    const chatsAfter = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    expect(chatsAfter).toEqual(chatsBefore);
    writeFileSync(
      join(evidence, 'p2-content-shell-summary.json'),
      `${JSON.stringify(
        {
          onePeopleEntry: true,
          cardTabs: ['apple', 'google'],
          legacyDeepLinks: true,
          cardToPerson: true,
          backAndReload: true,
          actualReader: true,
          savedAnswerAndComposer: true,
          noNewChats: true,
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
  } finally {
    await app?.close();
    rmSync(run, { recursive: true, force: true });
  }
});
