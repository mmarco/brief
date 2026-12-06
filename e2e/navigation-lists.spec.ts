import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { conversationHref } from '../src/shared/web/chat';
import { launchServices } from './helpers/launchServices';
import { openSettings } from './helpers/settings';

const history = (page: Page) => page.getByTestId('navigation-history');
const back = (page: Page) => history(page).getByRole('button', { name: /^Back(?: to |$)/ });
const forward = (page: Page) => history(page).getByRole('button', { name: /^Forward(?: to |$)/ });
const hash = (page: Page) => page.evaluate(() => location.hash);
const rowGeometry = (row: Locator) =>
  row.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const scrollers: Array<{
      className: string;
      top: number;
      scrollTop: number;
      clientHeight: number;
      scrollHeight: number;
    }> = [];
    for (let node = element.parentElement; node; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight + 1) {
        scrollers.push({
          className: node.className,
          top: node.getBoundingClientRect().top,
          scrollTop: node.scrollTop,
          clientHeight: node.clientHeight,
          scrollHeight: node.scrollHeight,
        });
      }
    }
    return { y: rect.top, height: rect.height, scrollers, documentScrollTop: document.scrollingElement?.scrollTop };
  });

test('filtered Search and a Contact conversation restore the result, message tab, and reading position', async () => {
  test.skip(process.platform !== 'darwin', 'Apple Contacts and iMessage fixtures are macOS-only');
  test.setTimeout(180_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-navigation-lists-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile, {
      BRIEF_CONTACTS_FIXTURE: '1',
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_IMESSAGE_FIXTURE: '1',
      BRIEF_IMSG_BINARY: resolve('seeds/imsg-fixture/imsg-stub.sh'),
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
      BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1280, height: 860 });
    for (const source of ['apple-contacts', 'imessage', 'gmail'] as const) {
      const result = await page.evaluate((kind) => window.brief.connectConnector(kind), source);
      expect(result.status, `${source}: ${result.error ?? ''}`).toBe('connected');
    }
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'imessage')?.count,
          ),
        { timeout: 60_000 },
      )
      .toBeGreaterThan(25);

    await page.evaluate(() => {
      location.hash = '/search?q=fixture';
    });
    await expect(page.locator('.top-bar .search-bar__input')).toHaveValue('fixture');
    await page.getByTestId('search-tab-messages').click();
    await expect.poll(() => hash(page)).toBe('#/search?q=fixture&in=messages');
    const result = page.locator('.search-panel--full .search-row--content[data-source="imessage"]').first();
    await expect(result).toBeVisible({ timeout: 30_000 });
    const resultHref = await result.getAttribute('href');
    expect(resultHref).toBeTruthy();
    await result.click();
    await expect(page.getByTestId('content-body')).toBeVisible();
    const person = page.locator('a.content-inspector__person').first();
    await expect(person).toBeVisible();
    await person.click();
    await expect(page.getByTestId('people-detail-page')).toBeVisible();
    await expect(back(page)).toBeEnabled();

    const messages = page.getByRole('tablist', { name: 'Show sources' }).getByRole('tab', { name: /^Messages/ });
    await messages.click();
    await expect(messages).toHaveAttribute('aria-selected', 'true');
    // Messages rows render as source messages; each opens its record from its own message menu.
    const contactRecord = page
      .getByTestId('contact-history')
      .locator('.contact-conversation__source-message')
      .filter({ has: page.getByRole('button', { name: 'Show more', exact: true }) })
      .last();
    // Hover retries a recycled virtual row and scrolls it atomically before its ID is captured.
    await contactRecord.hover();
    const recordId = await contactRecord.getAttribute('data-row-id');
    expect(recordId).toBeTruthy();
    await contactRecord.getByRole('button', { name: 'Show more', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Open record', exact: true }).click();
    await expect(page.getByTestId('content-body')).toBeVisible();
    await expect(back(page)).toHaveAccessibleName(/Back to /);
    await back(page).click();
    await expect(page.getByTestId('people-detail-page')).toBeVisible();
    await expect(messages).toHaveAttribute('aria-selected', 'true');
    const restoredRecord = page.locator(`[data-row-id="${recordId}"]`);
    await expect(restoredRecord).toBeInViewport();
    await expect.poll(() => restoredRecord.evaluate((row) => row.contains(document.activeElement))).toBe(true);
    await expect(forward(page)).toBeEnabled();

    await back(page).click();
    await expect(page.getByTestId('content-body')).toBeVisible();
    await back(page).click();
    await expect.poll(() => hash(page)).toBe('#/search?q=fixture&in=messages');
    await expect(page.locator('.top-bar .search-bar__input')).toHaveValue('fixture');
    await expect(page.getByTestId('search-tab-messages')).toHaveAttribute('aria-selected', 'true');
    const restoredResult = page.locator(`.search-panel--full a.search-row--content[href="${resultHref}"]`);
    await expect(restoredResult).toBeVisible();
    await expect(restoredResult).toBeFocused();
    await forward(page).click();
    await expect(page.getByTestId('content-body')).toBeVisible();
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      expect(db.prepare("SELECT count(*) FROM chat_messages WHERE role='user'").pluck().get()).toBe(0);
    } finally {
      db.close();
    }
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('Chat keeps an older loaded window across Open record and local Reply', async () => {
  test.skip(process.platform !== 'darwin', 'The Slack fixture runs in the macOS dev app');
  test.setTimeout(150_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-navigation-chat-'));
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_SLACK_FIXTURE: '1',
        SLACRAWL_STUB_NOW: String(Math.floor(Date.now() / 86400000) * 86400000),
        BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
        BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1280, height: 860 });
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    // The picker opens when the user chooses it (show-import-progress D7).
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('slack-picker-C3ENG').check();
    await page.getByTestId('slack-picker-save').click();
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'slack')?.count,
          ),
        { timeout: 60_000 },
      )
      .toBeGreaterThan(25);
    const conversations = await page.evaluate(
      async () => (await window.brief.chatConversations({ scope: { sources: ['slack'], accountIds: [] } })).items,
    );
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    const busiest = db
      .prepare(
        "SELECT conversation_id, count(*) n FROM slack_messages WHERE conversation_id='C3ENG' GROUP BY conversation_id",
      )
      .get() as { conversation_id: string; n: number } | undefined;
    db.close();
    expect(busiest?.n).toBeGreaterThan(25);
    const conversation = conversations.find((item) => item.nativeConversationId === busiest?.conversation_id);
    expect(conversation).toBeTruthy();
    await app.evaluate(({ ipcMain }) => {
      const channel = 'brief:chatHistory';
      const handlers = (
        ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> }
      )._invokeHandlers;
      const original = handlers.get(channel);
      if (!original) throw new Error('Missing chat history handler');
      const reads: Array<{ limit: number; count: number }> = [];
      (globalThis as unknown as { navigationChatReads: typeof reads }).navigationChatReads = reads;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (...args) => {
        const transport = args[1] as { __briefRead?: { args: unknown[] } };
        const request = (transport.__briefRead ? transport.__briefRead.args[0] : transport) as { limit?: number };
        const result = (await original(...args)) as { messages: unknown[] };
        reads.push({ limit: request.limit ?? 0, count: result.messages.length });
        return result;
      });
    });
    await page.evaluate((href) => {
      location.hash = href;
    }, conversationHref(conversation!));
    await expect(page.getByTestId('chat-history')).toBeVisible();
    await page.getByRole('button', { name: 'Load older', exact: true }).click();
    await expect(page.locator('.chat-history__boundary').first()).toContainText('50 of');

    let previousId: string | undefined;
    let stableId: string | undefined;
    await expect
      .poll(async () => {
        const candidate = await page
          .getByTestId('chat-history')
          .locator('[data-chat-record]')
          .evaluateAll((nodes) => {
            const view = document.querySelector('[data-testid="chat-history"]')!.getBoundingClientRect();
            return nodes
              .map((node) => ({ id: (node as HTMLElement).dataset.chatRecord, box: node.getBoundingClientRect() }))
              .filter(({ box }) => box.top >= view.top + 12 && box.bottom <= view.bottom - 12)
              .sort(
                (a, b) =>
                  Math.abs((a.box.top + a.box.bottom) / 2 - (view.top + view.bottom) / 2) -
                  Math.abs((b.box.top + b.box.bottom) / 2 - (view.top + view.bottom) / 2),
              )[0]?.id;
          });
        if (candidate && candidate === previousId) stableId = candidate;
        previousId = candidate;
        return stableId;
      })
      .toBeTruthy();
    const recordId = stableId!;
    const record = page.getByTestId('chat-history').locator(`[data-chat-record="${recordId}"]`);
    await record.hover();
    await record.getByRole('button', { name: 'Show more', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Open record', exact: true }).click();
    await expect(page.getByTestId('content-body')).toBeVisible();
    await back(page).click();
    await expect(page.getByTestId('chat-history')).toBeVisible();
    await expect(page.locator('.chat-history__boundary').first()).toContainText('50 of');
    const restored = page.getByTestId('chat-history').locator(`[data-chat-record="${recordId}"]`);
    await expect(restored).toBeVisible();
    await restored.hover();
    await restored.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Reply message' })).toBeFocused();
    await expect(page.getByRole('complementary', { name: 'Thread' })).toBeVisible();
    await expect(page.getByTestId('chat-history')).toBeVisible();
    await expect(page.locator('.chat-history__boundary').first()).toContainText('50 of');
    await expect(back(page)).toBeDisabled();
    await expect(forward(page)).toBeEnabled();
    const reads = await app.evaluate(
      () =>
        (globalThis as unknown as { navigationChatReads: Array<{ limit: number; count: number }> }).navigationChatReads,
    );
    expect(reads.length).toBeGreaterThan(2);
    expect(reads.every((read) => read.limit > 0 && read.limit <= 50 && read.count <= 50)).toBe(true);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});

