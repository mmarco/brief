/**
 * add-llmapi-ask-backend, without a model: LLM API can be chosen in Settings,
 * its dropdown and hint render, the choice survives a relaunch, and with no
 * LLMAPI_API_KEY Ask refuses the question (complete-uat-ws06-ask-sessions,
 * REV-24): no chat is created and nothing is sent to llmapi.ai, Anthropic or
 * llama-server.
 *
 * Stock Electron, so the env reaches main directly: an empty LLMAPI_API_KEY
 * wins over the .env main loads (loadEnvFile never overrides a set key), and
 * llama-server points at a dead port, which a refused question never reaches.
 * The dropdown reads llmapi.ai's public list, which needs no key; offline it
 * says the list is unavailable, and either state passes.
 *
 * The Priority matching switch (add-inbox-priorities 5.6) runs with Claude
 * selected, so no model list is read, under the identity key cipher
 * (BRIEF_ASK_KEYS_FIXTURE) and the priority match fixture gate
 * (BRIEF_PRIORITY_MATCH_FIXTURE), so the matcher never calls llmapi.ai.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_LLMAPI_MODEL } from '../src/shared/web/types';

const ENV = { LLMAPI_API_KEY: '', BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1', BRIEF_NOTESTORE_PATH: '/nonexistent' };

async function boot(
  userDataDir: string,
  extraEnv: Record<string, string> = {},
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env, ...ENV, ...extraEnv },
    timeout: 30_000,
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief), null, {
    timeout: 15_000,
  });
  return { app, page };
}

test('LLM API is chosen in Settings, persists, and without its key refuses the question', async () => {
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-ask-llmapi-'));
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await boot(dir));
    await page.evaluate(() => {
      location.hash = '/settings/ask';
    });
    const backend = page.getByTestId('ai-ask-backend');
    await expect(backend).toHaveValue('anthropic');
    await backend.selectOption('llmapi');
    await expect(backend).toHaveValue('llmapi');
    await expect(page.getByTestId('ai-ask-backend-hint')).toContainText('llmapi.ai');
    await expect(page.getByTestId('ai-ask-backend-hint')).toContainText("llmapi.ai and the model's provider");
    const model = page.getByTestId('ai-ask-llmapi-model');
    await expect(model).toHaveValue('');
    await expect(model.locator('option').first()).toHaveText(`${DEFAULT_LLMAPI_MODEL} (default)`);
    // Loaded from the gateway, or unavailable offline: never stuck loading.
    const list = page.getByTestId('ai-ask-llmapi-list');
    await expect
      .poll(async () => ((await list.count()) === 0 ? 'ok' : await list.getAttribute('data-status')), {
        timeout: 15_000,
      })
      .toMatch(/^(ok|unavailable)$/);
    await expect(page.getByTestId('ai-ask-model')).toHaveCount(0);
    await app.close();
    app = undefined;

    ({ app, page } = await boot(dir));
    await page.evaluate(() => {
      location.hash = '/settings/ask';
    });
    await expect(page.getByTestId('ai-ask-backend')).toHaveValue('llmapi');

    // No key: Settings says so, and the question is refused before any chat or request.
    await expect(page.getByTestId('ai-ask-key-status')).toHaveAttribute('data-status', 'missing');
    // The Priority matching switch, on the same AI provider tab, can't turn on without the provider's key.
    await expect(page.getByTestId('ai-priority-matching')).toHaveAttribute('data-state', 'needs-key');
    await expect(page.getByRole('switch', { name: /llmapi\.ai/ })).toBeDisabled();
    await expect(page.getByTestId('ai-priority-matching-needs-key')).toHaveText(
      'Needs an LLM API key saved in Settings.',
    );
    const refusal = await page.evaluate(async () => {
      try {
        await window.brief.askSend({ chatId: null, parentMessageId: null, question: 'What is on my calendar?' });
        return 'sent';
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
    expect(refusal).toMatch(/ask-key-missing-llmapi$/);
    expect((await page.evaluate(() => window.brief.listChats({ cursor: null }))).rows).toHaveLength(0);
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await expect(page.getByTestId('ask-caption')).toContainText('LLM API needs its LLM API key.');
    await expect(page.getByTestId('ask-send')).toBeDisabled();
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an LLM API effort is saved with its model, shown after a relaunch, and cleared by a model change (benchmark-fast-ask-models D3)', async () => {
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-ask-llmapi-effort-'));
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await boot(dir));
    await page.evaluate(() =>
      window.brief.setLlmSettings({
        ask: { backend: 'llmapi', models: { llmapi: 'gpt-6-luna' }, efforts: { llmapi: 'none' } },
      }),
    );
    await app.close();
    app = undefined;

    ({ app, page } = await boot(dir));
    expect((await page.evaluate(() => window.brief.getLlmSettings())).ask).toMatchObject({
      backend: 'llmapi',
      models: { llmapi: 'gpt-6-luna' },
      efforts: { llmapi: 'none' },
    });
    await page.evaluate(() => {
      location.hash = '/settings/ask';
    });
    // Listed by the gateway, or kept as saved while the list is unavailable offline: visible either way.
    const effort = page.getByTestId('ai-ask-llmapi-effort');
    await expect(effort).toHaveValue('none', { timeout: 15_000 });
    await page.getByTestId('ai-ask-llmapi-model').selectOption('');
    await expect
      .poll(async () => (await page.evaluate(() => window.brief.getLlmSettings())).ask.efforts.llmapi)
      .toBeNull();
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the Priority matching switch follows the AI provider and counts only its key saved in Settings (unify-ai-provider 8.1)', async () => {
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-priority-switch-'));
  const profile = join(dir, 'profile');
  mkdirSync(profile);
  // Main honors the fixture only inside the profile it runs on.
  const fixture = join(profile, 'priority-match-fixture.json');
  writeFileSync(fixture, '[]');
  const env = {
    LLMAPI_API_KEY: 'e2e-environment-key-not-real',
    BRIEF_ASK_KEYS_FIXTURE: '1',
    BRIEF_PRIORITY_MATCH_FIXTURE: fixture,
  };
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await boot(profile, env));
    await page.evaluate(() => {
      location.hash = '/settings/search-and-assistant?tab=ai-provider';
    });
    const backend = page.getByTestId('ai-ask-backend');
    await expect(backend).toHaveValue('anthropic');
    const matching = page.getByTestId('ai-priority-matching');
    const toggle = page.getByRole('switch', { name: /Match Inbox messages to my priorities/ });

    // Claude has no decision models: the switch is disabled with the note, and the stored switch stays on.
    await expect(matching).toHaveAttribute('data-state', 'unavailable');
    await expect(toggle).toBeDisabled();
    await expect(page.getByTestId('ai-priority-matching-unavailable')).toHaveText(
      'Anthropic has no decision models, so matching is off. Choose LLM API, OpenRouter or OpenAI to turn it on.',
    );
    await expect(page.getByTestId('ai-decision-model')).toHaveCount(0);
    expect((await page.evaluate(() => window.brief.getLlmSettings())).priorityMatching).toBe(true);

    // LLM API with a key only in the environment: the switch can't be used and says why.
    await backend.selectOption('llmapi');
    await expect(matching).toHaveAttribute('data-state', 'needs-key');
    await expect(toggle).toHaveAccessibleName(/to llmapi\.ai and the model's provider in the background/);
    await expect(toggle).toBeDisabled();
    await expect(toggle).not.toBeChecked();
    await expect(page.getByTestId('ai-priority-matching-needs-key')).toContainText("Brief's environment");
    await expect(page.getByTestId('ai-decision-model').locator('option').first()).toHaveText('jev-latest (default)');
    expect((await page.evaluate(() => window.brief.getLlmSettings())).priorityMatching).toBe(true);

    // One key field on the page: the provider's.
    await expect(matching).toHaveCount(1);
    await expect(page.getByLabel('LLM API key', { exact: true })).toHaveCount(1);
    await expect(page.getByLabel('Anthropic key', { exact: true })).toHaveCount(0);

    // A key saved there: the switch is on by default with no reload, and turning it off saves only that field.
    const key = 'e2e-saved-key-not-real';
    await page.getByTestId('ai-ask-key-input').fill(key);
    await page.getByTestId('ai-ask-key-save').click();
    await expect(page.getByTestId('ai-ask-key-status')).toHaveText('Key saved');
    await expect(page.getByTestId('ai-ask-key-replace')).toBeVisible();
    expect(await page.evaluate(() => document.body.innerHTML)).not.toContain(key);
    expect((await page.evaluate(() => window.brief.getAskBackendReadiness())).keyStatus.llmapi).toBe('saved');
    await expect(matching).toHaveAttribute('data-state', 'on');
    await expect(toggle).toBeEnabled();
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect
      .poll(async () => (await page.evaluate(() => window.brief.getLlmSettings())).priorityMatching)
      .toBe(false);
    expect((await page.evaluate(() => window.brief.getLlmSettings())).ask.backend).toBe('llmapi');
    await app.close();
    app = undefined;

    // The choice survives a relaunch, and the former matching tab link opens AI provider.
    ({ app, page } = await boot(profile, env));
    await page.evaluate(() => {
      location.hash = '/settings/search-and-assistant?tab=inbox-priority-matching';
    });
    await expect(page.getByRole('tab', { name: 'AI provider' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('ai-priority-matching')).toHaveAttribute('data-state', 'off');
    await expect(page.getByRole('switch', { name: /llmapi\.ai/ })).not.toBeChecked();

    // Remove the provider's key: the switch needs a key again, and the stored choice is untouched.
    await page.getByTestId('ai-ask-key-remove').click();
    await expect(page.getByTestId('ai-priority-matching')).toHaveAttribute('data-state', 'needs-key');
    expect((await page.evaluate(() => window.brief.getLlmSettings())).priorityMatching).toBe(false);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
