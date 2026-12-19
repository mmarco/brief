import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REQUEST_CHANNELS } from '../src/shared/web/ipc/channels';
import { DEFAULT_OPENROUTER_MODEL } from '../src/shared/web/types';

test('OpenRouter keeps its model slug and saves, replaces, and removes a key in Settings', async () => {
  test.setTimeout(90_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-ask-openrouter-'));
  const selectedSlug = 'openai/gpt-5.4';
  const cerebrasSelection = 'openai/gpt-oss-120b@cerebras';
  const launch = async (catalogAvailable = true) => {
    const electronApp = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: { ...process.env, OPENROUTER_API_KEY: '', BRIEF_ASK_KEYS_FIXTURE: process.platform === 'win32' ? '' : '1' },
    });
    await electronApp.firstWindow();
    await electronApp.evaluate(
      ({ ipcMain }, { channel, catalogAvailable, selectedSlug, cerebrasSelection }) => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () =>
          catalogAvailable
            ? {
                status: 'ok',
                models: [
                  { id: selectedSlug, name: 'GPT-5.4', family: 'openai', deprecated: false },
                  { id: cerebrasSelection, name: 'GPT-OSS 120B', family: 'Cerebras', deprecated: false },
                ],
              }
            : { status: 'unavailable' },
        );
      },
      { channel: REQUEST_CHANNELS.getOpenRouterModels, catalogAvailable, selectedSlug, cerebrasSelection },
    );
    return electronApp;
  };
  let app: ElectronApplication | undefined;
  try {
    app = await launch();
    const page = await app.firstWindow();
    await page.evaluate(() => (location.hash = '/settings/ask'));
    const vendor = (id: string) => page.getByTestId(`ai-ask-backend-${id}`);
    await expect(vendor('openrouter')).toBeEnabled();
    await vendor('openrouter').click();
    await expect(vendor('openrouter')).toHaveAttribute('aria-pressed', 'true');
    const model = page.getByTestId('ai-ask-openrouter-model');
    await expect(model.locator('option').first()).toHaveText(`${DEFAULT_OPENROUTER_MODEL} (default)`);
    await expect(page.getByTestId('ai-ask-model')).toHaveCount(0);
    await expect(page.getByTestId('ai-ask-key-status')).toHaveAttribute('data-status', 'missing');
    await model.selectOption(selectedSlug);
    await page.getByTestId('ai-provider-save').click();
    await expect(page.getByTestId('ai-provider-save')).toBeDisabled();
    await expect
      .poll(() => page.evaluate(async () => (await window.brief.getLlmSettings()).ask.models.openrouter))
      .toBe(selectedSlug);
    await vendor('anthropic').click();
    await expect(vendor('anthropic')).toHaveAttribute('aria-pressed', 'true');
    await vendor('openrouter').click();
    await expect(model).toHaveValue(selectedSlug);

    const refusal = await page.evaluate(async () => {
      try {
        await window.brief.askSend({ chatId: null, parentMessageId: null, question: 'Synthetic question' });
        return 'sent';
      } catch (error) {
        return (error as Error).message;
      }
    });
    expect(refusal).toMatch(/ask-key-missing-openrouter$/);
    expect((await page.evaluate(() => window.brief.listChats({ cursor: null }))).rows).toHaveLength(0);
    await page.evaluate(() => (location.hash = '/ask'));
    await expect(page.getByTestId('ask-caption')).toContainText('Save it in Settings');
    await expect(page.getByTestId('ask-send')).toBeDisabled();

    await page.evaluate(() => (location.hash = '/settings/ask'));
    const keyInput = page.getByLabel('OpenRouter key', { exact: true });
    const save = page.getByTestId('ai-provider-save');
    const keyStatus = page.getByTestId('ai-ask-key-status');
    await expect(keyInput).toHaveAttribute('type', 'password');
    await keyInput.fill('openrouter-test-key');
    await save.click();
    await expect(keyStatus).toHaveAttribute('data-status', 'saved');
    // Saved: the status with Replace and Remove; Replace opens the field again.
    await expect(keyInput).toHaveCount(0);
    await page.getByTestId('ai-ask-key-replace').click();
    const replacement = 'openrouter-replacement-test-key';
    await keyInput.fill(replacement);
    await save.click();
    await expect(keyStatus).toHaveAttribute('data-status', 'saved');
    await expect(keyInput).toHaveCount(0);
    if (process.platform === 'win32') {
      const stored = JSON.parse(readFileSync(join(dir, 'connector-state', 'ask-keys.bin'), 'utf8')) as {
        openrouter: string;
      };
      expect(stored.openrouter).toBeTruthy();
      expect(Buffer.from(stored.openrouter, 'base64').includes(Buffer.from(replacement))).toBe(false);
    }
    const cerebrasOption = model.locator('optgroup[label="Cerebras"] option');
    await expect(cerebrasOption).toHaveText('GPT-OSS 120B · openai/gpt-oss-120b via Cerebras');
    await model.selectOption(cerebrasSelection);
    await page.getByTestId('ai-provider-save').click();
    await expect(page.getByTestId('ai-provider-save')).toBeDisabled();
    await expect(keyStatus).toHaveAttribute('data-status', 'saved');
    await page.evaluate(() => (location.hash = '/ask'));
    await expect(page.getByTestId('ask-send')).toBeEnabled();

    await app.close();
    app = await launch(false);
    const reopened = await app.firstWindow();
    await reopened.evaluate(() => (location.hash = '/settings/ask'));
    await expect(reopened.getByTestId('ai-ask-backend-openrouter')).toHaveAttribute('aria-pressed', 'true');
    await expect(reopened.getByTestId('ai-ask-openrouter-list')).toHaveAttribute('data-status', 'unavailable');
    const reopenedModel = reopened.getByTestId('ai-ask-openrouter-model');
    await expect(reopenedModel).toHaveValue(cerebrasSelection);
    await expect(reopenedModel.locator('option:checked')).toHaveText('openai/gpt-oss-120b via Cerebras');
    await expect(reopened.getByTestId('ai-ask-key-status')).toHaveAttribute('data-status', 'saved');
    await expect(reopened.getByLabel('OpenRouter key', { exact: true })).toHaveCount(0);
    await reopened.getByTestId('ai-ask-key-remove').click();
    await reopened.getByTestId('ai-key-confirm').click();
    await reopened.getByTestId('ai-provider-save').click();
    await expect(reopened.getByTestId('ai-ask-key-status')).toHaveAttribute('data-status', 'missing');
    await reopened.evaluate(() => (location.hash = '/ask'));
    await expect(reopened.getByTestId('ask-send')).toBeDisabled();
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
