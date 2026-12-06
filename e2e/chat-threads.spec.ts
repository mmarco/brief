/** Threads pagination and request counts use only the existing fixture ports. */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { waitForQuietRequests } from './helpers/quietRequests';
import { chooseInboxSource, inboxViewCount } from './helpers/inbox';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openSettings } from './helpers/settings';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { launchServices } from './helpers/launchServices';
import { conversationHref } from '../src/shared/web/chat';
import { FIXTURE_WS03 } from '../src/connectors/slack/fixture-core.mjs';
test('Threads count is independent, relevant pages replace 20 rows, excerpts expand bounded replies and toggles reuse counts', async ({}, info) => {
  test.setTimeout(180000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir;
  if (process.platform === 'win32') await seedRetainedAppleFixtures(profile, { imessage: true });
  let app: Pick<ElectronApplication, 'firstWindow' | 'evaluate' | 'close'> | undefined;
  try {
    app =
      process.platform === 'win32'
        ? await launchServices(profile, {
            BRIEF_SLACK_FIXTURE: '1',
            BRIEF_IMESSAGE_FIXTURE: '1',
            BRIEF_WHATSAPP_FIXTURE: '1',
            SLACRAWL_STUB_SCENARIO: 'chat-threads',
            BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
          })
        : await electron.launch({
            args: ['.', `--user-data-dir=${profile}`],
            env: {
              ...process.env,
              BRIEF_SLACK_FIXTURE: '1',
              BRIEF_IMESSAGE_FIXTURE: '1',
              BRIEF_WHATSAPP_FIXTURE: '1',
              SLACRAWL_STUB_SCENARIO: 'chat-threads',
              BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
            },
          });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1500, height: 900 });
    if (process.platform === 'win32')
      await expect(page.evaluate(() => window.brief.connectConnector('imessage'))).rejects.toThrow(
        'source-platform-unsupported',
      );
    else await page.evaluate(() => window.brief.connectConnector('imessage'));
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    // The picker opens when the user chooses it (show-import-progress D7).
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30000 });
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30000 });
    await page.getByTestId('slack-picker-save').click();
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.brief.chatThreads({ scope: { sources: ['slack'], accountIds: [] } })))
            .total,
        { timeout: 60000 },
      )
      .toBeGreaterThanOrEqual(126);
    await expect
      .poll(
        () => {
          const db = new Database(join(profile, 'brief.db'), { readonly: true });
          try {
            return db
              .prepare('SELECT count(*) FROM slack_accounts WHERE first_import_done_at IS NOT NULL')
              .pluck()
              .get();
          } finally {
            db.close();
          }
        },
        { timeout: 60000 },
      )
      .toBe(1);
    // Instrument the real registered IPC handlers, after acquisition has settled.
    await page.evaluate(() =>
      window.brief.setChatNavigation({
        mode: 'brief',
        sources: ['slack', 'imessage', 'whatsapp'],
        hiddenAccountIds: [],
      }),
    );
    await app.evaluate(({ ipcMain }) => {
      const counts: Record<string, number> = {};
      Object.assign(globalThis, { threadRequests: counts });
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      for (const channel of [
        'brief:chatThreads',
        'brief:inboxFilterCounts',
        'brief:chatThreadExcerpts',
        'brief:chatThreadReplies',
        'brief:chatHistory',
        'brief:chatRecordTarget',
        'brief:chatSelectedMessages',
        'brief:markChatRecords',
        'brief:contentMedia',
        'brief:attachmentAction',
      ]) {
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
        ...(globalThis as unknown as { threadRequests: Record<string, number> }).threadRequests,
      }));
    // The Threads count sits on Threads in the Inbox View selector (compact-inbox-density-and-controls D2) and reads no
    // feed page.

    await page.evaluate(() => {
      location.hash = '/inbox';
    });
    await expect.poll(() => inboxViewCount(page, 'Threads')).toBeGreaterThan(0);
    for (const channel of [
      'brief:chatThreads',
      'brief:chatThreadExcerpts',
      'brief:chatThreadReplies',
      'brief:chatHistory',
    ])
      expect((await requests())[channel] ?? 0).toBe(0);
    const settled = await waitForQuietRequests(page, requests);
    await page.getByRole('link', { name: 'Knowledge', exact: true }).click();

    await page.setViewportSize({ width: 390, height: 700 });
    await page.getByTestId('shell-nav-toggle').click();
    await page.setViewportSize({ width: 1500, height: 900 });
    expect(await requests()).toEqual(settled);
    // The retired Chat Threads address opens Inbox Threads, which reads the Slack and Messages feed of the choice.
    await page.evaluate(() => {
      location.hash = '/chat/threads';
    });
    await expect(page).toHaveURL(/#\/inbox\/threads/);
    await expect(page.locator('.chat-list-card')).toHaveCount(20);
    const scope = {
      sources: ['slack', 'imessage'] as Array<'slack' | 'imessage'>,
      accountIds: [],
    };
    const count = (await page.evaluate((scope) => window.brief.chatThreads({ scope }), scope)).total;
    const threads = page.getByTestId('inbox-threads');
    await expect(threads.getByTestId('page-label')).toContainText(`of ${count.toLocaleString('en-US')} threads`);
    await expect(threads.getByTestId('page-controls')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('[data-chat-record]').first()).toBeVisible();
    // In Inbox a card's title opens its root in the reader (a button, not a link), so a card is known by the first
    // held message it draws. Excerpts are read as cards come into view, so only drawn cards have a key.
    const cardKeys = () =>
      page
        .locator('.chat-thread-card')
        .evaluateAll((cards) =>
          cards.map((card) => card.querySelector('[data-chat-record]')?.getAttribute('data-chat-record') ?? ''),
        );
    const firstKeys = (await cardKeys()).filter(Boolean);
    expect(firstKeys.length).toBeGreaterThan(0);
    const message = page.locator('[data-chat-record]').first(),
      more = message.getByRole('button', { name: 'Show more', exact: true }),
      recordId = (await message.getAttribute('data-chat-record'))!;
    const star = message.getByRole('button', { name: 'Star', exact: true });
    await expect(star).toBeEnabled();
    await expect(star).toHaveAttribute('title', /Only in Brief/);
    // Background Contact naming can still re-read Chat after acquisition settles; take the baseline once it is quiet.
    await waitForQuietRequests(page, requests);
    const before = await message.boundingBox(),
      actionReads = await requests();
    await message.hover();
    const after = await message.boundingBox();
    expect(after?.height).toBe(before?.height);
    expect(after?.y).toBe(before?.y);
    await more.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Open record', exact: true })).toBeFocused();
    expect(await requests()).toEqual(actionReads);
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await more.click();
    await page.getByRole('menuitem', { name: 'Open record', exact: true }).click();
    await expect(page.getByTestId('content-body')).toBeVisible();
    await page.goBack();
    await expect(page.locator('.chat-list-card')).toHaveCount(20);
    await message.hover();
    await message.getByRole('button', { name: 'Mark unread', exact: true }).click(); // Committed read changes can rehydrate the feed row, replacing its transient status.

    const readChoice = () => {
      const db = new Database(join(profile, 'brief.db'), { readonly: true });
      try {
        return db.prepare('SELECT read FROM record_read_state WHERE record_id=?').pluck().get(recordId);
      } finally {
        db.close();
      }
    };
    await expect.poll(readChoice).toBe(0);
    await page.waitForTimeout(250);
    expect(readChoice()).toBe(0);
    const replyTarget = await page.evaluate((id) => window.brief.chatRecordTarget(id), recordId);
    await message.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Reply message' })).toBeFocused();
    expect(page.url()).toContain(
      `parent=${encodeURIComponent(replyTarget!.parentId ?? (await page.evaluate(async (id) => (await window.brief.chatSelectedMessages((await window.brief.chatRecordTarget(id))!.conversation, [id]))[0]!.nativeId, recordId)))}`,
    );
    await page.goBack();
    await expect(page.locator('.chat-list-card')).toHaveCount(20);
    await test.step('previews and expansion leave read state unchanged', async () => {
      // T03 regression (WS-03): expanding the 122-reply discussion and paging its older replies marks nothing.
      const readState = () => {
        const db = new Database(join(profile, 'brief.db'), { readonly: true });
        try {
          return JSON.stringify(db.prepare('SELECT record_id,read FROM record_read_state ORDER BY record_id').all());
        } finally {
          db.close();
        }
      };
      // Settle what the conversation view marked before Back.
      let before = readState();
      await expect
        .poll(async () => {
          await page.waitForTimeout(300);
          const now = readState();
          const same = now === before;
          before = now;
          return same;
        })
        .toBe(true);
      const expansion = page.getByRole('button', { name: 'Show 120 more replies', exact: true });
      await expect(expansion).toBeVisible();
      await expansion.click();
      await expect(page.getByRole('button', { name: 'Load older replies', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Load older replies', exact: true }).click();
      await expect(page.locator('.chat-thread-middle__virtual')).toBeVisible();
      await page.waitForTimeout(500);
      expect(readState()).toBe(before);
      await page.getByRole('button', { name: 'Show less', exact: true }).click();
      await expect(page.locator('.chat-thread-middle')).toHaveCount(0);
      expect(readState()).toBe(before);
    });
    await threads.getByTestId('page-next').click();
    await expect(page.locator('.chat-list-card')).toHaveCount(20);
    await expect(threads.getByTestId('page-label')).toHaveAttribute('data-page', '2');
    await expect(threads.getByTestId('page-label')).toContainText('21–40 of');
    // The list keeps its scroll position across pages; bring the first card into view so its excerpt is read.
    await page.locator('.chat-thread-card').first().scrollIntoViewIfNeeded();
    await expect.poll(async () => (await cardKeys())[0] || firstKeys[0]).not.toBe(firstKeys[0]);
    expect((await cardKeys()).filter(Boolean).some((key) => firstKeys.includes(key))).toBe(false);
    const all = await page.evaluate(async (scope) => {
      let cursor: string | undefined;
      let total = 0;
      const keys: string[] = [];
      do {
        const p = await window.brief.chatThreads({ scope, ...(cursor ? { cursor } : {}) });
        total = p.total;
        if (p.items.length > 20) throw Error('oversized');
        keys.push(...p.items.map((t) => JSON.stringify([t.source, t.accountId, t.nativeConversationId, t.parentId])));
        cursor = p.nextCursor ?? undefined;
      } while (cursor);
      return { total, size: keys.length, unique: new Set(keys).size };
    }, scope);
    expect(all.size).toBe(all.total);
    expect(all.unique).toBe(all.total);
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    const subscriptions = db.prepare('SELECT count(*) FROM slack_threads WHERE subscribed=1').pluck().get();
    db.close();
    const check = new Database(join(profile, 'brief.db'), { readonly: true });
    expect(check.prepare('SELECT count(*) FROM slack_threads WHERE subscribed=1').pluck().get()).toBe(subscriptions);
    check.close();
    await threads.getByTestId('page-next').click();
    const obsolete = page.locator('[data-chat-record]').first();
    await obsolete.hover();
    await obsolete.getByRole('button', { name: 'Show more', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'Open record', exact: true })).toBeVisible();
    // Threads follows the Inbox source choice: Email only holds no thread source, so it reads no feed page.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    const feedReads = (await requests())['brief:chatThreads'] ?? 0;
    await chooseInboxSource(page, /^Email only/);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(page.getByText('Mail threads stay together in their conversation in Inbox.')).toBeVisible();
    await expect(page.locator('.chat-list-card')).toHaveCount(0);
    expect((await requests())['brief:chatThreads'] ?? 0).toBe(feedReads);
    await page.getByRole('button', { name: 'Show Messaging only', exact: true }).click();
    await expect(page).toHaveURL(/#\/inbox\/threads\?.*only=messaging/);
    await expect(page.locator('.chat-list-card')).toHaveCount(20);
    await info.attach('thread-pagination-request-counts', {
      body: JSON.stringify({
        cachedReturn: settled,
        unchangedToggleReads: 0,
        badgeOnlyListReads: 0,
        total: count,
        relevant: all.total,
      }),
      contentType: 'application/json',
    });
  } catch (error) {
    const page = await app?.firstWindow().catch(() => undefined);
    if (page && !page.isClosed()) {
      await info.attach('threads-dom-at-failure', {
        body: await page.locator('body').innerText(),
        contentType: 'text/plain',
      });
      await page.screenshot({ animations: 'disabled', path: info.outputPath('threads-before-close.png') });
    }
    throw error;
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});

/**
 * WS-03 Threads membership (complete-uat-ws03-chat-threads-stars D3) over the dev-only `ws03-threads` Slack corpus
 * (FIXTURE_WS03): authored originals, a Brief Follow of an irrelevant discussion and an Unfollow that outranks a
 * mention arriving on a later check. Nothing here writes to Slack: subscriptions stay as acquired.
 */
test.describe('WS-03 Slack Threads membership', () => {
  // The corpus anchor: today 00:00 UTC, so every fixture timestamp is known here.
  const ANCHOR = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  const tsAgo = (seconds: number): string => `${Math.floor(ANCHOR / 1000) - seconds}.000100`;
  const R3 = tsAgo(4 * 3600),
    R4 = tsAgo(3 * 3600),
    LATE_MENTION = tsAgo(1800);
  const W = FIXTURE_WS03;
  const sql = <T>(profile: string, query: string, ...args: unknown[]): T[] => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(query).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  const launch = (profile: string) => {
    const env = {
      ...process.env,
      BRIEF_SLACK_FIXTURE: '1',
      SLACRAWL_STUB_SCENARIO: 'ws03-threads',
      SLACRAWL_STUB_NOW: String(ANCHOR),
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
    };
    return process.platform === 'win32'
      ? launchServices(profile, env)
      : electron.launch({ args: ['.', '--user-data-dir=' + profile], env });
  };
  async function connect(page: Page, profile: string): Promise<string> {
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1500, height: 900 });
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    // The picker opens when the user chooses it (show-import-progress D7).
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30000 });
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30000 });
    await page.getByTestId(`slack-picker-${W.channel}`).check();
    await page.getByTestId('slack-picker-save').click();
    await expect
      .poll(
        () =>
          sql<{ n: number }>(profile, 'SELECT count(*) n FROM slack_messages WHERE conversation_id=?', W.channel)[0]
            ?.n ?? 0,
        { timeout: 60000 },
      )
      .toBeGreaterThanOrEqual(8);
    const account = sql<{ id: string }>(profile, 'SELECT account_id id FROM slack_accounts')[0]!.id;
    // Message pages can commit before the initial import publishes its completion and count refresh.
    // Establish acquisition readiness before testing the effect and timing of an explicit Unfollow.
    await expect
      .poll(
        () =>
          page.evaluate(async (accountId) => {
            const summary = (await window.brief.inspectionSummaries()).find((row) => row.accountId === accountId);
            return summary?.phase === 'complete' && summary.lastSuccess !== null;
          }, account),
        { timeout: 60000 },
      )
      .toBe(true);
    return account;
  }
  /** The listed Slack discussions of the corpus's channel: parent ts and reasons, read through the feed's IPC. */
  const listed = (page: Page) =>
    page.evaluate(async (channel) => {
      const items = [];
      let cursor: string | undefined;
      do {
        const p = await window.brief.chatThreads({
          scope: { sources: ['slack'], accountIds: [] },
          ...(cursor ? { cursor } : {}),
        });
        items.push(...p.items.filter((t) => t.nativeConversationId === channel).map((t) => [t.parentId, t.reasons]));
        cursor = p.nextCursor ?? undefined;
      } while (cursor);
      return items;
    }, W.channel);
  const subscriptions = (profile: string) =>
    JSON.stringify(sql(profile, 'SELECT conversation_id,thread_ts,subscribed FROM slack_threads ORDER BY 1,2'));

  test('authored original appears only after another person replies', async () => {
    test.setTimeout(120000);
    const ownedProfile = createTestProfile();
    const profile = ownedProfile.profileDir;
    let app: Pick<ElectronApplication, 'firstWindow' | 'evaluate' | 'close'> | undefined;
    try {
      app = await launch(profile);
      const page = await app.firstWindow();
      await connect(page, profile);
      const r2 = tsAgo(5 * 3600);
      await expect.poll(() => listed(page), { timeout: 30000 }).toContainEqual([r2, ['authored']]);
      // The original nobody answered is held but not listed.
      expect(
        sql(profile, 'SELECT ts FROM slack_messages WHERE conversation_id=? AND ts=?', W.channel, tsAgo(6 * 3600)),
      ).toHaveLength(1);
      expect((await listed(page)).map(([parent]) => parent)).not.toContain(tsAgo(6 * 3600));
      await page.evaluate(() => {
        location.hash = '/inbox/threads';
      });
      const card = page.locator('.chat-thread-card', { hasText: W.answered });
      await expect(card.getByTestId('chat-thread-reasons')).toHaveText('You started this discussion');
      await expect(page.locator('.chat-thread-card', { hasText: W.unanswered })).toHaveCount(0);
    } finally {
      await app?.close();
      ownedProfile.cleanup();
    }
  });

  test('Follow includes an irrelevant discussion across relaunch', async () => {
    test.setTimeout(150000);
    const ownedProfile = createTestProfile();
    const profile = ownedProfile.profileDir;
    let app: Pick<ElectronApplication, 'firstWindow' | 'evaluate' | 'close'> | undefined;
    try {
      app = await launch(profile);
      let page = await app.firstWindow();
      const account = await connect(page, profile);
      await expect.poll(() => listed(page), { timeout: 30000 }).toContainEqual([R4, ['mention']]);
      expect((await listed(page)).map(([parent]) => parent)).not.toContain(R3);
      const acquired = subscriptions(profile);
      // The discussion view offers Follow for a discussion Threads does not show.
      await page.evaluate(
        (href) => {
          location.hash = href;
        },
        conversationHref({ source: 'slack', accountId: account, nativeConversationId: W.channel }, undefined, R3),
      );
      const pane = page.getByRole('complementary', { name: 'Thread' });
      const follow = pane.getByRole('button', { name: 'Follow', exact: true });
      await expect(follow).toHaveAttribute('aria-pressed', 'false');
      await follow.click();
      await expect(pane.getByRole('button', { name: 'Unfollow', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(() => listed(page)).toContainEqual([R3, ['followed']]);
      // A route-backed Thread closes in place and can reopen at the same discussion without creating a draft.
      const draftsBefore = sql<{ n: number }>(profile, 'SELECT count(*) n FROM chat_drafts')[0]!.n;
      await pane.getByRole('button', { name: 'Close thread' }).focus();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('complementary', { name: 'Thread' })).toHaveCount(0);
      await expect(page).not.toHaveURL(/parent=/);
      const [firstId, secondId] = await page.evaluate(
        async ({ account, channel, first, second }) => {
          const ref = { source: 'slack' as const, accountId: account, nativeConversationId: channel };
          return Promise.all([window.brief.chatNativeRecord(ref, first), window.brief.chatNativeRecord(ref, second)]);
        },
        { account, channel: W.channel, first: R3, second: R4 },
      );
      expect(firstId).toBeTruthy();
      expect(secondId).toBeTruthy();
      const main = page.locator('.chat-conversation-main .chat-history__list');
      const firstSummary = page.locator(`[data-chat-record="${firstId}"] .reader-discussion button`);
      await firstSummary.scrollIntoViewIfNeeded();
      await firstSummary.click();
      await expect(pane).toHaveCount(1);
      await expect(page).toHaveURL(new RegExp(`parent=${encodeURIComponent(R3)}`));
      const secondSummary = page.locator(`[data-chat-record="${secondId}"] .reader-discussion button`);
      await secondSummary.scrollIntoViewIfNeeded();
      const position = await main.evaluate((node) => node.scrollTop);
      await secondSummary.click();
      await expect(pane).toHaveCount(1);
      await expect(page).toHaveURL(new RegExp(`parent=${encodeURIComponent(R4)}`));
      await pane.getByRole('button', { name: 'Close thread' }).click();
      await expect(pane).toHaveCount(0);
      await expect(secondSummary).toBeFocused();
      await expect
        .poll(() => main.evaluate((node, before) => Math.abs(node.scrollTop - before), position))
        .toBeLessThanOrEqual(1);

      await secondSummary.click();
      await expect(pane).toHaveCount(1);
      const mainColumn = page.locator('.chat-conversation-main');
      await mainColumn.evaluate((node) => node.setAttribute('data-fixture-mounted', 'true'));
      await page.setViewportSize({ width: 390, height: 760 });
      await expect(pane).toBeVisible();
      await expect(mainColumn).toBeHidden();
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(mainColumn).toBeVisible();
      await expect(mainColumn).toHaveAttribute('data-fixture-mounted', 'true');
      await pane.getByRole('button', { name: 'Close thread' }).click();
      await expect(pane).toHaveCount(0);
      expect(sql<{ n: number }>(profile, 'SELECT count(*) n FROM chat_drafts')[0]!.n).toBe(draftsBefore);
      expect(subscriptions(profile)).toBe(acquired);
      await app.close();
      app = await launch(profile);
      page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      await expect.poll(() => listed(page), { timeout: 30000 }).toContainEqual([R3, ['followed']]);
      await page.evaluate(() => {
        location.hash = '/inbox/threads';
      });
      await expect(
        page.locator('.chat-thread-card', { hasText: W.irrelevant }).getByTestId('chat-thread-reasons'),
      ).toHaveText('Followed in Brief');
      expect(subscriptions(profile)).toBe(acquired);
    } finally {
      await app?.close();
      ownedProfile.cleanup();
    }
  });

  test('Unfollow hides a discussion even after a new mention on the next check', async ({}, info) => {
    test.setTimeout(150000);
    const ownedProfile = createTestProfile();
    const profile = ownedProfile.profileDir;
    let app: Pick<ElectronApplication, 'firstWindow' | 'evaluate' | 'close'> | undefined;
    try {
      app = await launch(profile);
      const page = await app.firstWindow();
      const account = await connect(page, profile);
      await expect.poll(() => listed(page), { timeout: 30000 }).toContainEqual([R4, ['mention']]);
      await page.evaluate(() => {
        location.hash = '/inbox/threads';
      });
      // The Threads count of the Inbox View selector.
      const count = async (): Promise<number> => (await inboxViewCount(page, 'Threads')) ?? 0;
      const card = page.locator('.chat-thread-card', { hasText: W.mentioned });
      await expect(card.getByTestId('chat-thread-reasons')).toHaveText('Mentions you');
      await expect.poll(count).toBeGreaterThan(0);
      const before = await count();
      const mentionHeldAtUnfollow =
        sql(profile, 'SELECT 1 FROM slack_messages WHERE conversation_id=? AND ts=?', W.channel, LATE_MENTION).length >
        0;
      const acquired = subscriptions(profile);
      await card.getByRole('button', { name: 'Unfollow', exact: true }).click();
      await expect(card).toHaveCount(0);
      // Its unread replies leave the badge with it.
      await expect.poll(count).toBe(before - 1);
      // Refresh: the next check brings a reply in R4 that mentions the user.
      await page.evaluate(async (accountId) => {
        const picker = await window.brief.getSlackPicker(accountId);
        await window.brief.setSlackSelection(
          accountId,
          picker.rows.map((c) => ({ conversationId: c.conversationId, selected: c.selected })),
        );
      }, account);
      await expect
        .poll(
          () =>
            sql(profile, 'SELECT 1 FROM slack_messages WHERE conversation_id=? AND ts=?', W.channel, LATE_MENTION)
              .length,
          {
            timeout: 60000,
          },
        )
        .toBe(1);
      await page.evaluate(() => {
        location.hash = '/inbox';
      });
      await page.evaluate(() => {
        location.hash = '/inbox/threads';
      });
      await expect(page.locator('.chat-thread-card').first()).toBeVisible();
      await expect(page.locator('.chat-thread-card', { hasText: W.mentioned })).toHaveCount(0);
      expect((await listed(page)).map(([parent]) => parent)).not.toContain(R4);
      await expect.poll(count).toBe(before - 1);
      // Still readable in its conversation, and Slack's subscriptions are as acquired.
      const history = await page.evaluate((request) => window.brief.chatHistory(request), {
        conversation: { source: 'slack' as const, accountId: account, nativeConversationId: W.channel },
        parentId: R4,
        limit: 50,
      });
      expect(history.messages.some((m) => m.nativeId === LATE_MENTION)).toBe(true);
      expect(subscriptions(profile)).toBe(acquired);
      await info.attach('ws03-unfollow', {
        body: JSON.stringify({ badgeBefore: before, mentionHeldAtUnfollow }),
        contentType: 'application/json',
      });
    } finally {
      await app?.close();
      ownedProfile.cleanup();
    }
  });
});
