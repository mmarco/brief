/**
 * complete-uat-ws06-ask-sessions task 1.5, UAT-K05 characterization (REV-03/04, source-owned evidence): an answer keeps
 * the exact version it was sent after the source changes, as the reader sees it. The note is edited from version A to B;
 * the old answer retains A, its citation opens current B, and View saved copy opens A. The data-level
 * lifecycle (versions, Deleted at source, Delete from Brief) is pinned by e2e/source-record-lifecycle.spec.ts.
 */
import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LAB_KEYWORD, LAB_NOTE, createAskLab, labNote } from './helpers/askLab';
import { text, toolCall, type ChatRequest } from './helpers/scriptedModel';

const A = 'meet the ferry crew at Quarrypier';
const B = 'meet the ferry crew at Halyarddock';

/** The tool results of the current question: every tool message after its last user message. */
const turnResults = (r: ChatRequest): string => {
  const start = r.messages.map((m) => m.role).lastIndexOf('user');
  return r.messages
    .slice(start + 1)
    .filter((m) => m.role === 'tool')
    .map((m) => m.content ?? '')
    .join('\n');
};

test('Ask opens current content, retains the version used, and restores its answer-only workspace', async () => {
  test.setTimeout(240_000);
  const lab = await createAskLab({ phrase: A });
  try {
    const page = await lab.launch();
    await page.setViewportSize({ width: 1280, height: 860 });
    await lab.connect();
    await lab.selectBackend('llamacpp');
    const id = lab.idOf(LAB_NOTE)!;
    // Search for the keyword, read the note whole, then quote whichever version the read returned.
    lab.model.script((r) => {
      if (!r.tools?.length) return text('A title');
      const last = r.messages.at(-1);
      if (last?.role === 'user') return toolCall('search', { query: LAB_KEYWORD });
      const results = turnResults(r);
      if (!results.includes(A) && !results.includes(B)) return toolCall('get_record', { ids: [id] });
      const phrase = results.includes(B) ? B : A;
      return text(`The note says “${phrase}” {{cite:content:${id}}}.`);
    });
    await expect
      .poll(
        async () =>
          (await page.evaluate((q) => window.brief.search(q), LAB_KEYWORD)).sourceHits?.some((h) => h.recordId === id),
        { timeout: 60_000 },
      )
      .toBe(true);
    const ask = async (question: string): Promise<string> => {
      const sent = await page.evaluate(
        (q) => window.brief.askSend({ chatId: null, parentMessageId: null, question: q }),
        question,
      );
      expect(await lab.settled(sent.assistantMessageId)).toBe('complete');
      return sent.chatId;
    };

    const oldChat = await ask('What is the plan?');
    writeFileSync(join(lab.vault, LAB_NOTE), labNote(B));
    await lab.nextCheck();
    await expect
      .poll(
        () =>
          lab.count('SELECT count(*) n FROM source_record_versions WHERE record_id=? AND value_json IS NOT NULL', id),
        { timeout: 30_000 },
      )
      .toBe(2);
    await expect
      .poll(
        async () =>
          (await page.evaluate((q) => window.brief.search(q), 'Halyarddock')).sourceHits?.some(
            (h) => h.recordId === id,
          ),
        { timeout: 60_000 },
      )
      .toBe(true);
    const newChat = await ask('And what does it say now?');

    await test.step('the old answer still quotes A while its citation opens current content B', async () => {
      await page.evaluate((cid) => {
        location.hash = `/ask/${encodeURIComponent(cid)}`;
      }, oldChat);
      const answer = page.locator('.ask-answer__text').first();
      await expect(answer).toContainText(A);
      await expect(page.locator('.brief-ask__rail')).toHaveCount(0);
      await expect(page.getByTestId('conversation-reader-frame')).toHaveCount(0);
      // The answer fills the workspace beside the Assistant's saved-conversation list.
      await expect(page.getByTestId('chats-column')).toBeVisible();
      const workspace = (await page.locator('.brief-ask__layout').boundingBox())!;
      const list = (await page.getByTestId('chats-column').boundingBox())!;
      expect(
        Math.abs((await page.locator('.brief-ask__primary').boundingBox())!.width - (workspace.width - list.width)),
      ).toBeLessThanOrEqual(2);
      await page.getByTestId('ask-question').fill('Keep my follow-up');
      await answer.locator('a.citation-chip').click();
      const reader = page.getByTestId('conversation-reader-frame');
      await expect(reader).toContainText('Halyarddock', { timeout: 15_000 });
      await expect(reader).not.toContainText('Quarrypier');
      await expect(answer).toContainText(A);
      await page.getByRole('link', { name: 'View saved copy' }).click();
      await expect(page.locator('.saved-source__body')).toContainText('Quarrypier');
      await expect(page.locator('.saved-source__body')).not.toContainText('Halyarddock');
    });

    await test.step('Close at desktop and compact widths restores the same answer and draft', async () => {
      await page.evaluate((cid) => {
        location.hash = `/ask/${encodeURIComponent(cid)}`;
      }, oldChat);
      for (const width of [1280, 768]) {
        await page.setViewportSize({ width, height: 860 });
        await page.getByTestId('ask-question').fill('Keep my follow-up');
        const citation = page.locator('.ask-answer__text').first().locator('a.citation-chip');
        await citation.click();
        await expect(page.getByTestId('conversation-reader-frame')).toContainText('Halyarddock');
        if (width === 768) await expect(page.getByTestId('ask-question')).toBeHidden();
        await page.getByTestId('inbox-close-reader').click();
        await expect(page.getByTestId('conversation-reader-frame')).toHaveCount(0);
        await expect(page.locator('.brief-ask__rail')).toHaveCount(0);
        await expect(page.getByTestId('ask-question')).toHaveValue('Keep my follow-up');
        await expect(page.locator('.ask-answer__text').first()).toContainText(A);
        await expect(citation).toBeFocused();
      }
      await page.setViewportSize({ width: 1280, height: 860 });
    });

    await test.step('a new answer cites B', async () => {
      await page.evaluate((cid) => {
        location.hash = `/ask/${encodeURIComponent(cid)}`;
      }, newChat);
      await expect(page.locator('.ask-answer__text').first()).toContainText(B);
      await page.locator('.ask-answer__text').first().locator('a.citation-chip').click();
      await expect(page.locator('main')).toContainText('Halyarddock', { timeout: 15_000 });
    });
  } finally {
    await lab.cleanup();
  }
});
