/**
 * Every catalog destination of the fixture Slack web client has an independently specified expected label, on the
 * browser path with fixture pages (add-browser-session-sources task 17.5, e2e/helpers/slackBrowserFixture.ts). No
 * channel is chosen: only the DMs import history, so the channels are named from the catalog alone.
 */
import { test, expect, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { conversationHref, type SourceConversation } from '../src/shared/web/chat';
import {
  SLACK_ACME,
  chooseSlackConversations,
  connectSlackFixture,
  launchSlackFixture,
  slackAccountId,
} from './helpers/slackBrowserFixture';

test('catalog-only Slack names cover every conversation, Favorites and history without unrelated profile imports or toggle rereads', async ({}, info) => {
  test.setTimeout(240_000);
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'brief-catalog-labels-')));
  let app: ElectronApplication | undefined;
  const expected = new Map<string, string>([
    ['C1001', 'general'],
    ['C1002', 'random'],
    ['D1001', 'Ana Costa'],
    ['D1002', 'Slackbot'],
  ]);
  const sql = <T>(query: string): T[] => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(query).all() as T[];
    } finally {
      db.close();
    }
  };
  try {
    const launched = await launchSlackFixture(profile);
    app = launched.app;
    const page = launched.page;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await connectSlackFixture(app, page, profile, SLACK_ACME);
    await chooseSlackConversations(page, slackAccountId(profile, SLACK_ACME), []);
    // The DM's author gets her profile from the import.
    await expect
      .poll(() => sql<{ n: number }>("SELECT count(*) n FROM slack_profiles WHERE user_id='U0002'")[0]?.n, {
        timeout: 120_000,
      })
      .toBe(1);
    // Await this committed run; catalog-only histories intentionally leave coverage incomplete.
    await expect
      .poll(
        () =>
          sql<{ status: string }>(
            "SELECT c.ingestion_status status FROM source_connections c JOIN source_accounts a ON a.id=c.account_id WHERE a.source='slack'",
          ).map((connection) => connection.status),
        { timeout: 120_000 },
      )
      .toEqual(['completed']);
    // Canonical Contact card names outrank profile handles once projection commits.
    await expect
      .poll(() => sql<{ n: number }>("SELECT count(*) n FROM contacts WHERE display_name='Ana Costa'")[0]?.n, {
        timeout: 60_000,
      })
      .toBe(1);
    await expect
      .poll(
        () => sql<{ n: number }>("SELECT count(*) n FROM source_projection_work WHERE target_id='contacts'")[0]?.n,
        { timeout: 60_000 },
      )
      .toBe(0);
    const scope = { sources: ['slack' as const], accountIds: [] };
    const all = await page.evaluate(async (scope) => {
      const rows: SourceConversation[] = [];
      let cursor: string | null = null;
      do {
        const p = await window.brief.chatConversations({ scope, order: 'alphabetical', ...(cursor ? { cursor } : {}) });
        if (p.items.length > 50) throw Error('unbounded catalog page');
        rows.push(...p.items);
        cursor = p.nextCursor;
      } while (cursor);
      return rows;
    }, scope);
    expect(new Map(all.map((c) => [c.nativeConversationId, c.label]))).toEqual(expected);
    // Rui writes only in #random, which is not chosen: no profile of his is imported, and no channel history is.
    expect(sql("SELECT * FROM slack_profiles WHERE user_id='U0003'")).toEqual([]);
    expect(sql("SELECT * FROM slack_messages WHERE conversation_id IN ('C1001','C1002')")).toEqual([]);

    // A starred conversation with no imported history is listed without Show more.
    await expect(page.getByTestId('chat-favorite-list').getByRole('link', { name: /general/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show more favorites', exact: true })).toHaveCount(0);
    await expect(
      page
        .getByTestId('chat-recent-list')
        .locator('[data-conversation-kind="direct"]')
        .first()
        .locator('.brief-icon')
        .first(),
    ).toHaveText('person');
    const star = all.find((c) => c.nativeConversationId === 'C1001')!;
    await page.evaluate((href) => {
      location.hash = href;
    }, conversationHref(star));
    await expect(page.getByTestId('chat-history')).toBeVisible();
    await expect(page.locator('.chat-conversation-header h1').filter({ hasText: 'general' })).toBeVisible();

    // A committed metadata-only change while Brief is selected refreshes cached Favorites and sorted catalog pages.
    await page.getByRole('link', { name: 'Knowledge', exact: true }).click();
    const account = all[0]!.accountId;
    await app.evaluate(({ BrowserWindow, app }, account) => {
      const require = process.getBuiltinModule('module').createRequire(process.cwd() + '/package.json');
      const DB = require('better-sqlite3');
      const db = new DB(require('node:path').join(app.getPath('userData'), 'brief.db'));
      try {
        db.prepare(
          "UPDATE slack_conversations SET name='general-renamed' WHERE account_id=? AND conversation_id='C1001'",
        ).run(account);
      } finally {
        db.close();
      }
      for (const win of BrowserWindow.getAllWindows())
        win.webContents.send('brief:chat-catalog-changed', {
          sequence: 100000,
          kind: 'catalog',
          accountIds: [account],
        });
    }, account);
    await expect(page.getByTestId('chat-favorite-list').locator('a[href*="/C1001?"]')).toContainText('general-renamed');
    await expect(page.locator('.chat-rail-body section[aria-busy="true"]')).toHaveCount(0);
    expect(
      (await page.evaluate((scope) => window.brief.chatFavorites({ scope }), scope)).items.find(
        (f) => f.target.kind === 'conversation' && f.target.conversation.nativeConversationId === 'C1001',
      )?.label,
    ).toBe('general-renamed');
    // Count real reader IPC only after settling acquisition. Toggle-only reads must remain zero.
    await app.evaluate(({ ipcMain }) => {
      const counts: Record<string, number> = {};
      Object.assign(globalThis, { catalogNamingCounts: counts });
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
    for (let i = 0; i < 3; i++) {
      await page.getByRole('link', { name: 'Knowledge', exact: true }).click();
    }
    expect(
      await app.evaluate(
        () => (globalThis as unknown as { catalogNamingCounts: Record<string, number> }).catalogNamingCounts,
      ),
    ).toEqual({});
    await info.attach('full-catalog-naming-audit', {
      body: JSON.stringify({
        catalogDestinations: expected.size,
        independentlyExpectedLabels: expected.size,
        starredZeroMessage: true,
        unrelatedProfileImported: false,
        toggleOnlyReads: 0,
      }),
      contentType: 'application/json',
    });
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
