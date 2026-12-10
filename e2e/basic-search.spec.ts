/**
 * basic-rag-search: Search runs on the sqlite-rag-mcp port over the fixture
 * sources, with no embedding model (lexical, labeled "Keyword search only"),
 * shows two-line rows and opens full results on Enter (search-ask-together),
 * opens source details, lists a card as its Contact, drops a deleted source at once, and
 * rebuilds only the derived index. Gmail signs in through the browser-session fixture with the removed gog fixture's
 * default six; Apple Mail and Apple Contacts are earlier local data, seeded as retained records
 * (add-browser-session-sources task 17.10); Messages keeps its stub.
 */
import { test, expect, type Page } from '@playwright/test';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, defaultSixGmailMessages } from './helpers/gmailFixtureMail';
import { launchStockElectron } from './helpers/stockElectronLaunch';

/** The engine's lexical hits for a query, as the dev preview asks for them. */
const hits = (page: Page, query: string) =>
  page.evaluate(
    async (q) =>
      (await window.brief.sourceSearch({ query: q, mode: 'lexical', k: 50 })).hits.map((h) => ({
        recordId: h.recordId,
        source: h.source,
      })),
    query,
  );

test('Search finds, opens and forgets fixture records through the basic engine', async () => {
  test.setTimeout(120_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  // The earlier local Apple Mail messages and Contacts cards (Sam and Jo Park) as retained records.
  await seedRetainedAppleFixtures(dir, {
    contacts: true,
    appleMail: true,
    ...(process.platform === 'win32' ? { imessage: true } : {}),
  });
  let app: Awaited<ReturnType<typeof launchStockElectron>> | undefined;
  try {
    app = await launchStockElectron(dir, {
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_IMESSAGE_FIXTURE: '1',
      BRIEF_IMSG_BINARY: resolve('seeds/imsg-fixture/imsg-stub.sh'),
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const running = app;
    await connectGoogleFixture(running, page, dir, undefined, {
      beforeSignIn: () => addGmailMessages(running, defaultSixGmailMessages()),
    });
    for (const source of ['imessage'] as const) {
      if (process.platform === 'win32') {
        await expect(page.evaluate((source) => window.brief.connectConnector(source), source)).rejects.toThrow(
          'source-platform-unsupported',
        );
        continue;
      }
      const result = await page.evaluate((source) => window.brief.connectConnector(source), source);
      expect(result.status, `${source}: ${result.error ?? ''}`).toBe('connected');
    }
    await expect
      .poll(
        async () => {
          const found = await hits(page, 'Q3 launch sync');
          return ['gmail', 'apple-mail'].every((s) => found.some((h) => h.source === s));
        },
        { timeout: 45_000 },
      )
      .toBe(true);
    await expect
      .poll(async () => (await hits(page, 'hey from fixture')).some((h) => h.source === 'imessage'), {
        timeout: 30_000,
      })
      .toBe(true);
    await expect
      .poll(async () => (await hits(page, 'Sam Park')).some((h) => h.source === 'apple-contacts'), { timeout: 30_000 })
      .toBe(true);

    // The top bar: search as you type, one click opens the record. Each row is
    // two lines, the second naming where the record lives (search-ask-together).
    const bar = page.getByRole('combobox', { name: 'Search' });
    await bar.fill('Q3 launch sync');
    const dropdownGmail = page.locator('.search-panel--dropdown .search-row[data-source="gmail"]');
    await expect(dropdownGmail.first()).toBeVisible();
    await expect(dropdownGmail.first().locator('.search-row__line2')).toContainText('Gmail');
    await expect(dropdownGmail.first().locator('.search-row__where')).toHaveText('fixture-user@gmail.com');
    const dropdownTitle = await dropdownGmail.first().locator('.search-row__lead').innerText();
    await dropdownGmail.first().click();
    await expect(page.getByRole('heading', { name: dropdownTitle, exact: true })).toBeVisible();

    // Down highlights the first row and Enter opens it; Enter with nothing
    // highlighted opens the full results for the typed text. (The bar still
    // holds the text after opening a record, so clear it to search again.)
    await bar.fill('');
    await bar.fill('Q3 launch sync');
    await expect(page.locator('.search-panel--dropdown .search-row').first()).toBeVisible();
    await bar.press('ArrowDown');
    await expect(page.locator('.search-panel--dropdown .search-row--highlighted')).toHaveCount(1);
    await bar.press('Enter');
    await expect.poll(() => page.evaluate(() => location.hash)).not.toContain('/search');
    await page.getByRole('combobox', { name: 'Search' }).fill('');
    await page.getByRole('combobox', { name: 'Search' }).fill('Q3 launch sync');
    await expect(page.locator('.search-panel--dropdown .search-row').first()).toBeVisible();
    await page.getByRole('combobox', { name: 'Search' }).press('Enter');
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/search?q=Q3%20launch%20sync');

    const openSearch = async (query: string) => {
      await page.evaluate((q) => {
        location.hash = `/search?q=${encodeURIComponent(q)}`;
      }, query);
      await expect(page.getByLabel('Search mode')).toHaveCount(0);
      await expect(page.getByTestId('query-filters')).toHaveCount(0);
      // No embedding model is enabled in a fresh profile: keyword only, and it says so.
      await expect(page.getByTestId('search-keyword-only')).toHaveText(
        'Keyword search only: semantic search is off in Settings.',
      );
    };
    await openSearch('Q3 launch sync');
    const mail = page.locator('.search-panel--full .search-row[data-source="apple-mail"]');
    await expect(mail.first()).toBeVisible();
    const mailTitle = await mail.first().locator('.search-row__lead').innerText();
    await mail.first().click();
    await expect(page.getByRole('heading', { name: mailTitle, exact: true })).toBeVisible();

    await openSearch('hey from fixture');
    const message = page.locator('.search-panel--full .search-row[data-source="imessage"]');
    await expect(message.first()).toBeVisible();
    // A message has no title: it leads with its sender and names its DM, never "(no title)".
    await expect(message.first().locator('.search-row__where')).toHaveText('DM');
    await expect(message.first().locator('.search-row__lead')).not.toHaveText('(no title)');
    await message.first().click();
    await expect(page.getByTestId('content-body')).toContainText('hey from fixture');

    // A contact card is never a Content row: its Contact is listed once
    // instead (read-contacts-through-identities), and opens the Contact. The
    // Contact comes from the Contact projection, which runs on its own cadence.
    // Sam and Jo Park share only a home phone, so they are two people (add-contact-management); Sam is listed first, once.
    await expect
      .poll(
        async () => (await page.evaluate(() => window.brief.search('Sam Park'))).contacts.map((c) => c.displayName)[0],
        { timeout: 60_000 },
      )
      .toBe('Sam Park');
    expect(
      (await page.evaluate(() => window.brief.search('Sam Park'))).contacts.filter((c) => c.displayName === 'Sam Park'),
    ).toHaveLength(1);
    await openSearch('Sam Park');
    const person = page.locator('.search-panel--full [data-testid="search-person"]').filter({ hasText: 'Sam Park' });
    await expect(person).toHaveCount(1);
    await expect(page.locator('.search-panel--full .search-row[data-source="apple-contacts"]')).toHaveCount(0);
    await person.first().click();
    await expect.poll(() => page.evaluate(() => location.hash)).toContain('/contact/');

    // Rebuild clears only the derived index: source rows survive and results come back.
    const sources = () => {
      const read = new Database(join(dir, 'brief.db'), { readonly: true });
      try {
        return read.prepare('SELECT id,revision FROM source_records ORDER BY id').all();
      } finally {
        read.close();
      }
    };
    const before = sources();
    await page.evaluate(() => window.brief.sourceSearchRebuild());
    expect(sources()).toEqual(before);
    await expect
      .poll(async () => (await hits(page, 'Q3 launch sync')).some((h) => h.source === 'gmail'), { timeout: 45_000 })
      .toBe(true);

    // Deleting a source's data removes its hits at once; the others stay.
    const disconnected = await page.evaluate(() =>
      window.brief.disconnectConnector('imessage', { retention: 'delete' }),
    );
    expect(disconnected.status).not.toBe('connected');
    await expect
      .poll(async () => (await hits(page, 'hey from fixture')).some((h) => h.source === 'imessage'), {
        timeout: 30_000,
      })
      .toBe(false);
    expect((await hits(page, 'Q3 launch sync')).some((h) => h.source === 'gmail')).toBe(true);
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});
