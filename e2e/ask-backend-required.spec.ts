/**
 * complete-uat-ws06-ask-sessions task 2.7 (GAP-11, REV-24): Ask answers only on the backend the user selected. With
 * Claude selected and no ANTHROPIC_API_KEY, the question box, Search, the top-bar dropdown and Settings say what to
 * configure, and no chat or model request happens: the scripted loopback model (the test Ollama address) counts every
 * request, and the cloud providers have no key to be reached with. Choosing "Ollama · this Mac" explicitly answers
 * locally, and an answer an earlier version ran locally for a missing key keeps its "no API key" label. Claude is
 * selected explicitly: a fresh profile starts on OpenRouter (simplify-ai-provider-settings).
 *
 * self-contained-mac-install task 3.4: a key saved in Settings › AI provider makes Send available with no relaunch, removing
 * it blocks Send again, and the key's characters never appear in the window. The ask-keys fixture swaps safeStorage
 * for the identity cipher (no Keychain) and no question is sent, so no request leaves this Mac.
 */
import { expect, test } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { LAB_KEYWORD, LAB_NOTE, createAskLab, type AskLab } from './helpers/askLab';
import { text } from './helpers/scriptedModel';

const CLAUDE_REFUSAL = 'Claude needs its Anthropic key. Save it in Settings › AI provider, or choose another provider.';

