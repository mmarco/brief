/**
 * complete-uat-ws06-ask-sessions task 1.3, UAT-K03 characterization: streamed Markdown and a citation render while the
 * answer arrives, typing during the stream sends nothing, Stop keeps the partial text and ends the request, a reload
 * mid-stream keeps the text so far, and provider failures follow the tool loop's contract (one retry before output, one
 * Retry-After wait for a 429, a refused repeat of a failed tool call) without any other provider. Driven by the
 * scripted loopback model as the selected Bonsai backend's llama-server (design D7, D8).
 */
import { expect, test } from '@playwright/test';
import { LAB_KEYWORD, LAB_NOTE, createAskLab, type AskLab } from './helpers/askLab';
import { status, text, toolCall, type ChatRequest, type Reply } from './helpers/scriptedModel';

/** The answer's first request ends with the question; later rounds end with a tool result. */
const startsAnswer = (r: ChatRequest): boolean => r.messages.at(-1)?.role === 'user';
const answerRequests = (lab: AskLab): number => lab.model.requests.filter((r) => r.tools?.length).length;

test('streaming, typing while streaming, Stop, reload and provider failures', async () => {
  test.setTimeout(240_000);
  const lab = await createAskLab();
  let scenario: (r: ChatRequest) => Reply = () => text('ok');
  lab.model.script((r) => (r.tools?.length ? scenario(r) : text('A title')));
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
    const latestAnswer = () =>
      lab.rows<{ id: string; status: string; content: string; error: string | null }>(
        "SELECT id, status, content, error FROM chat_messages WHERE role='assistant' ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )[0]!;
    const askInUi = async (question: string) => {
      await page.evaluate(() => {
        location.hash = '/ask';
      });
      const box = page.getByTestId('ask-question');
      await box.fill(question);
      await box.press('Enter');
    };
    const askDirect = (question: string) =>
      page.evaluate((q) => window.brief.askSend({ chatId: null, parentMessageId: null, question: q }), question);

    await test.step('partial Markdown and a citation tail render while streaming', async () => {
      scenario = (r) =>
        startsAnswer(r)
          ? toolCall('search', { query: LAB_KEYWORD })
          : text(['## Plan\n\n', 'Ferry at nine {{cite:content:', `${id}}}.`], { delayMs: 700 });
      await askInUi('What is the plan?');
      await expect(page.getByRole('heading', { name: 'Plan' })).toBeVisible({ timeout: 15_000 });
      // The answer prose never shows a pending citation token (the tool activity's raw result may).
      await expect(page.locator('.ask-answer__text').last()).not.toContainText('{{cite');
      await expect.poll(() => latestAnswer().status, { timeout: 15_000 }).toBe('complete');
      await expect(page.locator('a.citation-chip')).toHaveCount(1);
    });

    await test.step('a model with quoted list arguments can still read a record', async () => {
      scenario = (r) =>
        startsAnswer(r)
          ? toolCall('list_records', { sources: ['obsidian'], limit: '50', whole: 'true' })
          : text('I found the plan.');
      const firstRequest = lab.model.requests.length;
      const sent = await askDirect('Read the saved note about the plan.');
      expect(await lab.settled(sent.assistantMessageId)).toBe('complete');
      const calls = lab.rows<{ status: string }>(
        'SELECT status FROM chat_tool_calls WHERE message_id=? ORDER BY seq',
        sent.assistantMessageId,
      );
      expect(calls).toEqual([{ status: 'ok' }]);
      const results = lab.model.requests
        .slice(firstRequest)
        .map((request) => request.messages.at(-1))
        .filter((message) => message?.role === 'tool');
      expect(results).toEqual([expect.objectContaining({ content: expect.stringContaining(id) })]);
    });

    await test.step('Enter while streaming keeps the text and sends nothing; Stop keeps the partial answer', async () => {
      scenario = () => text(['Partial one. ', 'two ', 'three'], { delayMs: 1500 });
      await askInUi('Tell me slowly.');
      await expect(page.locator('.brief-ask')).toContainText('Partial one.', { timeout: 15_000 });
      const before = answerRequests(lab);
      const box = page.getByTestId('ask-question');
      await box.fill('A follow-up typed while streaming');
      await box.press('Enter');
      await expect(box).toHaveValue('A follow-up typed while streaming');
      await expect(page.getByTestId('ask-composer-stop')).toBeVisible();
      expect(answerRequests(lab)).toBe(before);
      const abortedBefore = lab.model.aborted;
      await page.getByTestId('ask-composer-stop').click();
      await expect.poll(() => latestAnswer().status, { timeout: 15_000 }).toBe('cancelled');
      expect(latestAnswer().content).toContain('Partial one.');
      expect(latestAnswer().content).not.toContain('three');
      await expect.poll(() => lab.model.aborted).toBeGreaterThan(abortedBefore);
      await page.waitForTimeout(500);
      expect(answerRequests(lab)).toBe(before);
    });

    await test.step('Stop at the last chunk settles', async () => {
      scenario = () => text(['First. ', 'Last.'], { delayMs: 400 });
      await askInUi('Quick one.');
      await expect(page.locator('.brief-ask')).toContainText('First.', { timeout: 15_000 });
      await page
        .getByTestId('ask-composer-stop')
        .click({ timeout: 2_000 })
        .catch(() => undefined);
      await expect.poll(() => latestAnswer().status, { timeout: 5_000 }).toMatch(/^(complete|cancelled)$/);
    });

    await test.step('reload mid-stream keeps the text so far and continues', async () => {
      scenario = () => text(['Before reload. ', 'after reload.'], { delayMs: 2500 });
      await askInUi('Survive a reload?');
      await expect(page.locator('.brief-ask')).toContainText('Before reload.', { timeout: 15_000 });
      await page.reload();
      await page.waitForFunction(() => !!window.brief);
      await expect(page.locator('.brief-ask')).toContainText('Before reload.');
      await expect.poll(() => latestAnswer().status, { timeout: 15_000 }).toBe('complete');
      await expect(page.locator('.brief-ask')).toContainText('after reload.');
    });

    await test.step('a 500 before any text is retried once, then fails with Retry', async () => {
      scenario = () => status(500, { message: 'scripted outage' });
      const before = answerRequests(lab);
      const sent = await askDirect('Will this fail?');
      expect(await lab.settled(sent.assistantMessageId)).toBe('error');
      expect(answerRequests(lab) - before).toBe(2);
      await page.evaluate((cid) => {
        location.hash = `/ask/${encodeURIComponent(cid)}`;
      }, sent.chatId);
      await expect(page.getByTestId('ask-answer-error')).toBeVisible();
      await expect(page.getByTestId('ask-regenerate')).toHaveText('Retry');
    });

    await test.step('a 429 with Retry-After 1 is retried once and completes', async () => {
      let refused = false;
      scenario = () => {
        if (refused) return text('After the wait.');
        refused = true;
        return status(429, { retryAfterSeconds: 1 });
      };
      const before = answerRequests(lab);
      const sent = await askDirect('Rate limited?');
      expect(await lab.settled(sent.assistantMessageId)).toBe('complete');
      expect(answerRequests(lab) - before).toBe(2);
    });

    await test.step('a second 429 fails the answer with Retry', async () => {
      scenario = () => status(429, { retryAfterSeconds: 1, message: 'still busy' });
      const before = answerRequests(lab);
      const sent = await askDirect('Rate limited twice?');
      expect(await lab.settled(sent.assistantMessageId)).toBe('error');
      expect(answerRequests(lab) - before).toBe(2);
    });

    await test.step('a repeated failing tool call is refused and shown as an error', async () => {
      let round = 0;
      scenario = (r) => {
        if (startsAnswer(r)) round = 0;
        round++;
        return round <= 2 ? toolCall('get_record', { ids: ['obsidian:no-such-record'] }) : text('Nothing found.');
      };
      const sent = await askDirect('Read a missing record twice');
      expect(await lab.settled(sent.assistantMessageId)).toBe('complete');
      const calls = lab.rows<{ status: string; result_text: string | null }>(
        'SELECT status, result_text FROM chat_tool_calls WHERE message_id=? ORDER BY seq',
        sent.assistantMessageId,
      );
      expect(calls.map((c) => c.status)).toEqual(['error', 'error']);
      expect(calls[1]!.result_text ?? '').toMatch(/already|same call|identical/i);
    });
  } finally {
    await lab.cleanup();
  }
});
