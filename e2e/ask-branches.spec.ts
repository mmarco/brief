/**
 * complete-uat-ws06-ask-sessions task 1.4, UAT-K04 characterization: a follow-up continues the displayed branch,
 * Regenerate adds a sibling branch and ‹ › switches between them, a record received only on another branch is not a
 * chip here, opening a citation and coming Back restores the branch and the unsent draft without a request, and the
 * chosen branch survives a relaunch. Driven by the scripted loopback model as the selected Bonsai backend (design D8).
 * The thread-pane variant (switching branch with a live message reader open) is pinned by e2e/ask-thread-reader.spec.ts
 * and the AskThreadPane tests, since the Obsidian lab's citations open saved copies.
 */
import { expect, test } from '@playwright/test';
import { LAB_KEYWORD, LAB_NOTE, createAskLab } from './helpers/askLab';
import { text, toolCall, type ChatRequest, type Reply } from './helpers/scriptedModel';

const startsAnswer = (r: ChatRequest): boolean => r.messages.at(-1)?.role === 'user';

test('follow-ups, regenerated branches, citation navigation and relaunch keep the displayed branch', async () => {
  test.setTimeout(240_000);
  const lab = await createAskLab();
  let answers = 0;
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
    lab.model.script((r): Reply => {
      if (!r.tools?.length) return text('A title');
      if (startsAnswer(r)) answers++;
      if (answers === 1)
        return startsAnswer(r)
          ? toolCall('search', { query: LAB_KEYWORD })
          : text(`First version {{cite:content:${id}}}.`);
      if (answers === 2) return text('Follow-up answer.');
      // The regenerated first answer cites a record its own branch never received.
      return text(`Second version {{cite:content:${id}}}.`);
    });
    const answerRequests = () => lab.model.requests.filter((r) => r.tools?.length).length;
    const box = page.getByTestId('ask-question');
    const settledAll = () =>
      expect
        .poll(() => lab.count("SELECT count(*) n FROM chat_messages WHERE role='assistant' AND status='streaming'"), {
          timeout: 15_000,
        })
        .toBe(0);

    await test.step('a follow-up continues the displayed branch and Sources accumulate', async () => {
      await page.evaluate(() => {
        location.hash = '/ask';
      });
      await box.fill('What is the plan?');
      await box.press('Enter');
      await expect(page.locator('.ask-answer__text').first()).toContainText('First version', { timeout: 15_000 });
      await settledAll();
      await box.fill('Who wrote it?');
      await box.press('Enter');
      await expect(page.locator('.ask-answer__text')).toHaveCount(2, { timeout: 15_000 });
      await settledAll();
      await expect(page.locator('.ask-answer__text').nth(1)).toContainText('Follow-up answer.');
      expect(lab.count('SELECT count(*) n FROM chats')).toBe(1);
      await expect(page.locator('.brief-ask__rail')).toHaveCount(0);
      await page.locator('a.citation-chip').first().hover();
      await expect(page.getByTestId('citation-preview')).toContainText('Lifecycle note');
      await page.mouse.move(2, 2);
    });

    await test.step('Regenerate adds branch 2/2, whose answer cites nothing it received', async () => {
      await page.getByTestId('ask-regenerate').first().click();
      await expect(page.getByTestId('ask-branches').first()).toContainText('2/2', { timeout: 15_000 });
      const regenerated = page.locator('.ask-answer__text').first();
      await expect(regenerated).toContainText('Second version', { timeout: 15_000 });
      await settledAll();
      await expect(regenerated.locator('a.citation-chip')).toHaveCount(0);
      await expect(page.locator('.ask-answer__text')).toHaveCount(1);
    });

    await test.step('‹ › switches between the branches', async () => {
      await page.getByRole('button', { name: 'Previous answer' }).first().click();
      await expect(page.getByTestId('ask-branches').first()).toContainText('1/2');
      await expect(page.locator('.ask-answer__text').first()).toContainText('First version');
      await expect(page.locator('.ask-answer__text')).toHaveCount(2);
      await expect(page.locator('.ask-answer__text').first().locator('a.citation-chip')).toHaveCount(1);
    });

    await test.step('opening a citation and going Back restores branch and draft without a request', async () => {
      const before = answerRequests();
      await box.fill('An unsent follow-up');
      const chatHash = await page.evaluate(() => location.hash);
      await page.locator('.ask-answer__text').first().locator('a.citation-chip').click();
      await expect.poll(() => page.evaluate(() => location.hash)).not.toBe(chatHash);
      // Brief's own Back (the Destination row), which owns the trail; a native history restore starts a new root.
      await page.getByTestId('navigation-history').getByRole('button', { name: /^Back/ }).click();
      await expect.poll(() => page.evaluate(() => location.hash)).toBe(chatHash);
      await expect(page.getByTestId('ask-question')).toHaveValue('An unsent follow-up');
      await expect(page.getByTestId('ask-branches').first()).toContainText('1/2');
      await page.waitForTimeout(500);
      expect(answerRequests()).toBe(before);
    });

    await test.step('relaunch and reopen from the Brief rail shows the chosen branch', async () => {
      const chatId = lab.rows<{ id: string }>('SELECT id FROM chats')[0]!.id;
      const before = answerRequests();
      await lab.close();
      const reopened = await lab.launch();
      await reopened.evaluate((cid) => {
        location.hash = `/ask/${encodeURIComponent(cid)}`;
      }, chatId);
      await expect(reopened.getByTestId('ask-branches').first()).toContainText('1/2');
      await expect(reopened.locator('.ask-answer__text').first()).toContainText('First version');
      await reopened.waitForTimeout(500);
      expect(answerRequests()).toBe(before);
    });
  } finally {
    await lab.cleanup();
  }
});
