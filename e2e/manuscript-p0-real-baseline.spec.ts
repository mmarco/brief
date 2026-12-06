/** P0 only: private baseline of the existing UI over an isolated real profile. */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchServices } from './helpers/launchServices';

const snapshot = process.env.BRIEF_MANUSCRIPT_PROFILE;
test('P0 existing pages over an owned real-data copy', async () => {
  test.skip(!snapshot, 'Set BRIEF_MANUSCRIPT_PROFILE to an owned output from prepare-manuscript-profile.mjs');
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
  const summary = JSON.parse(readFileSync(join(prepared, 'snapshot-summary.json'), 'utf8')) as {
    createdAt: string;
    schema: number;
    contacts: number;
    chats: number;
  };
  const evidence = join(prepared, 'evidence');
  mkdirSync(evidence, { recursive: true, mode: 0o700 });
  const run = mkdtempSync(join(tmpdir(), 'brief-manuscript-p0-run-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  let launchAttempted = false;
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
    await page.clock.setFixedTime(new Date(summary.createdAt));
    const browserRequests: Array<{ url: string; resourceType: string }> = [];
    page.on('request', (request) => {
      browserRequests.push({ url: new URL(request.url()).protocol, resourceType: request.resourceType() });
    });
    await page.reload();
    await page.waitForFunction(() => Boolean(window.brief), null, { timeout: 60_000 });
    const environment = await page.evaluate(() => ({
      locale: navigator.language,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      deviceScale: window.devicePixelRatio,
      viewport: [window.innerWidth, window.innerHeight],
      apiFrozen: Object.isFrozen(window.brief),
    }));
    expect(environment.viewport).toEqual([1440, 900]);
    expect(environment.locale).toBe('en-US');
    expect(environment.timeZone).toBe('America/New_York');
    expect(environment.deviceScale).toBe(1);

    const routes: Array<{ name: string; path: string; selector: string }> = [
      // The home page is Priorities (add-inbox-priorities D12 removed Today); its grid renders after its first read.
      { name: 'priorities', path: '/', selector: '[data-testid="priorities-page"] .brief-priorities__grid' },
      { name: 'inbox', path: '/inbox?source=gmail', selector: '[data-testid="inbox-page"]' },
      { name: 'people-list', path: '/contacts', selector: '.contact-list' },
      { name: 'apple-cards', path: '/apple-contacts', selector: '.contact-list__link' },
      { name: 'google-cards', path: '/google-contacts', selector: '.contact-list__link' },
      { name: 'ask', path: '/ask', selector: '[data-testid="ask-page"]' },
    ];
    const captures: Array<{
      name: string;
      domNodes: number;
      renderedRows: number;
      resourceRequests: number;
      encodedAssetBytes: number;
    }> = [];
    for (const route of routes) {
      await page.evaluate((path) => {
        location.hash = path;
      }, route.path);
      await expect(page.locator(route.selector).first()).toBeVisible({ timeout: 30_000 });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(evidence, `${route.name}-1440x900.png`) });
      captures.push(
        await page.evaluate(
          (name) => ({
            name,
            domNodes: document.querySelectorAll('*').length,
            renderedRows: document.querySelectorAll(
              '[data-testid="inbox-row"], .contact-list__item, .contact-list__link',
            ).length,
            resourceRequests: performance.getEntriesByType('resource').length,
            encodedAssetBytes: performance
              .getEntriesByType('resource')
              .reduce((n, entry) => n + ((entry as PerformanceResourceTiming).encodedBodySize || 0), 0),
          }),
          route.name,
        ),
      );
    }
    await page.evaluate(() => {
      location.hash = '/inbox?source=gmail';
    });
    const inboxRow = page.getByTestId('inbox-row').first();
    await expect(inboxRow).toBeVisible();
    await inboxRow.click();
    await expect(page.getByRole('region', { name: 'Content reader' })).toBeVisible();
    await page.screenshot({ path: join(evidence, 'inbox-reader-1440x900.png') });
    await page.getByTestId('inbox-close-reader').click();
    await expect(inboxRow).toBeVisible();
    await page.evaluate(() => {
      location.hash = '/contacts';
    });
    const firstPerson = page.locator('.contact-list__link').first();
    await expect(firstPerson).toBeVisible();
    await firstPerson.click();
    await expect(page.locator('.brief-contact__layout')).toBeVisible();
    await page.screenshot({ path: join(evidence, 'people-detail-1440x900.png') });
    await page.goBack();
    await expect(page.locator('.contact-list')).toBeVisible();

    const listPage = await page.evaluate(() => window.brief.listContactsPage({ limit: 100, filter: 'people' }));
    expect(listPage.total).toBeGreaterThan(0);
    const cardNavigation: Record<string, boolean> = {};
    for (const [kind, path] of [
      ['apple', '/apple-contacts'],
      ['google', '/google-contacts'],
    ] as const) {
      await page.evaluate((next) => {
        location.hash = next;
      }, path);
      const card = page.locator('.contact-list__link').first();
      await expect(card).toBeVisible();
      await card.click();
      await expect(
        page.getByRole('region', { name: `${kind === 'apple' ? 'Apple' : 'Google'} card detail` }),
      ).toBeVisible();
      const link = page.getByRole('link', { name: 'View Contact in Brief' });
      cardNavigation[kind] = await link.isVisible();
      await page.screenshot({ path: join(evidence, `${kind}-card-detail-1440x900.png`) });
      if (cardNavigation[kind]) {
        await link.click();
        await expect(page.locator('.brief-contact__layout')).toBeVisible();
        await page.goBack();
      }
    }
    const chatPage = await page.evaluate(() => window.brief.listChats({ cursor: null }));
    const firstChat = chatPage.rows[0];
    if (firstChat) {
      await page.evaluate((id) => {
        location.hash = `/ask/${encodeURIComponent(id)}`;
      }, firstChat.id);
      await expect(page.getByTestId('ask-page')).toBeVisible();
      await page.screenshot({ path: join(evidence, 'saved-ask-1440x900.png') });
    }
    const codeRevision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const codeTreeDirty =
      execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).trim().length > 0;
    writeFileSync(
      join(evidence, 'baseline-summary.json'),
      `${JSON.stringify(
        {
          codeRevision,
          codeTreeDirty,
          planningBaseRevision: 'e2e5554',
          snapshotAt: summary.createdAt,
          schema: summary.schema,
          environment,
          contactsInSnapshot: summary.contacts,
          chatsInSnapshot: summary.chats,
          peopleListTotal: listPage.total,
          savedChatOpened: Boolean(firstChat),
          inboxReaderOpenClose: true,
          peopleListDetailBack: true,
          cardNavigation,
          directIpcProbes: { listContactsPage: 1, listChats: 1 },
          browserRequests: {
            total: browserRequests.length,
            byType: Object.fromEntries(
              [...new Set(browserRequests.map((request) => request.resourceType))].map((type) => [
                type,
                browserRequests.filter((request) => request.resourceType === type).length,
              ]),
            ),
            byProtocol: Object.fromEntries(
              [...new Set(browserRequests.map((request) => request.url))].map((protocol) => [
                protocol,
                browserRequests.filter((request) => request.url === protocol).length,
              ]),
            ),
          },
          captures,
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
      // A LaunchServices app might still hold this profile if CDP attachment
      // failed. Keep it private and intact for safe process recovery.
      console.warn(`Isolated profile retained after launch failure: ${run}`);
    }
  }
});
