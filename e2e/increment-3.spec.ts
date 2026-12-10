/**
 * Increment 3 — Search (top-bar input, dropdown + full-window dual render),
 * searching as you type since docs/designs/search-ask-chats.md §4.2.
 *
 * Acceptance criteria:
 *   1. SearchBar visible at top of every route.
 *   2. Cmd+K from any route focuses the SearchBar input.
 *   3. Typing on `/` opens the dropdown with a Contact, Topic and Content row.
 *   4. Typing on `/contacts` searches once typing pauses: the dropdown opens
 *      beneath the SearchBar and the URL stays.
 *   5. Enter with no row highlighted opens `/search?q=…`; there is no
 *      Search button (search-ask-together, revising D16).
 *   6. The dropdown footer's All results opens `/search?q=…` (replacing
 *      Expand, D18).
 *   7. On `/search` the top-bar field changes `?q=` without a history
 *      entry per keystroke or a dropdown preview.
 *   8. Esc dismisses dropdown.
 *   9. Click outside dismisses dropdown.
 *  10. One character never searches, and closes an open dropdown.
 *  11. `/search` with fewer than 2 characters asks for more.
 *  12. Multi-term query "q3 launch" matches (AND semantics).
 *  13. Snippet HTML contains a `<mark>` element.
 *  14. The Content group reports one of the three content statuses.
 *  15. A sender name finds its source message (Gmail fixture on the browser session).
 *  16. A derived keyword rebuild preserves imported source hits.
 *  17. Console error budget: zero across all visited routes.
 *
 * There is no keystroke→first-row latency test (D26,
 * gstack-shortcut(dec-b1ae0a7f) in src/renderer/src/lib/searchTyping.ts).
 */

/*
 * gstack-shortcut(dec-438286f5): no e2e spec gates Disconnect privacy or Clear
 * index recovery through qmd search. Test 15 drives the chain converter → qmd
 * update() → worker fork under Electron's Node → IPC → join → panel for one
 * contact on the Gmail fixture; the rest accept any content status. Upgrade
 * when search is seen empty or stale in the real app once, or before Stage 4
 * packaging. Fix: extend test 15 to disconnect Gmail and find nothing.
 */

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openContent } from './helpers/settings';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';

/** The sender name of the fixture mailbox's unread message: "Ana Silva <ana@example.com>". */
const SENDER = 'silva';

let app: ElectronApplication;
let window: Page;
let userDataDir: string;
const consoleErrors: string[] = [];

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'brief-e2e-i3-'));
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    // Gmail stays disconnected until test 15 connects the fixture.
    env: { ...process.env, BRIEF_GMAIL_FIXTURE: '1' },
    timeout: 30_000,
  });
  window = await app.firstWindow();
  window.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  window.on('pageerror', (err) => consoleErrors.push(String(err)));
  await window.waitForLoadState('domcontentloaded');
  await window.waitForFunction(
    () => {
      const w = window as unknown as { brief?: { search?: unknown } };
      return Boolean(w.brief && typeof w.brief.search === 'function');
    },
    null,
    { timeout: 15_000 },
  );
  // Navigation starts as the icon rail; the sidebar links below are in the wide sidebar (dock-assistant-beside-search).
  await window.getByRole('button', { name: 'Expand navigation', exact: true }).click();
});

test.afterAll(async () => {
  await app?.close();
  if (userDataDir && existsSync(userDataDir)) {
    rmSync(userDataDir, { recursive: true, force: true });
  }
});

async function clearInput(): Promise<void> {
  await window.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('.search-bar__input');
    if (input) {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, '');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
}

