/**
 * add-search-source-filters: the Search page's source tabs and People cards
 * over the Gmail, iMessage and Contacts fixtures.
 *
 * - Mail and Messages tabs show keyword-match counts. One Google sign-in
 *   connects Gmail, Google Calendar and Google Drive too (D13), so the
 *   Calendar and Drive tabs show, with no match.
 * - Messages searches again scoped to iMessage and WhatsApp, puts `in=messages`
 *   in the address and hides People; tab changes update the current visit.
 * - People are cards under All, chips in the dropdown (Alice and Bob Chen).
 *
 * The fixtures hold no word that names four or more Contacts, so the
 * dropdown's "+N" chip is covered by SearchBar.test.ts, not here.
 *
 * Set BRIEF_E2E_SHOTS=<dir> to save screenshots at 1280 and 700 px, light and dark.
 */
import { test, expect, _electron as electron, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, defaultSixGmailMessages } from './helpers/gmailFixtureMail';
import { launchStockElectron } from './helpers/stockElectronLaunch';

const QUERY = 'fixture';
const shot = async (page: Page, name: string) => {
  if (process.env.BRIEF_E2E_SHOTS)
    await page.screenshot({ path: join(process.env.BRIEF_E2E_SHOTS, `filters-${name}.png`) });
};
const hash = (page: Page) => page.evaluate(() => location.hash);

