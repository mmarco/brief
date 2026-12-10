/**
 * add-collapsible-left-navigation 4.5 and 5.3: the icon rail and its People menu, on an owned temporary profile with
 * the Gmail and Slack fixtures. Stock Electron, as navigation-history.spec.ts and left-nav-recent.spec.ts launch it.
 */
import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile } from './helpers/profileOwnership';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import {
  addGmailMessages,
  clearFixtureMailbox,
  defaultSixGmailMessages,
  gmailImportComplete,
} from './helpers/gmailFixtureMail';
import {
  chooseSlackConversations,
  connectSlackFixture,
  SLACK_ACME,
  slackAccountId,
} from './helpers/slackBrowserFixture';
import { settledInboxFixtures } from './helpers/inbox';
import { waitForQuietRequests } from './helpers/quietRequests';

/** More than one 50-row page of Favorites (REV-19 pages Favorites by 50). */
const FAVORITES = 60;
const favoriteName = (index: number) => `Saved search ${String(index).padStart(2, '0')}`;

async function appearance(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.evaluate((value) => {
    localStorage.setItem('brief.appearance', value);
    window.dispatchEvent(new Event('brief:appearance-change'));
  }, theme);
  await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', theme);
}

const width = (locator: Locator) => locator.evaluate((element) => element.getBoundingClientRect().width);

/** Each rail control is a 40 CSS pixel square inside the 60 pixel rail. */
/** Move the pointer off the navigation to dismiss any rail tooltip. */
async function leaveRail(page: Page): Promise<void> {
  await page.mouse.move(900, 500);
}

async function expectRailControls(rail: Locator): Promise<void> {
  const boxes = await rail.evaluate((element) =>
    [
      ...element.querySelectorAll<HTMLElement>(
        '.sidebar__nav .sidebar__link, [data-testid="account-mode"], .sidebar__settings',
      ),
    ].map((control) => {
      const r = control.getBoundingClientRect();
      return { name: control.getAttribute('aria-label') ?? control.textContent, width: r.width, height: r.height };
    }),
  );
  expect(boxes).toHaveLength(6);
  for (const box of boxes) expect(box, JSON.stringify(boxes)).toMatchObject({ width: 40, height: 40 });
}