test('Claude without its key refuses everywhere, Ollama answers when chosen, and an old no-key answer keeps its label', async () => {
  test.setTimeout(180_000);
  const lab: AskLab = await createAskLab();
  lab.model.script(() => text('Answered on this Mac.'));
  try {
    const page = await lab.launch();
    await page.setViewportSize({ width: 1280, height: 860 });
    await lab.selectBackend('anthropic');
    await lab.connect();
    const id = lab.idOf(LAB_NOTE)!;
    await expect
      .poll(
        async () =>
          (await page.evaluate((q) => window.brief.search(q), LAB_KEYWORD)).sourceHits?.some((h) => h.recordId === id),
        { timeout: 60_000 },
      )
      .toBe(true);
    const chats = () => lab.count('SELECT count(*) n FROM chats');

    await test.step('the question box shows the guidance and Send waits', async () => {
      await page.evaluate(() => {
        location.hash = '/ask';
      });
      await expect(page.getByTestId('ask-caption')).toHaveText(`${CLAUDE_REFUSAL} Settings`);
      await expect(page.getByTestId('ask-settings-link')).toHaveAttribute(
        'href',
        '#/settings/search-and-assistant?tab=ai-provider',
      );
      await expect(page.getByTestId('ask-scope')).toContainText('Ask reads every connected source');
      const box = page.getByTestId('ask-question');
      await box.fill('What is the plan?');
      await expect(page.getByTestId('ask-send')).toBeDisabled();
      await box.press('Enter');
      await box.press('Meta+Enter');
      await expect(box).toHaveValue('What is the plan?');
      expect(chats()).toBe(0);
      expect(lab.model.requests).toHaveLength(0);
    });

    await test.step('Search shortcut stays on Search with the guidance and creates no chat', async () => {
      await page.evaluate((q) => {
        location.hash = `/search?q=${encodeURIComponent(q)}`;
      }, LAB_KEYWORD);
      await expect(page.locator('.search-panel--full .search-row').first()).toBeVisible({ timeout: 30_000 });
      await page
        .locator('.top-bar .search-bar__input')
        .press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
      await expect(page.getByTestId('search-bar-ask-error')).toHaveText(`${CLAUDE_REFUSAL} Settings`);
      expect(await page.evaluate(() => location.hash)).toBe(`#/search?q=${LAB_KEYWORD}`);
      await page.evaluate(() => {
        location.hash = '/contacts';
      });
      const bar = page.getByRole('combobox', { name: 'Search' });
      await bar.fill(LAB_KEYWORD);
      await expect(page.locator('.search-panel--dropdown .search-row').first()).toBeVisible({ timeout: 30_000 });
      await bar.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
      await expect(page.getByTestId('search-bar-ask-error')).toHaveText(`${CLAUDE_REFUSAL} Settings`);
      expect(await page.evaluate(() => location.hash)).toMatch(/^#\/contacts(\?|$)/);
      expect(chats()).toBe(0);
      expect(lab.model.requests).toHaveLength(0);
    });

    await test.step('Settings shows the missing-key status and no key fragment', async () => {
      await page.keyboard.press('Escape');
      await page.evaluate(() => {
        location.hash = '/settings/ask';
      });
      await expect(page.getByTestId('ai-ask-key-status')).toHaveText('No key');
      await expect(page.getByTestId('ai-ask-key-needed')).toHaveText("Ask can't run until a key is saved.");
      await expect(page.getByTestId('ai-ask-backend-hint')).not.toContainText('without it');
    });

    await test.step('choosing Ollama in Settings lets the same question answer locally', async () => {
      await page.getByTestId('ai-ask-backend-ollama').click();
      await page.getByTestId('ai-activate-vendor').click();
      await expect(page.getByTestId('ai-ollama-status')).toHaveAttribute('data-status', 'running');
      await page.evaluate(() => {
        location.hash = '/ask';
      });
      // refine-contact-ask-presentation D4: the model name, and where records go behind About this model.
      // No model saved: the newest installed model that can use tools (D4).
      await expect(page.getByTestId('ask-model')).toHaveText('stub-tools:latest');
      await page.getByRole('button', { name: 'About this model' }).hover();
      await expect(page.getByRole('tooltip')).toContainText('Records the model reads stay on this Mac.');
      await page.getByTestId('ask-question').fill('What is the plan?');
      await page.getByTestId('ask-question').press('Enter');
      await expect.poll(() => chats()).toBe(1);
      const answer = lab.rows<{ id: string }>("SELECT id FROM chat_messages WHERE role='assistant'")[0]!;
      expect(await lab.settled(answer.id)).toBe('complete');
      expect(lab.model.requests.length).toBeGreaterThanOrEqual(1);
      expect(
        lab.rows<{ provider: string; downgrade_reason: string | null }>(
          'SELECT provider, downgrade_reason FROM chat_messages WHERE id=?',
          answer.id,
        )[0],
      ).toEqual({ provider: 'local', downgrade_reason: null });
    });

    await test.step('Regenerate on a saved chat without the key is refused by main and adds no branch', async () => {
      await lab.selectBackend('anthropic');
      const chatId = lab.rows<{ id: string }>('SELECT id FROM chats')[0]!.id;
      const answersBefore = lab.count("SELECT count(*) n FROM chat_messages WHERE role='assistant'");
      const requestsBefore = lab.model.requests.length;
      await page.evaluate((cid) => {
        location.hash = `/ask/${encodeURIComponent(cid)}`;
      }, chatId);
      await page.getByTestId('ask-regenerate').first().click();
      await expect(page.getByTestId('ask-error')).toHaveText(`${CLAUDE_REFUSAL} Settings`);
      expect(lab.count("SELECT count(*) n FROM chat_messages WHERE role='assistant'")).toBe(answersBefore);
      expect(lab.model.requests.length).toBe(requestsBefore);
    });

    await test.step('an earlier no-key answer still reads "no API key" and sends nothing', async () => {
      await lab.selectBackend('anthropic');
      await lab.close();
      const db = new Database(join(lab.dir, 'profile', 'brief.db'));
      try {
        const at = Date.now();
        db.prepare(
          "INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES('old-chat','Old question',?,?,'old-a')",
        ).run(at, at);
        db.prepare(
          "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('old-u','old-chat',NULL,0,'user','Earlier?','complete',?,?),('old-a','old-chat','old-u',1,'assistant','Earlier answer.','complete',?,?)",
        ).run(at, at, at, at);
        db.prepare(
          "UPDATE chat_messages SET provider='local', model_id='Ternary-Bonsai-2-27B', tier=0, downgrade_reason='no-key' WHERE id='old-a'",
        ).run();
      } finally {
        db.close();
      }
      const before = lab.model.requests.length;
      const reopened = await lab.launch();
      await reopened.evaluate(() => {
        location.hash = '/ask/old-chat';
      });
      await expect(reopened.getByTestId('ask-answer-route')).toContainText('no API key');
      await reopened.waitForTimeout(500);
      expect(lab.model.requests.length).toBe(before);
    });
  } finally {
    await lab.cleanup();
  }
});

test('a key saved in Settings enables Send without a relaunch, and removing it disables Send again', async () => {
  test.setTimeout(120_000);
  const KEY = 'sk-ant-e2e-fixture-key-0123456789abcdef';
  const lab: AskLab = await createAskLab();
  try {
    const page = await lab.launch({ BRIEF_ASK_KEYS_FIXTURE: '1', OPENROUTER_API_KEY: '' });
    await page.setViewportSize({ width: 1280, height: 860 });
    await lab.selectBackend('anthropic');
    const ask = async (): Promise<void> => {
      await page.evaluate(() => {
        location.hash = '/ask';
      });
      await page.getByTestId('ask-question').fill('What is the plan?');
    };
    const settings = async (): Promise<void> => {
      await page.evaluate(() => {
        location.hash = '/settings/ask';
      });
      await expect(page.getByTestId('ai-ask-backend-anthropic')).toHaveAttribute('aria-pressed', 'true');
    };

    await test.step('with no key, Send is unavailable', async () => {
      await ask();
      await expect(page.getByTestId('ask-caption')).toHaveText(`${CLAUDE_REFUSAL} Settings`);
      await expect(page.getByTestId('ask-send')).toBeDisabled();
    });

    await test.step('saving the key in Settings enables Send, and the key appears nowhere in the window', async () => {
      await settings();
      await expect(page.getByTestId('ai-ask-key-status')).toHaveText('No key');
      const input = page.getByTestId('ai-ask-key-input');
      await expect(input).toHaveAttribute('type', 'password');
      await input.fill(`  ${KEY}`);
      expect(await page.evaluate(() => document.body.innerHTML)).not.toContain(KEY);
      await page.getByTestId('ai-provider-save').click();
      await expect(page.getByTestId('ai-ask-key-status')).toHaveText('Key saved');
      // Saved: the status with Replace and Remove; the field closes.
      await expect(page.getByTestId('ai-ask-key-replace')).toBeVisible();
      await expect(input).toHaveCount(0);
      expect(await page.evaluate(() => document.body.innerHTML)).not.toContain(KEY);
      const readiness = await page.evaluate(() => window.brief.getAskBackendReadiness());
      expect(readiness).toEqual({
        anthropic: true,
        llmapi: false,
        openrouter: false,
        openai: false,
        keyRevision: { anthropic: 1 },
        keyStatus: { anthropic: 'saved', llmapi: 'missing', openrouter: 'missing', openai: 'missing' },
      });

      await ask();
      // refine-contact-ask-presentation D4: the default Claude model, and Anthropic behind About this model (keyboard).
      await expect(page.getByTestId('ask-model')).toHaveText('claude-sonnet-5');
      await page.getByRole('button', { name: 'About this model' }).focus();
      await expect(page.getByRole('tooltip')).toContainText(
        'Records Claude reads are sent to Anthropic. Change the model in Settings.',
      );
      await expect(page.getByTestId('ask-send')).toBeEnabled();
      expect(await page.evaluate(() => document.body.innerHTML)).not.toContain(KEY);
    });

    await test.step('removing the key disables Send again', async () => {
      await settings();
      await page.getByTestId('ai-ask-key-remove').click();
      await page.getByTestId('ai-key-confirm').click();
      await page.getByTestId('ai-provider-save').click();
      await expect(page.getByTestId('ai-ask-key-status')).toHaveText('No key');
      await ask();
      await expect(page.getByTestId('ask-caption')).toHaveText(`${CLAUDE_REFUSAL} Settings`);
      await expect(page.getByTestId('ask-send')).toBeDisabled();
      expect(await page.evaluate(() => document.body.innerHTML)).not.toContain(KEY);
    });
    expect(lab.count('SELECT count(*) n FROM chats')).toBe(0);
    expect(lab.model.requests).toHaveLength(0);
  } finally {
    await lab.cleanup();
  }
});
