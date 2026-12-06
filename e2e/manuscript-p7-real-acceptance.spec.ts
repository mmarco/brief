/** P7 integrated visual and interaction check on a disposable real-data copy. */
import { test, expect, _electron as electron } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';

const snapshot = process.env.BRIEF_MANUSCRIPT_PROFILE;
const fixtureFlags = [
  'BRIEF_GMAIL_FIXTURE',
  'BRIEF_IMESSAGE_FIXTURE',
  'BRIEF_APPLE_MAIL_FIXTURE',
  'BRIEF_APPLE_NOTES_FIXTURE',
  'BRIEF_CONTACTS_FIXTURE',
];
const bundle = join(homedir(), 'Library', 'Application Support', 'Brief-Dev', 'Brief-Dev.app');

function cdhash(): string {
  const result = spawnSync('codesign', ['-dvvv', bundle], { encoding: 'utf8' });
  return /CDHash=([0-9a-f]+)/.exec(result.stdout + result.stderr)?.[1] ?? '';
}

test('P7 integrated five-page traversal keeps real data and supported actions reachable', async () => {
  test.skip(!snapshot, 'Set BRIEF_MANUSCRIPT_PROFILE to an owned real-data snapshot');
  test.setTimeout(360_000);
  for (const flag of fixtureFlags) expect(process.env[flag]).toBeUndefined();
  const prepared = snapshot!;
  const meta = JSON.parse(readFileSync(join(prepared, 'snapshot-summary.json'), 'utf8')) as {
    createdAt: string;
    schema: number;
  };
  const baseline = JSON.parse(readFileSync(join(prepared, 'evidence', 'baseline-summary.json'), 'utf8')) as {
    captures: Array<{ name: string; domNodes: number; renderedRows: number }>;
  };
  const evidence = join(prepared, 'evidence');
  mkdirSync(evidence, { recursive: true, mode: 0o700 });
  const run = mkdtempSync(join(tmpdir(), 'brief-manuscript-p7-run-'));
  const originalHash = cdhash();
  expect(originalHash).not.toBe('');
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  let zoomApp: Awaited<ReturnType<typeof electron.launch>> | undefined;
  let launchAttempted = false;
  let runtimeReleased = false;
  try {
    cpSync(join(prepared, 'brief.db'), join(run, 'brief.db'));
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
    const environment = await page.evaluate(() => ({
      locale: navigator.language,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      dpr: devicePixelRatio,
      viewport: [innerWidth, innerHeight],
    }));
    expect(environment).toEqual({ locale: 'en-US', timeZone: 'America/New_York', dpr: 1, viewport: [1440, 900] });
    const networkProtocols: string[] = [];
    page.on('request', (request) => networkProtocols.push(new URL(request.url()).protocol));
    const chatsBefore = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    const captures: Array<{ page: string; domNodes: number; mountedRows: number; width: number }> = [];
    const routes = [
      { name: 'inbox', path: '/inbox?source=gmail', ready: '[data-testid="inbox-row"]' },
      // The home page is Priorities (add-inbox-priorities D12 removed Today); its grid renders after its first read.
      { name: 'priorities', path: '/', ready: '[data-testid="priorities-page"] .brief-priorities__grid' },
      { name: 'people-list', path: '/contacts', ready: '.contact-list__item' },
      { name: 'people-detail', path: '', ready: '.brief-contact__layout' },
      { name: 'topic', path: '', ready: '[data-testid="ask-page"]' },
    ] as const;
    const firstContact = await page.evaluate(
      async () => (await window.brief.listContactsPage({ limit: 1, filter: 'people' })).items[0]?.id,
    );
    expect(firstContact).toBeTruthy();
    expect(chatsBefore.rows.length).toBeGreaterThan(0);
    for (const route of routes) {
      const path =
        route.name === 'people-detail'
          ? `/contact/${encodeURIComponent(firstContact!)}`
          : route.name === 'topic'
            ? `/ask/${encodeURIComponent(chatsBefore.rows[0]!.id)}`
            : route.path;
      await page.evaluate((next) => {
        location.hash = next;
      }, path);
      await expect(page.locator(route.ready).first()).toBeVisible({ timeout: 30_000 });
      await page.evaluate(() => document.fonts.ready);
      const measurement = await page.evaluate(
        (name) => ({
          page: name,
          domNodes: document.querySelectorAll('*').length,
          mountedRows: document.querySelectorAll('[data-testid="inbox-row"], .contact-list__item').length,
          width: document.documentElement.scrollWidth,
        }),
        route.name,
      );
      captures.push(measurement);
      expect(measurement.width).toBeLessThanOrEqual(1441);
      // A page holds at most 50 rows (paged-list-views).
      if (route.name === 'inbox' || route.name === 'people-list')
        expect(measurement.mountedRows).toBeLessThanOrEqual(50);
      await page.screenshot({ path: join(evidence, `p7-${route.name}-1440x900.png`) });
    }
    const shell = await page.evaluate(() => ({
      sidebar: document.querySelector('aside.sidebar')?.getBoundingClientRect().width ?? 0,
      topbar: document.querySelector('header.top-bar')?.getBoundingClientRect().height ?? 0,
      topicRail: document.querySelector('.brief-ask__rail')?.getBoundingClientRect().width ?? 0,
    }));
    expect(Math.abs(shell.sidebar - 256)).toBeLessThanOrEqual(2);
    expect(Math.abs(shell.topbar - 64)).toBeLessThanOrEqual(2);
    expect(shell.topicRail).toBe(0);

    await page.evaluate(() => {
      location.hash = '/inbox?source=gmail';
    });
    const row = page.getByTestId('inbox-row').first();
    await expect(row).toBeVisible();
    const inboxPanes = await page.evaluate(() => ({
      list: document.querySelector('.brief-inbox__list-pane')?.getBoundingClientRect().width ?? 0,
      reader: document.querySelector('.brief-inbox__reader-pane')?.getBoundingClientRect().width ?? 0,
    }));
    expect(Math.abs(inboxPanes.list - inboxPanes.reader)).toBeLessThanOrEqual(2);
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: 'Content reader' })).toBeVisible();
    await page.getByTestId('inbox-close-reader').click();
    await expect(row).toBeFocused();
    // Prioritized is built (inbox-attention); what Inbox lacks is not drawn at all (polish-manuscript-red-screens).
    await expect(
      page.getByTestId('inbox-toolbar').getByRole('tab', { name: 'Prioritized', exact: true }),
    ).toBeVisible();
    await expect(page.locator('main')).not.toContainText('Not in Brief yet');

    await page.evaluate(() => {
      location.hash = '/contacts';
    });
    await expect(page.locator('.contact-list__item').first()).toBeVisible();
    const listGeometry = await page.evaluate(() => ({
      title: Number.parseFloat(getComputedStyle(document.querySelector('.brief-people__header h1')!).fontSize),
      avatar: document.querySelector('.contact-list__item .avatar')?.getBoundingClientRect().width ?? 0,
      rail: document.querySelector('.brief-people__rail')?.getBoundingClientRect().width ?? 0,
    }));
    expect(Math.abs(listGeometry.title - 40)).toBeLessThanOrEqual(2);
    expect(Math.abs(listGeometry.avatar - 40)).toBeLessThanOrEqual(2);
    expect(Math.abs(listGeometry.rail - 380)).toBeLessThanOrEqual(2);
    const selected = page.locator('.contact-list__link').first();
    const selectedId = await selected.getAttribute('data-contact-id');
    await selected.click();
    await expect(page.locator('.brief-contact__layout')).toBeVisible();
    const detailRail = await page
      .locator('.brief-contact__rail')
      .evaluate((element) => element.getBoundingClientRect().width);
    expect(Math.abs(detailRail - 400)).toBeLessThanOrEqual(2);
    await page.goBack();
    await expect(page.locator(`.contact-list__link[data-contact-id="${selectedId}"]`)).toBeVisible();

    for (const [tab, region] of [
      ['apple-cards', 'Apple card detail'],
      ['google-cards', 'Google card detail'],
    ] as const) {
      await page.evaluate((next) => {
        location.hash = `/content?tab=${next}`;
      }, tab);
      await expect(
        page.getByRole('tab', { name: tab === 'apple-cards' ? 'Apple cards' : 'Google cards' }),
      ).toHaveAttribute('data-state', 'active');
      const card = page.locator('.contact-list__link').first();
      await expect(card).toBeVisible();
      await card.click();
      await expect(page.getByRole('region', { name: region })).toBeVisible();
      await expect(page.getByRole('link', { name: 'View Contact in Brief' })).toBeVisible();
      await page.screenshot({ path: join(evidence, `p7-${tab}-detail-1440x900.png`) });
    }

    await page.evaluate((id) => {
      location.hash = `/ask/${encodeURIComponent(id)}`;
    }, chatsBefore.rows[0]!.id);
    await expect(page.getByRole('region', { name: 'Saved sources' })).toHaveCount(0);
    await page.keyboard.press('Meta+k');
    await expect(page.getByRole('combobox', { name: 'Search', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');

    await page.evaluate(() => {
      localStorage.setItem('brief.appearance', 'system');
      window.dispatchEvent(new Event('brief:appearance-change'));
    });
    for (const route of routes) {
      const path =
        route.name === 'people-detail'
          ? `/contact/${encodeURIComponent(firstContact!)}`
          : route.name === 'topic'
            ? `/ask/${encodeURIComponent(chatsBefore.rows[0]!.id)}`
            : route.path;
      await page.evaluate((next) => {
        location.hash = next;
      }, path);
      await expect(page.locator(route.ready).first()).toBeVisible();
      await page.setViewportSize({ width: 1024, height: 720 });
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
      await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'dark');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: join(evidence, `p7-${route.name}-dark-1024x720.png`) });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', 'light');
    }
    const chatsAfter = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    expect(chatsAfter).toEqual(chatsBefore);
    expect(networkProtocols.every((protocol) => protocol === 'file:' || protocol === 'data:')).toBe(true);
    await app.close();
    app = undefined;
    zoomApp = await electron.launch({ args: ['.', `--user-data-dir=${run}`], env: { ...process.env } });
    const zoomPage = await zoomApp.firstWindow();
    await zoomPage.waitForFunction(() => Boolean(window.brief));
    await zoomApp.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setContentSize(1440, 900);
      window.webContents.setZoomFactor(2);
    });
    await expect.poll(() => zoomPage.evaluate(() => innerWidth)).toBe(720);
    for (const route of routes) {
      const path =
        route.name === 'people-detail'
          ? `/contact/${encodeURIComponent(firstContact!)}`
          : route.name === 'topic'
            ? `/ask/${encodeURIComponent(chatsBefore.rows[0]!.id)}`
            : route.path;
      await zoomPage.evaluate((next) => {
        location.hash = next;
      }, path);
      await zoomApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
      await expect.poll(() => zoomPage.evaluate(() => innerWidth)).toBe(720);
      await expect(zoomPage.locator(route.ready).first()).toBeVisible();
      await expect(zoomPage.getByTestId('shell-nav-toggle')).toBeVisible();
      expect(await zoomPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await zoomPage.screenshot({ path: join(evidence, `p7-${route.name}-native-200-percent.png`) });
    }
    await zoomApp.close();
    zoomApp = undefined;
    runtimeReleased = true;
    expect(cdhash()).toBe(originalHash);
    writeFileSync(
      join(evidence, 'p7-acceptance-summary.json'),
      `${JSON.stringify(
        {
          snapshotAt: meta.createdAt,
          schema: meta.schema,
          environment,
          baseline: baseline.captures.map(({ name, domNodes, renderedRows }) => ({ name, domNodes, renderedRows })),
          captures,
          shell,
          inboxPanes,
          listGeometry,
          detailRail,
          contentTabs: ['apple-cards', 'google-cards'],
          networkProtocols: [...new Set(networkProtocols)],
          noNewChats: true,
          sharedBundleHashUnchanged: true,
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
  } finally {
    if (zoomApp) {
      await zoomApp.close();
      runtimeReleased = true;
    }
    if (app) {
      await app.close();
      rmSync(run, { recursive: true, force: true });
    } else if (!launchAttempted || runtimeReleased) {
      rmSync(run, { recursive: true, force: true });
    } else {
      console.warn(`Isolated profile retained after launch failure: ${run}`);
    }
  }
});