test('the navigation collapses to a rail that keeps the page, survives relaunch and opens People as a menu', async ({}, info) => {
  test.setTimeout(300_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  const env = {
    ...process.env,
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_SLACK_FIXTURE: '1',
  };
  const launch = async (): Promise<Page> => {
    app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env });
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.brief));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    return page;
  };
  const one = <T>(sql: string): T | undefined => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get() as T | undefined;
    } finally {
      db.close();
    }
  };
  try {
    let page = await launch();
    // The fixture pages (add-browser-session-sources tasks 17.1, 17.5): Google over the removed gog fixture's default
    // six, and the fixture Slack workspace Acme with its channel #general and its starred #general as a favorite.
    const launched = app!;
    await connectGoogleFixture(launched, page, profile, undefined, {
      beforeSignIn: async () => {
        await clearFixtureMailbox(launched);
        await addGmailMessages(launched, defaultSixGmailMessages());
      },
    });
    await gmailImportComplete(page);
    await connectSlackFixture(launched, page, profile, SLACK_ACME);
    await chooseSlackConversations(page, slackAccountId(profile, SLACK_ACME), ['C1001']);
    await settledInboxFixtures(page, ['gmail']);
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(() =>
              window.brief.chatConversations({
                scope: { sources: ['slack'], accountIds: [] },
                kinds: ['channel'],
                order: 'recent',
              }),
            )
          ).items.length,
        { timeout: 60_000 },
      )
      .toBeGreaterThan(0);
    await page.evaluate(
      async ({ count }) => {
        for (let index = 1; index <= count; index++)
          await window.brief.setChatFavorite(
            { kind: 'search', query: `Saved search ${String(index).padStart(2, '0')}` },
            true,
          );
      },
      { count: FAVORITES },
    );
    // One unread message, so the Inbox entry has a count to show as the rail's badge.
    const unread = one<{ id: string }>('SELECT record_id id FROM gmail_messages ORDER BY record_id LIMIT 1')!.id;
    await page.evaluate((id) => window.brief.setRecordRead(id, false), unread);
    await page.reload();
    await page.waitForFunction(() => Boolean(window.brief));

    // Bound to the window; set again after the relaunch below.
    let rail = page.getByTestId('shell-sidebar');
    let shell = page.getByTestId('app-shell');
    let collapse = page.getByTestId('navigation-collapse-toggle');
    const back = page.getByTestId('navigation-history').getByRole('button', { name: /^Back/ });

    await expect(rail).toHaveAttribute('data-collapsed', 'true');
    await collapse.click();
    // ── 4.5: collapse with a message open in the Inbox reader ──
    await page.locator('a.sidebar__inbox-link').click();
    await page.getByRole('tab', { name: 'Standard', exact: true }).click();
    await page.getByTestId('inbox-row').filter({ hasText: 'Q3 launch sync' }).first().click();
    const reader = page.getByTestId('conversation-reader-frame');
    await expect(reader.locator('.mail-reader__body').last()).toBeVisible();
    await expect(page.getByTestId('sidebar-inbox-unread')).toBeVisible({ timeout: 30_000 });
    const address = await page.evaluate(() => location.hash);
    const title = await reader.locator('.reader-pane-title').innerText();
    const readerWidth = await width(reader);
    const backName = await back.getAttribute('aria-label');
    // Value: protects=Collapse navigation turns the sidebar into the 60px rail and keeps the open message, its address
    // and the history trail, gives the reader the freed width and keeps focus on the same button, now named Expand
    // navigation; fails_when=the collapse remounts the page, drops the selection or history, leaves the width unused
    // or loses focus; why_new=add-collapsible-left-navigation 4.5.
    await expect(collapse).toHaveAccessibleName('Collapse navigation');
    await collapse.click();
    await expect(rail).toHaveAttribute('data-collapsed', 'true');
    await expect(shell).toHaveClass(/shell--collapsed/);
    await expect.poll(() => width(rail)).toBe(60);
    await expect(collapse).toHaveAccessibleName('Expand navigation');
    await expect(collapse).toBeFocused();
    // The header holds the B wordmark link only; Expand navigation is above the footer.
    await expect(rail.locator('.sidebar__wordmark-row a.sidebar__brand')).toHaveText('B');
    await expect(rail.locator('.sidebar__wordmark-row button')).toHaveCount(0);
    // Expand navigation is an icon at the bottom of the rail, above the rule of the accounts menu and Settings. It
    // restores the wide sidebar and moves focus to Collapse navigation, the first control of the footer row.
    const railBox = (await collapse.boundingBox())!;
    const footerBox = (await rail.locator('.chat-rail-footer').boundingBox())!;
    expect(Math.round(railBox.width)).toBe(40);
    expect(Math.round(railBox.height)).toBe(40);
    expect(railBox.y + railBox.height).toBeLessThanOrEqual(footerBox.y);
    expect(footerBox.y - (railBox.y + railBox.height)).toBeLessThanOrEqual(12);
    // The B is the wordmark link to Priorities; it is not a button and does not expand the navigation.
    await expect(rail.locator('a.sidebar__brand')).toHaveAttribute('href', /#\/$/);
    await collapse.click();
    await expect(rail).not.toHaveAttribute('data-collapsed', /.*/);
    await expect(collapse).toHaveAccessibleName('Collapse navigation');
    await expect(collapse).toBeFocused();
    // Wide: Collapse navigation is left of the accounts mode menu in the footer row.
    const toggleBox = (await collapse.boundingBox())!;
    const modeBox = (await rail.getByTestId('account-mode').boundingBox())!;
    expect(toggleBox.x + toggleBox.width).toBeLessThanOrEqual(modeBox.x + 1);
    expect(Math.abs(toggleBox.y + toggleBox.height / 2 - (modeBox.y + modeBox.height / 2))).toBeLessThanOrEqual(2);
    await collapse.click();
    await expect(rail).toHaveAttribute('data-collapsed', 'true');
    await expect(collapse).toBeFocused();
    expect(await page.evaluate(() => location.hash)).toBe(address);
    await expect(reader.locator('.reader-pane-title')).toHaveText(title);
    await expect(reader.locator('.mail-reader__body').last()).toBeVisible();
    await expect.poll(() => width(reader)).toBeGreaterThan(readerWidth);
    expect(await back.getAttribute('aria-label')).toBe(backName);
    await expect(rail.locator('.sidebar__inbox-link')).toHaveAttribute('aria-current', 'page');
    await expect(rail.getByTestId('sidebar-inbox-unread')).toBeVisible();
    await expectRailControls(rail);
    expect(await page.evaluate(() => localStorage.getItem('brief.navigation.collapsed'))).toBeNull();
    // A rail control keeps the name of its wide entry and shows it as a tooltip on keyboard focus.
    const priorities = rail.getByRole('link', { name: 'Priorities', exact: true });
    await priorities.focus();
    await expect(page.getByRole('tooltip')).toHaveText('Priorities');
    await page.screenshot({ path: info.outputPath('rail-inbox-light.png') });

    const knowledge = rail.getByRole('link', { name: 'Knowledge', exact: true });
    await knowledge.focus();
    await expect(page.getByRole('tooltip')).toHaveText('Knowledge');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('knowledge-page')).toBeVisible();
    await expect(knowledge).toHaveAttribute('aria-current', 'page');
    await expect(rail).toHaveAttribute('data-collapsed', 'true');

    const assistant = page.getByRole('button', { name: 'Assistant', exact: true });
    await expect(assistant).not.toContainText('right_panel_open');
    await assistant.click();
    await expect(page.locator('#assistant-dock')).toBeVisible();
    await expect(knowledge).toHaveAttribute('aria-current', 'page');
    await page.getByRole('button', { name: 'Collapse Assistant' }).click();
    await expect(rail).toHaveAttribute('data-collapsed', 'true');
    await leaveRail(page);
    // The pointer rests on an empty part of the rail: the wide navigation shows over the page.
    await page.mouse.move(30, 500);

    await rail.locator('.sidebar__inbox-link').hover();
    await expect(page.getByRole('tooltip').filter({ hasText: 'Inbox' }).first()).toBeVisible();
    await expect(rail).toHaveAttribute('data-collapsed', 'true');
    expect(Math.round(await width(rail))).toBe(60);
    await collapse.click();
    await expect(collapse).toHaveAccessibleName('Collapse navigation');
    // An explicitly expanded window also starts collapsed on its next launch.
    await app!.close();
    app = undefined;
    page = await launch();
    rail = page.getByTestId('shell-sidebar');
    shell = page.getByTestId('app-shell');
    collapse = page.getByTestId('navigation-collapse-toggle');
    await expect(rail).toHaveAttribute('data-collapsed', 'true');
    await expect.poll(() => width(rail)).toBe(60);
    await expect(collapse).toHaveAccessibleName('Expand navigation');

    // Value: protects=compact width shows no rail and no collapse button, and the sheet opens wide while the stored
    // state is collapsed; the rail returns at desktop width; fails_when=the rail or a collapsed sheet shows at compact
    // width, or the rail is lost after a compact visit; why_new=add-collapsible-left-navigation 4.5.
    await page.setViewportSize({ width: 1000, height: 900 });
    await expect(page.locator('aside.sidebar')).toHaveCount(0);
    await expect(shell).not.toHaveClass(/shell--collapsed/);
    await expect(collapse).toHaveCount(0);
    await page.getByTestId('shell-nav-toggle').click();
    const sheet = page.getByRole('dialog', { name: 'Navigation' });
    await expect(sheet).toBeVisible();
    await expect(rail).not.toHaveAttribute('data-collapsed', /.*/);
    await expect.poll(() => width(rail)).toBeGreaterThan(200);
    await expect(rail.getByRole('link', { name: 'Assistant', exact: true })).toHaveCount(0);
    await expect(rail.getByRole('link', { name: 'Knowledge', exact: true })).toBeVisible();
    await expect(rail.getByTestId('people-expander')).toBeVisible();
    await expect(rail.getByTestId('people-list')).toBeVisible();
    await expect(collapse).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('compact-sheet-while-collapsed.png') });
    await page.getByRole('button', { name: 'Close panel' }).focus();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(rail).toHaveAttribute('data-collapsed', 'true');
    await expect.poll(() => width(rail)).toBe(60);

    // Value: protects=the rail's current-destination square renders in dark appearance with the dark tokens, and the
    // Inbox count is small Rubric Red Text below the icon with no fill (unify-inbox-reader-headers D6);
    // fails_when=the square loses its border or fill in dark, or the count gets a fill, another size or overlaps the
    // icon; why_new=add-collapsible-left-navigation 4.5.
    await appearance(page, 'dark');
    await rail.locator('.sidebar__inbox-link').click();
    await leaveRail(page);
    await expect(rail).toHaveAttribute('data-collapsed', 'true');
    await expect(rail.locator('.sidebar__inbox-link')).toHaveAttribute('aria-current', 'page');
    await expect(rail.getByTestId('sidebar-inbox-unread')).toBeVisible({ timeout: 30_000 });
    const look = await rail.evaluate((element) => {
      const probe = document.createElement('span');
      // Chromium rounds a CSS border to device pixels at fractional Windows display scales.
      probe.style.borderTop = '1px solid';
      element.append(probe);
      const token = (name: string) => {
        probe.style.color = `var(${name})`;
        return getComputedStyle(probe).color;
      };
      const tokens = {
        outline: token('--brief-outline'),
        surface: token('--brief-surface'),
        brandText: token('--brief-brand-text'),
      };
      const onePixelBorder = getComputedStyle(probe).borderTopWidth;
      probe.remove();
      const current = element.querySelector<HTMLElement>('.sidebar__inbox-link')!;
      const badge = element.querySelector<HTMLElement>('[data-testid="sidebar-inbox-unread"]')!;
      const link = getComputedStyle(current);
      const count = getComputedStyle(badge);
      const linkBox = current.getBoundingClientRect();
      const badgeBox = badge.getBoundingClientRect();
      const iconBox = current.querySelector('.brief-icon')!.getBoundingClientRect();
      const railBox = element.getBoundingClientRect();
      return {
        tokens,
        onePixelBorder,
        square: {
          borderWidth: link.borderTopWidth,
          borderColor: link.borderTopColor,
          background: link.backgroundColor,
        },
        badge: {
          position: count.position,
          background: count.backgroundColor,
          color: count.color,
          // 10px: below the 10pt Mono role (13.33px), the one approved exception.
          fontSize: Math.round(parseFloat(count.fontSize) * 100) / 100,
          belowIcon: badgeBox.top >= iconBox.bottom - 0.5,
          insideControl:
            badgeBox.bottom <= linkBox.bottom &&
            badgeBox.top >= linkBox.top &&
            badgeBox.left >= linkBox.left &&
            badgeBox.right <= linkBox.right,
          insideRail: badgeBox.right <= railBox.right && badgeBox.left >= railBox.left,
        },
      };
    });
    expect(look.tokens.surface).not.toBe('rgb(255, 255, 255)');
    expect(look.square).toEqual({
      borderWidth: look.onePixelBorder,
      borderColor: look.tokens.outline,
      background: look.tokens.surface,
    });
    expect(look.badge).toEqual({
      position: 'absolute',
      background: 'rgba(0, 0, 0, 0)',
      color: look.tokens.brandText,
      fontSize: 10,
      belowIcon: true,
      insideControl: true,
      insideRail: true,
    });
    await page.screenshot({ path: info.outputPath('rail-inbox-dark.png') });
    await appearance(page, 'light');

    // Value: protects=in a window too short for every rail control the destinations scroll, and the accounts mode menu
    // and Settings stay in view; fails_when=the footer is pushed out of the window or the rail clips its controls;
    // why_new=add-collapsible-left-navigation 4.5.
    // At 420 CSS pixels the controls need more space than the window: the header
    // and the footer show in full, and the last destination shows in full after a scroll of its region.
    await page.setViewportSize({ width: 1440, height: 420 });
    await expect.poll(() => page.evaluate(() => innerHeight)).toBe(420);
    for (const control of [
      collapse,
      rail.getByRole('link', { name: 'New message', exact: true }),
      rail.getByTestId('account-mode'),
      rail.getByRole('link', { name: 'Settings', exact: true }),
    ])
      await expect(control).toBeInViewport({ ratio: 1 });
    await rail.locator('.sidebar__scroll').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(page.getByTestId('people-menu-trigger')).toBeInViewport({ ratio: 1 });
    await rail.locator('.sidebar__scroll').evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({ path: info.outputPath('rail-420-window.png') });
    // At 300 CSS pixels the controls do not fit: the destinations scroll and the footer stays.
    await page.setViewportSize({ width: 1440, height: 300 });
    await expect.poll(() => page.evaluate(() => innerHeight)).toBe(300);
    const destinations = rail.locator('.sidebar__scroll');
    const scroll = await destinations.evaluate((element) => ({
      overflowY: getComputedStyle(element).overflowY,
      scrolls: element.scrollHeight > element.clientHeight,
    }));
    expect(scroll.overflowY).toMatch(/auto|scroll/);
    expect(scroll.scrolls).toBe(true);
    await expect(rail.getByTestId('account-mode')).toBeInViewport({ ratio: 1 });
    await expect(rail.getByRole('link', { name: 'Settings', exact: true })).toBeInViewport({ ratio: 1 });
    await destinations.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(page.getByTestId('people-menu-trigger')).toBeInViewport({ ratio: 1 });
    await expect(rail.getByTestId('account-mode')).toBeInViewport({ ratio: 1 });
    await expect(rail.getByRole('link', { name: 'Settings', exact: true })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('rail-short-window.png') });
    await page.setViewportSize({ width: 1440, height: 900 });

    // ── 5.3: the People menu ──
    const trigger = page.getByTestId('people-menu-trigger');
    const menu = page.getByTestId('people-menu');
    // The pointer opens the menu once, below. The later steps open it from the keyboard: a pointer that rests on the
    // rail shows the wide navigation, and those steps are about the menu.
    const openPeopleMenu = async (): Promise<void> => {
      await trigger.focus();
      await page.keyboard.press('Enter');
    };
    // Value: protects=a recent channel opens from the People menu, the menu closes and the rail stays; fails_when=the
    // menu stays open over the conversation, navigates on open, or the choice expands the rail; why_new=add-
    // collapsible-left-navigation 5.3.
    const beforeMenu = await page.evaluate(() => location.hash);
    await trigger.click();
    await expect(menu).toBeVisible();
    expect(await page.evaluate(() => location.hash)).toBe(beforeMenu);
    await expect(menu.locator('a[href$="/contacts"]')).toHaveAccessibleName(/^All people/);
    await expect(menu.locator('.chat-rail-body')).toHaveCount(1);
    const channel = menu.getByTestId('chat-recent-list').locator('[data-conversation-kind="channel"]').first();
    await expect(channel).toBeVisible({ timeout: 30_000 });
    await channel.click();
    await expect(menu).toHaveCount(0);
    await expect(page.getByTestId('chat-history')).toBeVisible();
    expect(await page.evaluate(() => location.hash)).toContain('/chat/');
    await expect(rail).toHaveAttribute('data-collapsed', 'true');

    // Escape closes the menu, keeps the page and returns focus to People.
    const conversation = await page.evaluate(() => location.hash);
    await openPeopleMenu();
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(() => location.hash)).toBe(conversation);

    // Value: protects=a press outside closes the menu; People gets focus back when the press gave it to nothing, and
    // a control the user pressed keeps it; fails_when=focus is left on the body, or is taken from the pressed control;
    // why_new=add-collapsible-left-navigation review finding 1.
    await openPeopleMenu();
    await expect(menu).toBeVisible();
    // The empty end of the top bar: a press there gives focus to nothing. The menu listens for outside presses one
    // task after it opens, so let that task run first.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 50)));
    // The right end of the top bar now opens Assistant. Click bare workspace chrome.
    await page.locator('.top-bar').click({ position: { x: 1, y: 1 } });
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await openPeopleMenu();
    await expect(menu).toBeVisible();
    await page.locator('.search-bar__input').click();
    await expect(menu).toHaveCount(0);
    await expect(page.locator('.search-bar__input')).toBeFocused();
    expect(await page.evaluate(() => location.hash)).toBe(conversation);
    // Expand navigation is a rail control of the same size as the others.
    const expandBox = (await page.getByTestId('navigation-collapse-toggle').boundingBox())!;
    expect(Math.round(expandBox.width)).toBe(40);
    expect(Math.round(expandBox.height)).toBe(40);

    // Value: protects=with more than 50 favorites the menu stays inside the window, scrolls, and renders the rows
    // beyond the first page as they scroll in; fails_when=the menu grows past the window, does not scroll, or the
    // virtualized rows stay blank inside the popover; why_new=add-collapsible-left-navigation 5.3.
    // Background naming re-reads Favorites for a while after the import; start once those reads are quiet.
    await app!.evaluate(({ ipcMain }) => {
      const counts: Record<string, number> = {};
      (globalThis as unknown as { railFavoriteReads: Record<string, number> }).railFavoriteReads = counts;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      const original = handlers.get('brief:chatFavorites')!;
      ipcMain.removeHandler('brief:chatFavorites');
      ipcMain.handle('brief:chatFavorites', (...args) => {
        counts.favorites = (counts.favorites ?? 0) + 1;
        return original(...args);
      });
    });
    await waitForQuietRequests(
      page,
      () =>
        app!.evaluate(() => ({
          ...(globalThis as unknown as { railFavoriteReads: Record<string, number> }).railFavoriteReads,
        })),
      3000,
      30_000,
    );
    await openPeopleMenu();
    await expect(menu).toBeVisible();
    const favorites = menu.getByTestId('chat-favorite-list');
    await expect(favorites.locator('a.chat-rail-row')).toHaveCount(50);
    // The Slack fixture's starred channels are favorites too, and their names can still settle. A changed list makes
    // the next-page cursor stale, and the rail then reads page 1 again (chatNavigationCache), so try Show more again.
    const showMore = menu.getByRole('button', { name: 'Show more favorites', exact: true });
    await expect(async () => {
      if (await showMore.isVisible()) await showMore.click();
      await expect(showMore).toHaveCount(0, { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await expect(menu.getByRole('button', { name: 'Show fewer favorites', exact: true })).toBeAttached();
    const body = menu.locator('.chat-rail-body');
    const last = favorites.locator('a.chat-rail-row', { hasText: favoriteName(FAVORITES) });
    // Scroll the menu's list down step by step; the state names what the list held if the row never renders.
    await expect
      .poll(
        async () => {
          if (await last.isVisible()) return 'rendered';
          return body.evaluate((element) => {
            element.scrollTop += 240;
            const labels = [
              ...element.querySelectorAll('[data-testid="chat-favorite-list"] .chat-rail-row__label'),
            ].map((label) => label.textContent);
            return JSON.stringify({
              rows: labels.length,
              first: labels[0],
              last: labels.at(-1),
              more: !!element.querySelector('[aria-label="Show more favorites"]'),
              fewer: !!element.querySelector('[aria-label="Show fewer favorites"]'),
              scrollTop: element.scrollTop,
              scrollHeight: element.scrollHeight,
              clientHeight: element.clientHeight,
            });
          });
        },
        { timeout: 15_000 },
      )
      .toBe('rendered');
    const fit = await menu.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const list = element.querySelector<HTMLElement>('.chat-rail-body')!;
      return {
        inside: box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth,
        scrolls: list.scrollHeight > list.clientHeight,
        scrolled: list.scrollTop > 0,
      };
    });
    expect(fit).toEqual({ inside: true, scrolls: true, scrolled: true });
    await expect(last).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('people-menu-many-favorites.png') });

    // Value: protects=Escape in Manage sources closes only that inner menu, and a second Escape closes the People
    // menu; fails_when=one Escape closes both menus or leaves focus outside them; why_new=add-collapsible-left-
    // navigation 5.3.
    await body.evaluate((element) => {
      element.scrollTop = 0;
    });
    const sources = menu.getByRole('button', { name: 'Manage sources', exact: true });
    await sources.click();
    await expect(page.locator('.chat-source-menu')).toBeVisible();
    // Radix focuses the menu one render before it registers the menu as the top dismissable layer. The modal menu
    // turns off pointer events on the page in that same step, so wait for it: an Escape a frame earlier goes to the
    // People menu as the top layer. A person cannot press a key that fast; a test can.
    await expect.poll(() => page.evaluate(() => document.body.style.pointerEvents)).toBe('none');
    await page.keyboard.press('Escape');
    await expect(page.locator('.chat-source-menu')).toHaveCount(0);
    await expect(menu).toBeVisible();
    await expect(sources).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // A favorite opens its destination and closes the menu.
    await openPeopleMenu();
    await favorites.locator('a.chat-rail-row', { hasText: favoriteName(1) }).click();
    await expect(menu).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => location.hash)).toContain('/search?q=');
    await expect(rail).toHaveAttribute('data-collapsed', 'true');

    // Expand navigation restores the wide sidebar and moves focus to Collapse navigation.
    await collapse.click();
    await expect(rail).not.toHaveAttribute('data-collapsed', /.*/);
    await expect(collapse).toHaveAccessibleName('Collapse navigation');
    await expect(collapse).toBeFocused();
    await expect.poll(() => width(rail)).toBe(256);
    // The wordmark opens Priorities.
    await rail.locator('a.sidebar__brand').click();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/');
  } finally {
    await app?.close();
    owned.cleanup();
  }
});
