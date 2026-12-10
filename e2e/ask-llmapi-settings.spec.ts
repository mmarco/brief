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
 * Priority matching has independent OpenRouter reranker and classifier routes.
 * The identity key cipher and priority fixture keep these checks inside an
 * isolated profile without a provider send.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_LLMAPI_MODEL } from '../src/shared/web/types';

const ENV = { LLMAPI_API_KEY: '', BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1' };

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
    // Ask's missing LLM API key does not change the two independent matching destinations.
    await expect(page.getByTestId('ai-reranker-provider')).toHaveValue('openrouter');
    await expect(page.getByTestId('ai-classifier-provider')).toHaveValue('openrouter');
    await expect(page.getByTestId('ai-priority-consent')).not.toBeChecked();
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

test('priority matching keeps independent routes and waits for saved OpenRouter key and two-stage consent', async () => {
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-priority-switch-'));
  const profile = join(dir, 'profile');
  mkdirSync(profile);
  const fixture = join(profile, 'priority-match-fixture.json');
  writeFileSync(fixture, '[]');
  const env = {
    LLMAPI_API_KEY: 'e2e-environment-key-not-real',
    OPENROUTER_API_KEY: 'e2e-environment-key-not-real',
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
    await expect(page.getByTestId('ai-reranker-provider')).toHaveValue('openrouter');
    await expect(page.getByTestId('ai-reranker-model')).toHaveValue('mongodb/rerank-2.5-lite');
    await expect(page.getByTestId('ai-classifier-kind')).toHaveValue('decision');
    await expect(page.getByTestId('ai-classifier-provider')).toHaveValue('openrouter');
    await expect(page.getByTestId('ai-classifier-model')).toHaveValue('~typesafe/jev-latest');
    await expect(page.getByTestId('ai-priority-consent')).not.toBeChecked();
    await expect(page.getByTestId('ai-priority-needs-key')).toContainText(
      'Environment keys do not start background matching.',
    );
    await expect(page.getByTestId('ai-priority-paused')).toBeVisible();
    expect((await page.evaluate(() => window.brief.getAskBackendReadiness())).keyStatus.openrouter).toBe('environment');

    // Ask's route changes alone. The matching stages and their consent stay as saved.
    await backend.selectOption('llmapi');
    await expect(backend).toHaveValue('llmapi');
    expect(await page.evaluate(() => window.brief.getLlmSettings())).toMatchObject({
      ask: { backend: 'llmapi' },
      priorityReranker: { provider: 'openrouter', model: 'mongodb/rerank-2.5-lite' },
      priorityClassifier: { provider: 'openrouter', kind: 'decision', model: '~typesafe/jev-latest' },
      priorityMatchingConsent: false,
    });

    // A saved key by itself cannot authorize the new background flow.
    const key = 'e2e-saved-openrouter-key-not-real';
    await page.getByTestId('ai-matching-openrouter-key-input').fill(key);
    await page.getByTestId('ai-matching-openrouter-key-save').click();
    await expect(page.getByTestId('ai-matching-openrouter-key-status')).toHaveText('Key saved');
    expect(await page.evaluate(() => document.body.innerHTML)).not.toContain(key);
    expect((await page.evaluate(() => window.brief.getAskBackendReadiness())).keyStatus.openrouter).toBe('saved');
    expect((await page.evaluate(() => window.brief.getLlmSettings())).priorityMatchingConsent).toBe(false);
    await expect(page.getByTestId('ai-priority-paused')).toBeVisible();

    // Consent names both destinations. A new destination remains a draft until Apply.
    await expect(page.getByTestId('ai-priority-matching-disclosure')).toContainText('The reranker sends');
    await expect(page.getByTestId('ai-priority-matching-disclosure')).toContainText('The classifier sends');
    // The box shows the stored value: it turns on when main returns the saved settings, not at the click. Playwright's
    // check() reads the state at once after its click, so it races that save.
    await page.getByTestId('ai-priority-consent').click();
    await expect(page.getByTestId('ai-priority-consent')).toBeChecked();
    await expect
      .poll(async () => (await page.evaluate(() => window.brief.getLlmSettings())).priorityMatchingConsent)
      .toBe(true);
    await page.getByTestId('ai-classifier-provider').selectOption('llmapi');
    await expect(page.getByTestId('ai-classifier-pending')).toBeVisible();
    expect((await page.evaluate(() => window.brief.getLlmSettings())).priorityClassifier.provider).toBe('openrouter');
    await page.getByTestId('ai-classifier-pending').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('ai-classifier-provider')).toHaveValue('openrouter');

    const toggle = page.getByTestId('ai-priority-matching-switch');
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect
      .poll(async () => (await page.evaluate(() => window.brief.getLlmSettings())).priorityMatching)
      .toBe(false);
    await app.close();
    app = undefined;

    // The independent routes, consent and switch survive a relaunch.
    ({ app, page } = await boot(profile, env));
    await page.evaluate(() => {
      location.hash = '/settings/search-and-assistant?tab=inbox-priority-matching';
    });
    await expect(page.getByRole('tab', { name: 'AI provider' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('ai-ask-backend')).toHaveValue('llmapi');
    await expect(page.getByTestId('ai-classifier-provider')).toHaveValue('openrouter');
    await expect(page.getByTestId('ai-priority-consent')).toBeChecked();
    await expect(page.getByTestId('ai-priority-matching-switch')).not.toBeChecked();

    // Removing the saved key leaves only the environment key, which cannot start matching.
    await page.getByTestId('ai-matching-openrouter-key-remove').click();
    await expect(page.getByTestId('ai-matching-openrouter-key-status')).toHaveAttribute('data-status', 'environment');
    await expect(page.getByTestId('ai-priority-needs-key')).toBeVisible();
    expect((await page.evaluate(() => window.brief.getLlmSettings())).priorityMatchingConsent).toBe(true);
    expect((await page.evaluate(() => window.brief.getLlmSettings())).priorityMatching).toBe(false);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