/** Go to /contacts and type into an empty bar. */
async function typeOnContacts(text: string): Promise<void> {
  await window.click('a.sidebar__link:has-text("People")');
  await window.waitForFunction(() => /^#\/contacts(\?|$)/.test(location.hash));
  await clearInput();
  await window.locator('.search-bar__input').focus();
  await window.keyboard.type(text);
}

/** Go to / and type into an empty bar. */
async function typeOnHome(text: string): Promise<void> {
  await window.evaluate(() => {
    location.hash = '#/';
  });
  await window.waitForFunction(() => location.hash === '#/');
  await clearInput();
  await window.locator('.search-bar__input').focus();
  await window.keyboard.type(text);
}

/** The dropdown's results panel, once it answers `query`. */
async function dropdownFor(query: string): Promise<void> {
  await expect
    .poll(
      () =>
        window.evaluate(
          () => document.querySelector('.search-bar__dropdown .search-panel')?.getAttribute('aria-label') ?? null,
        ),
      { timeout: 10_000 },
    )
    .toBe(`Search results for "${query}"`);
}

test('1. SearchBar visible at top of every route', async () => {
  await expect(window.locator('.search-bar__input')).toBeVisible();

  await window.click('a.sidebar__link:has-text("People")');
  await expect(window.locator('.search-bar__input')).toBeVisible();

  // Content has no sidebar link; Settings > Content opens it (#282).
  await expect(window.locator('a.sidebar__link:has-text("Content")')).toHaveCount(0);
  await openContent(window);
  await expect(window).toHaveURL(/#\/content/);
  await expect(window.locator('.search-bar__input')).toBeVisible();

  // Topics and Groups were removed (refactor-reliability-foundation): no link, no route.
  await expect(window.locator('a.sidebar__link:has-text("Topics")')).toHaveCount(0);
  await expect(window.locator('a.sidebar__link:has-text("Groups")')).toHaveCount(0);
});

test('2. Cmd+K focuses the SearchBar input from anywhere', async () => {
  await window.click('a.sidebar__link:has-text("People")');
  // Blur first so we can prove focus arrived.
  await window.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  // On macOS use Meta+K; otherwise Ctrl+K. Playwright on darwin uses Meta.
  await window.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
  const isFocused = await window.evaluate(
    () => document.activeElement?.classList.contains('search-bar__input') ?? false,
  );
  expect(isFocused).toBe(true);
});

test('4. typing on /contacts searches once typing pauses; the dropdown opens and the URL stays', async () => {
  await typeOnContacts('launch');
  await dropdownFor('launch');
  await expect(window.locator('.search-bar__dropdown .search-panel')).toBeVisible();
  expect(await window.evaluate(() => location.hash)).toMatch(/^#\/contacts(\?|$)/);
});

test('5. Enter with no row highlighted opens /search?q=…, and there is no Search button (search-ask-together)', async () => {
  // Continuing from test 4: the dropdown is open with "launch".
  await expect(window.locator('.search-bar__submit')).toHaveCount(0);
  await expect(window.locator('.search-bar form')).toHaveCount(0);
  await window.keyboard.press('Enter');
  await window.waitForFunction(() => location.hash === '#/search?q=launch', null, { timeout: 3_000 });
  await expect(window.locator('.search-panel--full')).toBeVisible();
  await expect(window.locator('.search-bar__dropdown')).toBeHidden();
});

test("6. the dropdown footer's All results navigates to /search?q=…", async () => {
  await typeOnContacts('launch');
  await dropdownFor('launch');
  await expect(window.locator('.search-panel__expand')).toHaveCount(0);
  await window.locator('[data-testid="search-footer"] button', { hasText: 'All results' }).click();
  await window.waitForFunction(() => location.hash === '#/search?q=launch', null, {
    timeout: 3_000,
  });
  await expect(window.locator('.search-panel--full')).toBeVisible();
  await expect(window.locator('.search-bar__dropdown')).toBeHidden();
});

test('7. on /search the top bar refines ?q= without adding history entries or opening a preview', async () => {
  // Continuing from test 6: /search?q=launch, and the shared field shows the query.
  const field = window.locator('.top-bar .search-bar__input');
  await expect(field).toHaveValue('launch');
  await expect(window.getByTestId('search-page-input')).toHaveCount(0);
  const before = await window.evaluate(() => history.length);

  await field.focus();
  await window.keyboard.press('End');
  await window.keyboard.type(' plan');
  await window.waitForFunction(() => location.hash === '#/search?q=launch%20plan', null, {
    timeout: 3_000,
  });

  expect(await window.evaluate(() => history.length)).toBe(before);
  await expect(window.locator('.search-panel--full')).toBeVisible();
  await expect(window.locator('.search-bar__dropdown')).toBeHidden();
});

test('8. Esc dismisses the dropdown', async () => {
  await typeOnContacts('launch');
  await dropdownFor('launch');

  await window.keyboard.press('Escape');
  await expect(window.locator('.search-bar__dropdown')).toBeHidden();
});

test('9. click outside dismisses the dropdown', async () => {
  await typeOnContacts('launch');
  // Wait for the results, not just "Searching…". A full panel hangs far enough
  // down the content column to cover the page title, and a click on a point
  // the dropdown covers is a click inside it: it must not dismiss.
  await dropdownFor('launch');

  // The Priorities sidebar link sits left of the column the dropdown lives in. Prove
  // the dropdown does not cover the point about to be clicked.
  const target = window.locator('aside.sidebar').getByRole('link', { name: 'Priorities', exact: true });
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  const covered = await window.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest('.search-bar')), [
    box!.x + box!.width / 2,
    box!.y + box!.height / 2,
  ] as [number, number]);
  expect(covered).toBe(false);

  await target.click();
  await expect(window.locator('.search-bar__dropdown')).toBeHidden();
});

test('10. one character never searches, and closes an open dropdown', async () => {
  await typeOnContacts('launch');
  await dropdownFor('launch');

  await window.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  await window.keyboard.type('l');
  await expect(window.locator('.search-bar__dropdown')).toBeHidden({ timeout: 3_000 });
  // Longer than the debounce: nothing reopens it.
  await window.waitForTimeout(600);
  await expect(window.locator('.search-bar__dropdown')).toBeHidden();
});

test('11. /search with fewer than 2 characters asks for more', async () => {
  for (const hash of ['#/search', '#/search?q=l']) {
    await window.evaluate((h) => {
      location.hash = h;
    }, hash);
    await window.waitForFunction((h) => location.hash === h, hash);
    await expect(window.locator('.search-empty')).toContainText('Type at least 2 characters to search');
  }
});

test('14. the Content group reports one of the three content statuses', async () => {
  await typeOnContacts('launch');
  await dropdownFor('launch');
  const panel = window.locator('.search-bar__dropdown .search-panel');
  expect(['ok', 'indexing', 'unavailable']).toContain(await panel.getAttribute('data-content-status'));
});

test('15. a sender name finds its source message (basic-rag-search: a pasted address is searched as text words)', async () => {
  test.setTimeout(120_000);
  // Connect opens the Google sign-in window of the browser session; the fixture user signs in there.
  await connectGoogleFixture(app, window, userDataDir);

  await expect
    .poll(
      () =>
        window.evaluate(
          async (q) =>
            (await window.brief.sourceSearch({ query: q, mode: 'lexical', k: 50 })).hits.filter(
              (hit) => hit.source === 'gmail',
            ).length,
          SENDER,
        ),
      { timeout: 60_000 },
    )
    .toBeGreaterThan(0);
  await typeOnContacts(SENDER);
  await dropdownFor(SENDER);
  await expect(window.locator('.search-bar__dropdown .search-row[data-source="gmail"]').first()).toBeVisible();
});

test('16. a derived keyword rebuild preserves imported source hits', async () => {
  const read = () =>
    window.evaluate(
      async (q) =>
        (await window.brief.sourceSearch({ query: q, mode: 'lexical', k: 50 })).hits
          .filter((hit) => hit.source === 'gmail')
          .map((hit) => hit.recordId),
      SENDER,
    );
  const before = await read();
  expect(before.length).toBeGreaterThan(0);
  await window.evaluate(() => window.brief.sourceSearchRebuild());
  await expect.poll(async () => (await read()).length, { timeout: 30_000 }).toBe(before.length);
  expect((await read()).sort()).toEqual(before.sort());
});

test('17. zero console errors across all visited routes', async () => {
  // Some warnings from React dev mode may slip through; we only check
  // pageerrors and console.error, both captured in `consoleErrors`.
  expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);
});