test('Inbox keeps an expanded older reply window through record and Reply drill-downs', async () => {
  test.skip(process.platform !== 'darwin', 'The Slack fixture runs in the macOS dev app');
  test.setTimeout(180_000);
  const profile = mkdtempSync(join(tmpdir(), 'brief-navigation-inbox-'));
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_SLACK_FIXTURE: '1',
        SLACRAWL_STUB_SCENARIO: 'inbox-conversations',
        BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
        BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1280, height: 860 });
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    // The picker opens when the user chooses it (show-import-progress D7).
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 90_000 });
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 90_000 });
    await page.getByTestId('slack-picker-save').click();
    await expect
      .poll(
        () => {
          const db = new Database(join(profile, 'brief.db'), { readonly: true });
          try {
            return db
              .prepare('SELECT count(*) FROM slack_accounts WHERE first_import_done_at IS NOT NULL')
              .pluck()
              .get() as number;
          } finally {
            db.close();
          }
        },
        { timeout: 90_000 },
      )
      .toBe(1);
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    const native = db
      .prepare("SELECT record_id id, account_id account FROM slack_messages WHERE normalized_preview='Inbox reply 1.1'")
      .get() as { id: string; account: string } | undefined;
    db.close();
    expect(native).toBeTruthy();
    await app.evaluate(({ ipcMain }) => {
      const channel = 'brief:inboxChatHistory';
      const handlers = (
        ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> }
      )._invokeHandlers;
      const original = handlers.get(channel);
      if (!original) throw new Error('Missing Inbox chat history handler');
      const reads: Array<{
        parentId: string | null;
        limit: number;
        count: number;
        direction: string | null;
        ids: string[];
      }> = [];
      (globalThis as unknown as { navigationInboxReads: typeof reads }).navigationInboxReads = reads;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (...args) => {
        const transport = args[1] as { __briefRead?: { args: unknown[] } };
        const request = (transport.__briefRead ? transport.__briefRead.args[0] : transport) as {
          parentId?: string;
          limit?: number;
          direction?: string;
        };
        const result = (await original(...args)) as { history: { messages: Array<{ id: string }> } };
        reads.push({
          parentId: request.parentId ?? null,
          limit: request.limit ?? 0,
          count: result.history.messages.length,
          direction: request.direction ?? null,
          ids: result.history.messages.map((message) => message.id),
        });
        return result;
      });
    });
    await page.evaluate(
      (route) => {
        location.hash = route;
      },
      `/inbox?source=slack&account=${encodeURIComponent(native!.account)}&record=${encodeURIComponent(native!.id)}`,
    );
    // A Slack reply summary opens the shared Thread, and in Inbox the Thread replaces the channel in the reader
    // column; its Back control names the channel (dock-assistant-beside-search, inbox-conversations). The target is
    // a thread reply, so its Thread opens first.
    const pane = page.getByRole('complementary', { name: 'Thread' });
    const backToChannel = pane.getByRole('button', { name: /^Back to / });
    const channel = page.getByTestId('inbox-chat-history');
    await expect(pane).toBeVisible();
    await expect(
      pane.locator(`[data-inbox-message="${native!.id}"] [data-testid="inbox-attention-marker"]`),
    ).toBeVisible();
    await expect(channel).toBeHidden();
    await backToChannel.click();
    await expect(pane).toHaveCount(0);
    await expect(channel).toBeVisible();
    const disclosure = channel.locator('.inbox-reply-toggle').filter({ hasText: '120 replies' });
    const findDisclosure = async () => {
      await page.locator('.inbox-chat-history > .inbox-history-list').hover({ position: { x: 12, y: 12 } });
      await page.mouse.wheel(0, -1);
      await page.locator('.inbox-chat-history > .inbox-history-list').evaluate((el) => {
        el.scrollTop = 0;
      });
      await expect
        .poll(
          () =>
            page.locator('.inbox-chat-history > .inbox-history-list').evaluate((el) => {
              const target = [...el.querySelectorAll<HTMLElement>('.inbox-reply-toggle')].find((node) =>
                node.textContent?.includes('120 replies'),
              );
              if (!target) {
                el.scrollTop += el.clientHeight * 0.7;
                return false;
              }
              const box = target.getBoundingClientRect(),
                view = el.getBoundingClientRect();
              if (box.top >= view.top && box.bottom <= view.bottom) return true;
              el.scrollTop += box.top - view.top - el.clientHeight / 2;
              return false;
            }),
          { timeout: 15_000 },
        )
        .toBe(true);
    };
    await findDisclosure();
    await disclosure.click();
    await expect(pane).toBeVisible();
    await expect(channel).toBeHidden();
    const thread = pane.getByTestId('inbox-thread-history');
    const loadEarlier = thread.getByRole('button', { name: 'Load earlier', exact: true });
    await expect(loadEarlier).toBeVisible();
    await loadEarlier.click();
    await expect
      .poll(async () => {
        const reads = await app!.evaluate(
          () =>
            (
              globalThis as unknown as {
                navigationInboxReads: Array<{ parentId: string | null; direction: string | null }>;
              }
            ).navigationInboxReads,
        );
        return reads.some((read) => read.parentId !== null && read.direction === 'older');
      })
      .toBe(true);
    const olderIds = await app.evaluate(() =>
      (
        globalThis as unknown as {
          navigationInboxReads: Array<{ parentId: string | null; direction: string | null; ids: string[] }>;
        }
      ).navigationInboxReads.flatMap((read) => (read.parentId !== null && read.direction === 'older' ? read.ids : [])),
    );
    const recordId = olderIds[0];
    expect(recordId).toBeTruthy();
    const record = thread.locator(`[data-chat-record="${recordId}"]`);
    let previousGeometry: string | null = null;
    await expect
      .poll(
        async () => {
          const geometry = await page.evaluate(
            ({ id }) => {
              const wrapper = document.querySelector<HTMLElement>('.chat-thread-pane');
              const nested = wrapper?.querySelector<HTMLElement>('.inbox-history-list');
              const node = [...(wrapper?.querySelectorAll<HTMLElement>('[data-chat-record]') ?? [])].find(
                (element) => element.dataset.chatRecord === id,
              );
              if (!node) {
                if (nested) nested.scrollTop = 0;
                return null;
              }
              if (getComputedStyle(node).visibility === 'hidden') return null;
              let visible = true;
              for (let parent = node.parentElement; parent; parent = parent.parentElement) {
                if (!parent.classList.contains('inbox-history-list')) continue;
                const box = node.getBoundingClientRect(),
                  view = parent.getBoundingClientRect();
                if (box.top < view.top + 8 || box.bottom > view.bottom - 8) {
                  parent.scrollTop += (box.top + box.bottom - view.top - view.bottom) / 2;
                  visible = false;
                }
              }
              if (!visible) return null;
              const box = node.getBoundingClientRect();
              return [box.x, box.y, box.width, box.height].map(Math.round).join(':');
            },
            { id: recordId! },
          );
          const settled = geometry !== null && geometry === previousGeometry;
          previousGeometry = geometry;
          return settled;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(olderIds).toContain(recordId);
    await record.hover();
    const anchorGeometry = await rowGeometry(record);
    await record.getByRole('button', { name: 'Show more', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Open record', exact: true }).click();
    await expect(page.getByTestId('content-body')).toBeVisible();
    await back(page).click();
    // Back restores the open Thread with its loaded older window (app-navigation-history: expanded IDs and window).
    await expect(pane).toBeVisible();
    const restoredThread = pane.getByTestId('inbox-thread-history');
    const restored = restoredThread.locator(`[data-chat-record="${recordId}"]`);
    await expect(restored).toBeVisible();
    try {
      await expect
        .poll(async () => {
          const box = await restored.boundingBox();
          return box ? Math.abs(box.y - anchorGeometry.y) : Number.POSITIVE_INFINITY;
        })
        .toBeLessThan(80);
    } catch (error) {
      await test.info().attach('inbox-anchor-geometry', {
        body: JSON.stringify(
          {
            before: anchorGeometry,
            after: await rowGeometry(restored),
          },
          null,
          2,
        ),
        contentType: 'application/json',
      });
      throw error;
    }
    await expect(channel).toBeHidden();
    await restored.hover();
    await restored.getByRole('button', { name: 'Reply', exact: true }).click();
    // Reply stays in the Inbox reader: the Thread's field takes focus and is named "Reply in thread…"
    // (inbox-conversations).
    const box = page.getByRole('region', { name: 'Reply box', exact: true });
    await expect(box.getByRole('textbox', { name: 'Reply message' })).toBeFocused();
    await expect(box.getByRole('textbox', { name: 'Reply message' })).toHaveAttribute(
      'placeholder',
      'Reply in thread…',
    );
    await expect(pane).toBeVisible();
    await expect(restoredThread.locator(`[data-chat-record="${recordId}"]`)).toBeVisible();
    const reads = await app.evaluate(
      () =>
        (
          globalThis as unknown as {
            navigationInboxReads: Array<{
              parentId: string | null;
              limit: number;
              count: number;
              direction: string | null;
            }>;
          }
        ).navigationInboxReads,
    );
    expect(reads.some((read) => read.parentId !== null && read.direction === 'older')).toBe(true);
    expect(reads.every((read) => read.limit > 0 && read.limit <= 50 && read.count <= 50)).toBe(true);
  } finally {
    await app?.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
