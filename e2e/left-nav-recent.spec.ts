/** Recent sidebar corpus through the three existing fixture ports, on an owned profile. */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { waitForQuietRequests } from './helpers/quietRequests';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expectContextGeometry } from './helpers/sidebarGeometry';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { conversationHref } from '../src/shared/web/chat';
import { SLACK_ACME, slackAccountId, slackFixture } from './helpers/slackBrowserFixture';
import { addSlackCorpus, connectSlackFixtureWith, slackFirstImportDone } from './helpers/slackFixtureConversations';
import {
  chooseDefaultSlackCorpus,
  RECENT_RAIL_CHOSEN,
  recentRailCorpus,
  recentRailPromotion,
} from './helpers/slackFixtureDefaultCorpus';
import { annaLopezChat, connectWhatsappFixtureWith } from './helpers/whatsappFixtureChats';

test('Recent opens the sent message and its reply in the conversation viewport', async () => {
  test.setTimeout(120_000);
  const profile = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    await seedRetainedAppleFixtures(profile.profileDir, { imessage: true, imessageScenario: 'later-arrival' });
    app = await electron.launch({ args: ['.', `--user-data-dir=${profile.profileDir}`] });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1280, height: 740 });
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    const recent = page.getByTestId('chat-recent-list');
    await recent.locator('a[data-navigation-key*="+14155551234"]').click();

    const history = page.getByTestId('chat-history');
    await expect(history.getByText('on my way', { exact: true })).toBeInViewport();
    await expect(history.getByText('one more thing', { exact: true })).toBeInViewport();
    await expect(history.getByText('second message', { exact: true })).toBeAttached();
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('The mixed recent 15 keep native labels, cached catalog pages and a saved scope across relaunch', async ({}, info) => {
  test.setTimeout(480_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir,
    anchor = String(Math.floor(Date.now() / 86400000) * 86400000);
  if (process.platform === 'win32') await seedRetainedAppleFixtures(profile, { imessage: true, now: Number(anchor) });
  let app: ElectronApplication | undefined;
  const env = {
    BRIEF_SLACK_FIXTURE: '1',
    BRIEF_WHATSAPP_FIXTURE: '1',
    BRIEF_IMESSAGE_FIXTURE: '1',
    IMSG_STUB_NOW: anchor,
  };
  const launch = async () => {
    app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env: { ...process.env, ...env } });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    return page;
  };
  const sql = <T>(query: string): T[] => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(query).all() as T[];
    } finally {
      db.close();
    }
  };
  try {
    let page = await launch();
    await expect(page.locator('.sidebar__nav a[href="#/"]')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('aside.sidebar .chat-rail-body')).toBeVisible();
    const askBefore = sql('SELECT * FROM chat_messages');
    if (process.platform !== 'win32') await page.evaluate(() => window.brief.connectConnector('imessage'));
    // The fixture WhatsApp Web (task 17.8) with Anna Lopez's chat beside its default chats; then the fixture Slack web
    // client (task 17.6) with the removed `recent-rail` corpus, its 20 DMs and first 20 channels chosen.
    await connectWhatsappFixtureWith(app!, page, profile, [annaLopezChat(Date.now())]);
    console.log('Recent sidebar fixture: WhatsApp linked.');
    const slackNow = Date.now();
    await connectSlackFixtureWith(app!, page, profile, () =>
      addSlackCorpus(app!, SLACK_ACME.team, recentRailCorpus(slackNow)),
    );
    await chooseDefaultSlackCorpus(page, slackAccountId(profile, SLACK_ACME), RECENT_RAIL_CHOSEN);
    console.log('Recent sidebar fixture: Slack selection saved.');
    await slackFirstImportDone(profile);
    await expect
      .poll(
        () => sql("SELECT DISTINCT conversation_id FROM slack_messages WHERE conversation_id LIKE 'DRECENT%'").length,
        { timeout: 60000 },
      )
      .toBe(20);
    await expect
      .poll(
        () => sql("SELECT DISTINCT conversation_id FROM slack_messages WHERE conversation_id LIKE 'CRAIL%'").length,
        { timeout: 60000 },
      )
      .toBe(20);
    for (const source of ['whatsapp', 'imessage'])
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.brief.inspectionSummaries())).find(
              (s) => s.source === source && s.accountId,
            )?.count ?? 0,
          { timeout: 60000 },
        )
        .toBeGreaterThan(10);
    await expectContextGeometry(page.locator('aside.sidebar'));
    await expect(page.getByRole('link', { name: 'Settings', exact: true })).toBeVisible();
    const directs = page.getByTestId('chat-recent-list').locator('a');
    await expect(directs).toHaveCount(15);
    const scope = {
      sources: ['slack', 'whatsapp', 'imessage'] as Array<'slack' | 'whatsapp' | 'imessage'>,
      accountIds: [],
    };
    const recent = await page.evaluate(
      async (scope) =>
        (
          await window.brief.chatConversations({
            scope,
            kinds: ['channel', 'private', 'direct', 'group'],
            order: 'recent',
          })
        ).items,
      scope,
    );
    expect(recent).toHaveLength(15);
    expect(recent.some((row) => row.kind === 'channel')).toBe(true);
    expect(recent.some((row) => row.kind === 'direct')).toBe(true);
    await expect
      .poll(() => directs.evaluateAll((els) => els.map((el) => el.getAttribute('href'))))
      .toEqual(recent.map((conversation) => '#' + conversationHref(conversation)));
    // Test-only wrappers count actual main IPC invokes without changing handler behavior.
    await app!.evaluate(({ ipcMain }) => {
      const counts: Record<string, number> = {};
      (globalThis as unknown as { chatNavigationRequests: Record<string, number> }).chatNavigationRequests = counts;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      for (const channel of ['brief:chatConversations', 'brief:chatFavorites']) {
        const original = handlers.get(channel)!;
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (...args) => {
          counts[channel] = (counts[channel] ?? 0) + 1;
          return original(...args);
        });
      }
    });
    const requests = () =>
      app!.evaluate(() => ({
        ...(globalThis as unknown as { chatNavigationRequests: Record<string, number> }).chatNavigationRequests,
      }));
    // Background Contact naming runs on a 1–5 s cadence after acquisition; observe a full quiet cycle before testing cached navigation.
    const cachedBefore = await waitForQuietRequests(page, requests, 6000, 30000);
    for (let i = 0; i < 3; i++) {
      await page.getByRole('link', { name: 'Knowledge', exact: true }).click();
      await page.getByRole('link', { name: 'Priorities', exact: true }).click();
      await expect(directs).toHaveCount(15);
    }
    expect(await requests()).toEqual(cachedBefore);
    await page.setViewportSize({ width: 900, height: 900 });
    await page.getByTestId('shell-nav-toggle').click();
    await expect(page.getByTestId('chat-recent-list').locator('a')).toHaveCount(15);
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(directs).toHaveCount(15);
    expect(await requests()).toEqual(cachedBefore);
    await info.attach('cached-navigation-request-counts', {
      body: JSON.stringify({ before: cachedBefore, after: await requests(), toggleReads: 0, compactReads: 0 }),
      contentType: 'application/json',
    });
    const before = await directs.allTextContents();
    await page.getByRole('button', { name: 'Show all conversations', exact: true }).click();
    await page.getByRole('button', { name: 'More conversations', exact: true }).scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'More conversations', exact: true }).click();
    await expect(page.getByRole('button', { name: 'More conversations', exact: true })).toHaveCount(0);
    expect(await directs.count()).toBeGreaterThan(15);
    await expect(page.getByRole('button', { name: 'Show recent conversations', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Show recent conversations', exact: true }).click();
    await expect.poll(() => directs.allTextContents()).toEqual(before);
    await page.screenshot({ path: info.outputPath('recent-dms-and-channel-pages.png') });
    // Refresh via the source's fixture port promotes a previously omitted DM while hidden.
    await page.getByRole('link', { name: 'Knowledge', exact: true }).click();
    await slackFixture(app!).add(SLACK_ACME.team, 'DRECENT20', recentRailPromotion(slackNow));
    await page.evaluate(async () => {
      const account = (await window.brief.inspectionSummaries()).find(
        (s) => s.source === 'slack' && s.accountId,
      )!.accountId!;
      const picker = await window.brief.getSlackPicker(account);
      await window.brief.setSlackSelection(
        account,
        picker.rows.map((c) => ({ conversationId: c.conversationId, selected: c.selected })),
      );
    });
    await expect
      .poll(
        async () =>
          (await page.evaluate((scope) => window.brief.chatRecentDirects(scope), scope))[0]?.nativeConversationId,
        { timeout: 60000 },
      )
      .toBe('DRECENT20');
    await page.getByRole('link', { name: 'Priorities', exact: true }).click();
    await expect(directs.first()).toContainText('Recent Person 20');
    const older = sql<{ account: string }>(
      "SELECT account_id account FROM slack_conversations WHERE conversation_id='DRECENT19'",
    )[0]!;
    await page.evaluate(
      (href) => {
        location.hash = href;
      },
      conversationHref({ source: 'slack', accountId: older.account, nativeConversationId: 'DRECENT19' }),
    );
    await expect(page.getByTestId('chat-history')).toBeVisible();
    await expect(page.locator('[data-chat-record]').first()).toBeVisible();
    await page.evaluate(() =>
      window.brief.setChatNavigation({ mode: 'chat', sources: ['whatsapp'], hiddenAccountIds: [] }),
    );
    await expect.poll(() => directs.count()).toBeGreaterThan(0);
    await expect.poll(async () => (await directs.allTextContents()).some((t) => t.includes('Recent '))).toBe(false);
    await page.getByRole('link', { name: 'Priorities', exact: true }).click();
    await expect(page.locator('aside.sidebar .chat-rail-body')).toBeVisible();
    await page.setViewportSize({ width: 900, height: 900 });
    await page.getByTestId('shell-nav-toggle').click();
    await expect(page.getByTestId('shell-sidebar').getByTestId('people-list')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1440, height: 900 });
    // Value: protects=closing the People list hides only Favorites and Recent, keeps the open conversation and its
    // address, and stays closed after a relaunch; fails_when=the expander navigates, unmounts the conversation, or the
    // closed state is lost on relaunch; why_new=add-collapsible-left-navigation 3.5.
    const expander = page.getByTestId('people-expander');
    await expect(expander).toHaveAttribute('aria-expanded', 'true');
    await expect(expander).toHaveAccessibleName('Hide favorites and recent');
    await directs.first().click();
    await expect(page.getByTestId('chat-history')).toBeVisible();
    const conversationAddress = await page.evaluate(() => location.hash);
    expect(conversationAddress).toContain('/chat/');
    await expander.click();
    await expect(expander).toHaveAttribute('aria-expanded', 'false');
    await expect(expander).toHaveAccessibleName('Show favorites and recent');
    await expect(page.getByTestId('people-list')).toHaveCount(0);
    await expect(page.getByTestId('chat-history')).toBeVisible();
    expect(await page.evaluate(() => location.hash)).toBe(conversationAddress);
    expect(await page.evaluate(() => localStorage.getItem('brief.navigation.peopleOpen'))).toBe('false');
    // Leave on Priorities, so the relaunch below restores the same page as before this change (REV-23).
    await page.getByRole('link', { name: 'Priorities', exact: true }).click();
    await expect(page.locator('.sidebar__nav a[href="#/"]')).toHaveAttribute('aria-current', 'page');
    await app!.close();
    app = undefined;
    page = await launch();
    // REV-23 (complete-uat-ws10-navigation-recovery): the relaunch restores Priorities and the saved Chat scope.
    await expect(page.locator('.sidebar__nav a[href="#/"]')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('people-expander')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('people-list')).toHaveCount(0);
    await page.getByTestId('people-expander').click();
    await expect(page.getByTestId('people-expander')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('aside.sidebar').getByTestId('people-list')).toBeVisible();
    expect((await page.evaluate(() => window.brief.chatNavigation())).sources).toEqual(['whatsapp']);
    await expect(page.getByTestId('chat-recent-list').locator('a').first()).toBeAttached();
    await page.getByRole('link', { name: 'Knowledge', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Knowledge', exact: true })).toHaveAttribute('aria-current', 'page');
    expect(sql('SELECT * FROM chat_messages')).toEqual(askBefore);
  } catch (error) {
    const page = await app?.firstWindow();
    if (page) {
      await info.attach('sidebar-fixture-dom', {
        body: await page.locator('body').innerText(),
        contentType: 'text/plain',
      });
      await page.screenshot({ path: info.outputPath('sidebar-fixture-failure.png') });
    }
    throw error;
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});
