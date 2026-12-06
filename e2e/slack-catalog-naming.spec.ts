/** Every fixture catalog destination has an independently specified expected label. */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openSettings } from './helpers/settings';
import { conversationHref, type SourceConversation } from '../src/shared/web/chat';
import { FIXTURE_CONVERSATIONS as C } from '../src/connectors/slack/fixture-core.mjs';
test('catalog-only Slack names cover every page, Favorites and history without unrelated profile imports or toggle rereads', async ({}, info) => {
  test.setTimeout(180000);
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'brief-catalog-labels-')));
  let app: ElectronApplication | undefined;
  const expected = new Map<string, string>([
    [C.dm, 'Anna Lopez'],
    [C.group, 'Anna, Dev'],
    [C.design, 'design'],
    [C.random, 'random'],
    [C.eng, 'eng'],
    [C.announcements, 'announcements'],
    ['DNATIVEONLY', 'Native Only Partner'],
    ['GPARTIAL', 'Catalog01, UMISSING'],
    ['GMISSING', 'UMISSING'],
    ['GUNKNOWN', 'GUNKNOWN'],
    ['GCUSTOM', 'Custom Group'],
  ]);
  for (let i = 1; i <= 55; i++) expected.set(`GCATALOG${i}`, `Catalog${String(i).padStart(2, '0')}`);
  const sql = <T>(query: string): T[] => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(query).all() as T[];
    } finally {
      db.close();
    }
  };
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_SLACK_FIXTURE: '1',
        SLACRAWL_STUB_SCENARIO: 'catalog-naming',
        BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    // The picker opens when the user chooses it (show-import-progress D7).
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30000 });
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30000 });
    await page.getByTestId('slack-picker-save').click();
    await expect
      .poll(() => sql<{ n: number }>("SELECT count(*) n FROM slack_profiles WHERE user_id='UNATIVEONLY'")[0]?.n, {
        timeout: 60000,
      })
      .toBe(1);
    // Projection can briefly empty while acquisition still commits catalog changes.
    // Await this committed run; catalog-only histories intentionally leave coverage incomplete.
    await expect
      .poll(
        () =>
          sql<{ status: string }>(
            "SELECT c.ingestion_status status FROM source_connections c JOIN source_accounts a ON a.id=c.account_id WHERE a.source='slack'",
          ).map((connection) => connection.status),
        { timeout: 60000 },
      )
      .toEqual(['completed']);
    // Canonical Contact card names outrank profile handles once projection commits.
    await expect
      .poll(
        () =>
          sql<{ n: number }>("SELECT count(*) n FROM contacts WHERE display_name IN ('Anna Lopez','Dev Patel')")[0]?.n,
        { timeout: 60000 },
      )
      .toBe(2);
    await expect
      .poll(
        () => sql<{ n: number }>("SELECT count(*) n FROM source_projection_work WHERE target_id='contacts'")[0]?.n,
        { timeout: 60000 },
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
    expect(sql("SELECT * FROM slack_profiles WHERE user_id='UUNRELATED'")).toEqual([]);
    expect(
      sql("SELECT * FROM slack_messages WHERE conversation_id LIKE 'GCATALOG%' OR conversation_id='DNATIVEONLY'"),
    ).toEqual([]);

    await expect(page.getByRole('link', { name: 'Manage favorites', exact: true })).toHaveCount(0);
    // REV-19: a starred conversation with no imported history is listed without Show more.
    await expect(page.getByTestId('chat-favorite-list').getByRole('link', { name: /Catalog01/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show more favorites', exact: true })).toHaveCount(0);
    expect(
      await page
        .getByTestId('chat-favorite-list')
        .getByRole('link', { name: /Catalog01/ })
        .locator('.brief-icon')
        .first()
        .textContent(),
    ).toBe('group');
    await expect(
      page
        .getByTestId('chat-recent-list')
        .locator('[data-conversation-kind="direct"]')
        .first()
        .locator('.brief-icon')
        .first(),
    ).toHaveText('person');
    await page.getByRole('button', { name: 'Show all conversations', exact: true }).click();
    await expect(page.getByRole('button', { name: 'More conversations', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'More conversations', exact: true }).scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'More conversations', exact: true }).click();
    await expect(page.getByRole('button', { name: 'More conversations', exact: true })).toHaveCount(0);
    const star = all.find((c) => c.nativeConversationId === 'GCATALOG1')!;
    await page.evaluate((href) => {
      location.hash = href;
    }, conversationHref(star));
    await expect(page.getByTestId('chat-history')).toBeVisible();
    await expect(page.locator('.chat-conversation-header h1').filter({ hasText: 'Catalog01' })).toBeVisible();
    // A committed metadata-only change while Brief is selected refreshes cached Favorites and sorted catalog pages.
    await page.getByRole('link', { name: 'Knowledge', exact: true }).click();
    const account = all[0]!.accountId;
    await app.evaluate(({ BrowserWindow, app }, account) => {
      const require = process.getBuiltinModule('module').createRequire(process.cwd() + '/package.json');
      const DB = require('better-sqlite3');
      const db = new DB(require('node:path').join(app.getPath('userData'), 'brief.db'));
      try {
        db.prepare(
          "UPDATE slack_conversations SET member_ids_json='[\"UCATALOG2\"]' WHERE account_id=? AND conversation_id='GCATALOG1'",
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

    await expect(
      page
        .getByTestId('shell-sidebar')
        .getByRole('link', { name: /Catalog02/ })
        .first(),
    ).toBeVisible();
    await expect(page.getByTestId('chat-favorite-list').locator('a[href*="/GCATALOG1?"]')).toContainText('Catalog02');
    await expect(page.locator('.chat-rail-body section[aria-busy="true"]')).toHaveCount(0);
    expect(
      (await page.evaluate((scope) => window.brief.chatFavorites({ scope }), scope)).items.find(
        (f) => f.target.kind === 'conversation' && f.target.conversation.nativeConversationId === 'GCATALOG1',
      )?.label,
    ).toBe('Catalog02');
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
        nativeOnlyProfileImported: true,
        genuineMissingProfile: true,
        toggleOnlyReads: 0,
      }),
      contentType: 'application/json',
    });
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