test('Search refines results from the shared top bar and keeps Assistant beside them', async ({}, testInfo) => {
  const profile = mkdtempSync(join(tmpdir(), 'brief-search-navigation-'));
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profile}`],
    env: { ...process.env },
  });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => {
      location.hash = '/search';
    });
    for (const width of [1440, 358]) {
      await page.setViewportSize({ width, height: 900 });
      const topBar = page.locator('.top-bar');
      await expect(topBar).toBeVisible();
      // Value: protects=Back and Forward stay in the top bar on Search, at every width, and never in the sidebar or
      // the sheet; fails_when=the chevrons leave the top bar on /search or show twice; why_new=add-collapsible-left-
      // navigation 2.4.
      const compact = width <= 1100;
      const header = topBar;
      await expect(page.getByTestId('navigation-history')).toHaveCount(1);
      await expect(header.getByTestId('navigation-history')).toHaveCount(1);
      if (compact) {
        await page.getByTestId('shell-nav-toggle').click();
        await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
        await expect(page.getByRole('dialog', { name: 'Navigation' }).getByTestId('navigation-history')).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog', { name: 'Navigation' })).toHaveCount(0);
      } else {
        await expect(page.getByTestId('shell-sidebar').getByTestId('navigation-history')).toHaveCount(0);
      }
      await expect(header.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
      await expect(header.getByRole('button', { name: 'Forward', exact: true })).toBeVisible();
      for (const direction of ['Back', 'Forward']) {
        const button = header.getByRole('button', { name: direction, exact: true });
        await expect(button).toBeDisabled();
        expect(
          await button.evaluate((element) => ({
            border: getComputedStyle(element).borderTopColor,
            background: getComputedStyle(element).backgroundColor,
          })),
        ).toEqual({ border: 'rgba(0, 0, 0, 0)', background: 'rgba(0, 0, 0, 0)' });
      }
      const search = topBar.getByRole('combobox', { name: 'Search' });
      await expect(search).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Search' })).toHaveCount(1);
      await expect(page.getByTestId('search-page-input')).toHaveCount(0);
      await expect(page.getByTestId('toggle-search')).toHaveCount(0);
      await expect(page.getByTestId('toggle-ask')).toHaveCount(0);
      await search.fill('fixture');
      await expect.poll(() => hash(page)).toBe('#/search?q=fixture');
      await expect(page.locator('.search-panel--dropdown')).toHaveCount(0);
      const favorite = page.locator('.search-page__tabs-row').getByTestId('favorite-toggle');
      await expect(favorite).toHaveAccessibleName('Add favorite');
      await favorite.click();
      await expect(favorite).toHaveAccessibleName('Remove favorite');
      await favorite.click();
      await expect(favorite).toHaveAccessibleName('Add favorite');
      await page.getByRole('button', { name: 'Assistant', exact: true }).click();
      await expect(page.getByRole('complementary', { name: 'Assistant', exact: true })).toBeVisible();
      await expect.poll(() => hash(page)).toBe('#/search?q=fixture');
      await page.getByRole('button', { name: 'Collapse Assistant', exact: true }).click();
      await search.fill('fixtures');
      await expect.poll(() => hash(page)).toBe('#/search?q=fixtures');
      await expect(page.locator('.search-panel--dropdown')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`search-navigation-${width}.png`) });
    }
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('Search page source tabs scope the search, keep the tab in the address, and People show as cards', async () => {
  test.skip(process.platform !== 'darwin', 'The Messages stub runs on macOS');
  test.setTimeout(180_000);
  const owned = createTestProfile();
  const dir = owned.profileDir;
  // The earlier local Contacts cards (Alice Chen's among them) as retained records (add-browser-session-sources 17.10).
  await seedRetainedAppleFixtures(dir, { contacts: true });
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  try {
    app = await launchStockElectron(dir, {
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_IMESSAGE_FIXTURE: '1',
      BRIEF_IMSG_BINARY: resolve('seeds/imsg-fixture/imsg-stub.sh'),
      BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1280, height: 860 });
    // Gmail: the fixture mailbox and the removed gog fixture's default six (Bob Chen's mail).
    const running = app;
    await connectGoogleFixture(running, page, dir, undefined, {
      beforeSignIn: () => addGmailMessages(running, defaultSixGmailMessages()),
    });
    for (const source of ['imessage'] as const) {
      const result = await page.evaluate((source) => window.brief.connectConnector(source), source);
      expect(result.status, `${source}: ${result.error ?? ''}`).toBe('connected');
    }
    // Both sources indexed for the query, and the Chens (Alice's card, Bob's mail) projected as Contacts.
    await expect
      .poll(
        async () => {
          const counts = await page.evaluate((q) => window.brief.searchCounts(q), QUERY);
          return counts.counts.mail > 0 && counts.counts.messages > 0 && !counts.indexing;
        },
        { timeout: 90_000 },
      )
      .toBe(true);
    await expect
      .poll(async () => (await page.evaluate(() => window.brief.search('chen'))).contacts.length, { timeout: 60_000 })
      .toBeGreaterThanOrEqual(2);
    const chens = Math.min(3, (await page.evaluate(() => window.brief.search('chen'))).contacts.length);
    const counts = (await page.evaluate((q) => window.brief.searchCounts(q), QUERY)).counts;

    // All: tabs for the connected sources, counts on Mail and Messages, People as cards.
    await page.evaluate((q) => {
      location.hash = `/search?q=${encodeURIComponent(q)}`;
    }, QUERY);
    await expect(page.getByRole('tab')).toHaveText([/^All/, /^Mail/, /^Messages/, /^Calendar 0\b/, /^Drive 0\b/]);
    await expect(page.getByTestId('search-tab-count-mail')).toContainText(String(counts.mail));
    await expect(page.getByTestId('search-tab-count-messages')).toContainText(String(counts.messages));
    await expect(page.getByTestId('search-tabs-note')).toHaveText('Source counts show keyword matches');
    await expect(page.getByTestId('search-tabs-note')).toHaveClass(/brief-visually-hidden/);
    await expect(page.locator('.search-panel--full .search-row[data-source="gmail"]').first()).toBeVisible();
    await shot(page, '1-all');

    // Messages: scoped, in the address, no People, only iMessage rows.
    await page.getByTestId('search-tab-messages').click();
    await expect.poll(() => hash(page)).toBe(`#/search?q=${QUERY}&in=messages`);
    await expect(page.getByTestId('search-tab-messages')).toHaveAttribute('aria-selected', 'true');
    const rows = page.locator('.search-panel--full .search-row--content');
    await expect(rows.first()).toBeVisible();
    await expect(page.locator('.search-panel--full .search-row[data-source="gmail"]')).toHaveCount(0);
    for (const source of await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-source'))))
      expect(source).toBe('imessage');
    await expect(page.locator('.search-group__title', { hasText: 'People' })).toHaveCount(0);
    await shot(page, '2-messages');
    // Left arrow moves to Mail and chooses it.
    await page.getByTestId('search-tab-messages').press('ArrowLeft');
    await expect.poll(() => hash(page)).toBe(`#/search?q=${QUERY}&in=mail`);
    await expect(page.locator('.search-panel--full .search-row[data-source="imessage"]')).toHaveCount(0);

    // Filters stay within one visit rather than adding Back/Forward steps.
    await expect(
      page.getByTestId('navigation-history').getByRole('button', { name: 'Back', exact: true }),
    ).toBeDisabled();
    await page.getByTestId('search-tab-messages').click();
    await expect.poll(() => hash(page)).toBe(`#/search?q=${QUERY}&in=messages`);
    await page.getByTestId('search-tab-all').click();
    await expect.poll(() => hash(page)).toBe(`#/search?q=${QUERY}`);
    await expect(page.getByTestId('search-tab-all')).toHaveAttribute('aria-selected', 'true');
    await expect(
      page.getByTestId('navigation-history').getByRole('button', { name: 'Back', exact: true }),
    ).toBeDisabled();

    // The person leg under a tab: Anna's emails drop out under Messages.
    const scoped = await page.evaluate(() => window.brief.search('anna lopez', { group: 'messages' }));
    expect((scoped.sourceHits ?? []).some((h) => h.source === 'gmail')).toBe(false);

    // People: cards on the page under All, chips in the dropdown.
    await page.evaluate(() => {
      location.hash = '/search?q=chen';
    });
    await expect(page.locator('.search-panel--full [data-testid="search-person"]')).toHaveCount(chens);
    await expect(page.locator('.search-people-cards')).toBeVisible();
    await shot(page, '3-people-cards');
    await page.evaluate(() => {
      location.hash = '/contacts';
    });
    const bar = page.getByRole('combobox', { name: 'Search' });
    await bar.fill('chen');
    await expect(page.locator('.search-panel--dropdown .search-person--chip')).toHaveCount(chens);
    await expect(page.getByTestId('search-people-more')).toHaveCount(0);
    await bar.press('ArrowDown');
    await bar.press('Enter');
    await expect.poll(() => hash(page)).toContain('#/contact/');

    if (process.env.BRIEF_E2E_SHOTS) {
      await page.evaluate((q) => {
        location.hash = `/search?q=${encodeURIComponent(q)}`;
      }, QUERY);
      await expect(page.getByTestId('search-tab-count-mail')).toBeVisible();
      await page.setViewportSize({ width: 700, height: 900 });
      await shot(page, '4-all-narrow');
      await page.evaluate(() => {
        localStorage.setItem('brief.appearance', 'dark');
        window.dispatchEvent(new Event('brief:appearance-change'));
      });
      await shot(page, '5-all-narrow-dark');
      await page.setViewportSize({ width: 1280, height: 860 });
      await page.evaluate(() => {
        location.hash = '/search?q=chen';
      });
      await expect(page.locator('.search-people-cards')).toBeVisible();
      await shot(page, '6-people-dark');
      await page.evaluate(() => {
        location.hash = '/contacts';
      });
      await page.getByRole('combobox', { name: 'Search' }).fill('chen');
      await expect(page.locator('.search-panel--dropdown .search-person--chip').first()).toBeVisible();
      await shot(page, '7-chips-dark');
      await page.evaluate(() => {
        localStorage.removeItem('brief.appearance');
        window.dispatchEvent(new Event('brief:appearance-change'));
      });
    }
  } finally {
    await app?.close();
    owned.cleanup();
  }
});
