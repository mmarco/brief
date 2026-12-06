/**
 * An explicit Search shortcut sends its query once. Refinement, Assistant resume,
 * reload and navigation do not send it. The scripted Bonsai backend counts requests.
 */
import { expect, test, type Page } from '@playwright/test';
import { LAB_KEYWORD, LAB_NOTE, createAskLab } from './helpers/askLab';
import { text, type ChatRequest } from './helpers/scriptedModel';

/**
 * Answers started: requests that carry tools and end with a user turn (the question arrives wrapped with Brief's
 * context snapshot, so it is matched by inclusion; a later tool round ends with a tool result instead).
 */
const asked = (requests: ChatRequest[], question?: string): number =>
  requests.filter(
    (r) =>
      r.tools?.length &&
      r.messages.at(-1)?.role === 'user' &&
      (question === undefined || (r.messages.at(-1)?.content ?? '').includes(question)),
  ).length;
const hash = (page: Page) => page.evaluate(() => location.hash);

test('Search hands its query to Ask once; navigation and reopening send nothing', async () => {
  test.setTimeout(180_000);
  const lab = await createAskLab();
  lab.model.script(() => text('Handoff answer.'));
  try {
    const page = await lab.launch();
    await page.setViewportSize({ width: 1280, height: 860 });
    await lab.connect();
    await lab.selectBackend('llamacpp');
    const id = lab.idOf(LAB_NOTE)!;
    await expect
      .poll(
        async () =>
          (await page.evaluate((q) => window.brief.search(q), LAB_KEYWORD)).sourceHits?.some((h) => h.recordId === id),
        { timeout: 60_000 },
      )
      .toBe(true);
    const chats = () => lab.count('SELECT count(*) n FROM chats');
    let chatId = '';

    await test.step('opening Assistant preserves Search; the shortcut sends once', async () => {
      await page.evaluate((q) => {
        location.hash = `/search?q=${encodeURIComponent(q)}`;
      }, LAB_KEYWORD);
      await expect(page.locator('.search-panel--full .search-row').first()).toBeVisible({ timeout: 30_000 });
      await page.getByRole('button', { name: 'Assistant', exact: true }).click();
      const dock = page.getByRole('complementary', { name: 'Assistant', exact: true });
      await expect(dock).toBeVisible();
      expect(chats()).toBe(0);
      await page
        .locator('.top-bar .search-bar__input')
        .press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
      await expect.poll(() => hash(page)).toBe(`#/search?q=${LAB_KEYWORD}`);
      await expect(dock.locator('.assistant-transcript')).toContainText(LAB_KEYWORD);
      chatId = lab.rows<{ id: string }>('SELECT id FROM chats ORDER BY created_at DESC LIMIT 1')[0]!.id;
      await expect.poll(() => asked(lab.model.requests, LAB_KEYWORD)).toBe(1);
      expect(chats()).toBe(1);
    });

    await test.step('reload, Back and Forward send nothing', async () => {
      const before = lab.model.requests.length;
      await page.reload();
      await page.waitForFunction(() => !!window.brief);
      await page.goBack();
      await page.goForward();
      await page.waitForTimeout(500);
      expect(lab.model.requests.length).toBe(before);
      expect(chats()).toBe(1);
    });

    await test.step('Assistant resume on Search sends nothing', async () => {
      const before = lab.model.requests.length;
      await page.evaluate((q) => {
        location.hash = `/search?q=${encodeURIComponent(q)}`;
      }, LAB_KEYWORD);
      await page.getByRole('button', { name: 'Assistant', exact: true }).click();
      await expect(page.getByRole('complementary', { name: 'Assistant', exact: true })).toBeVisible();
      await page.waitForTimeout(300);
      expect(lab.model.requests.length).toBe(before);
    });

    await test.step('⌘↵ in the dropdown sends its query once, in a new chat', async () => {
      await page.evaluate(() => {
        location.hash = '/contacts';
      });
      const bar = page.getByRole('combobox', { name: 'Search' });
      const dock = page.getByRole('complementary', { name: 'Assistant', exact: true });
      if (!(await dock.isVisible())) await page.getByRole('button', { name: 'Assistant', exact: true }).click();
      const draft = dock.getByRole('textbox', { name: 'Question for Assistant' });
      await dock.getByRole('button', { name: 'New chat' }).click();
      await draft.fill('Keep my unsent question');
      const host = page.url();
      await bar.fill('Quarrypier');
      await expect(page.locator('.search-panel--dropdown .search-row').first()).toBeVisible({ timeout: 30_000 });
      await bar.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
      await expect(dock.locator('.assistant-transcript')).toContainText('Quarrypier');
      await expect(page).toHaveURL(host);
      await expect.poll(() => asked(lab.model.requests)).toBe(2);
      expect(asked(lab.model.requests, 'Quarrypier')).toBe(1);
      expect(chats()).toBe(2);
      await dock.getByRole('button', { name: 'History' }).click();
      await dock.getByRole('button', { name: /Keep my unsent question/ }).click();
      await expect(draft).toHaveValue('Keep my unsent question');
    });

    await test.step('an edited query asks in a new chat and leaves the first unchanged', async () => {
      await page.evaluate((q) => {
        location.hash = `/search?q=${encodeURIComponent(q)}`;
      }, `${LAB_KEYWORD} plan`);
      await page
        .locator('.top-bar .search-bar__input')
        .press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
      await expect.poll(() => chats()).toBe(3);
      await expect.poll(() => asked(lab.model.requests)).toBe(3);
    });

    await test.step('opening a saved chat from the Brief rail sends nothing', async () => {
      const before = lab.model.requests.length;
      await page.evaluate((cid) => {
        location.hash = `/ask/${encodeURIComponent(cid)}`;
      }, chatId);
      await expect(page.getByTestId('ask-question')).toBeVisible();
      await page.waitForTimeout(500);
      expect(lab.model.requests.length).toBe(before);
    });

    await test.step('repeating a top-bar question beside Ask preserves both conversations', async () => {
      const host = page.url();
      const originalDraft = page.getByTestId('ask-question');
      await originalDraft.fill('Keep the full-page draft');
      const bar = page.getByRole('combobox', { name: 'Search', exact: true });
      const dock = page.getByRole('complementary', { name: 'Assistant', exact: true });
      const question = 'Repeat this sidebar question';
      await bar.fill(question);
      await page.getByRole('button', { name: 'Ask Brief' }).click();
      await expect(dock.locator('.assistant-transcript')).toContainText(question);
      await expect.poll(() => chats()).toBe(4);
      await dock.getByRole('textbox', { name: 'Question for Assistant' }).fill('Keep the first follow-up draft');
      await bar.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
      await expect.poll(() => chats()).toBe(5);
      await expect(dock.getByRole('textbox', { name: 'Question for Assistant' })).toHaveValue('');
      await dock.getByRole('button', { name: 'History' }).click();
      const matching = dock.locator('.assistant-history-row strong').filter({ hasText: question });
      await expect(matching).toHaveCount(2);
      await matching.last().click();
      await expect(dock.getByRole('textbox', { name: 'Question for Assistant' })).toHaveValue(
        'Keep the first follow-up draft',
      );
      await expect(originalDraft).toHaveValue('Keep the full-page draft');
      await expect(page).toHaveURL(host);
    });
  } finally {
    await lab.cleanup();
  }
});
