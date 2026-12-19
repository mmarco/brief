/**
 * add-llmapi-ask-backend, without a model: LLM API can be chosen in Settings,
 * its dropdown and hint render, the choice survives a relaunch, and with no
 * LLMAPI_API_KEY Ask refuses the question (complete-uat-ws06-ask-sessions,
 * REV-24): no chat is created and nothing is sent to llmapi.ai, Anthropic or
 * an Ollama.
 *
 * Stock Electron, so the env reaches main directly: an empty LLMAPI_API_KEY
 * wins over the .env main loads (loadEnvFile never overrides a set key), and
 * the test Ollama address is a dead port, which a refused question never reaches.
 * The dropdown reads llmapi.ai's public list, which needs no key; offline it
 * says the list is unavailable, and either state passes.
 *
 * Priority matching runs on the one AI vendor (simplify-ai-provider-settings
 * D1, D8): its Matching model, OpenRouter's Shortlist model, the vendor's own
 * saved key and one consent. The identity key cipher and priority fixture keep
 * these checks inside an isolated profile without a provider send.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_LLMAPI_MODEL, DEFAULT_MATCHING_MODELS } from '../src/shared/web/types';

const ENV = { LLMAPI_API_KEY: '', BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1' };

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
    // A fresh profile starts on OpenRouter (simplify-ai-provider-settings).
    await expect(page.getByTestId('ai-ask-backend-openrouter')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('ai-ask-backend-llmapi').click();
    await page.getByTestId('ai-activate-vendor').click();
    await expect(page.getByTestId('ai-ask-backend-llmapi')).toHaveAttribute('aria-pressed', 'true');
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
    await expect(page.getByTestId('ai-ask-backend-llmapi')).toHaveAttribute('aria-pressed', 'true');

    // No key: Settings says so, and the question is refused before any chat or request.
    await expect(page.getByTestId('ai-ask-key-status')).toHaveAttribute('data-status', 'missing');
    // Matching runs on the same vendor: LLM API's Matching model, no Shortlist model, and the one consent, which a
    // fresh profile starts with on (D7). Without the saved key matching still waits.
    await expect(page.getByTestId('ai-matching-model').locator('option').first()).toHaveText(
      `${DEFAULT_MATCHING_MODELS.llmapi} (default)`,
    );
    await expect(page.getByTestId('ai-shortlist-model')).toHaveCount(0);
    await expect(page.getByTestId('ai-priority-consent')).toBeChecked();
    await expect(page.getByTestId('ai-priority-needs-key')).toBeVisible();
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
    await page.getByTestId('ai-provider-save').click();
    await expect(page.getByTestId('ai-provider-save')).toBeDisabled();
    await expect
      .poll(async () => (await page.evaluate(() => window.brief.getLlmSettings())).ask.efforts.llmapi)
      .toBeNull();
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('priority matching follows the one vendor and waits for its saved key and consent', async () => {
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
  const settings = (page: Page) => page.evaluate(() => window.brief.getLlmSettings());
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await boot(profile, env));
    await page.evaluate(() => {
      location.hash = '/settings/search-and-assistant?tab=ai-provider';
    });
    // A fresh profile: OpenRouter, its Shortlist and Matching defaults, and consent on (D7).
    await expect(page.getByTestId('ai-ask-backend-openrouter')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('ai-shortlist-model')).toHaveValue('');
    await expect(page.getByTestId('ai-shortlist-model').locator('option').first()).toHaveText(
      'Voyage 2.5 Lite (default)',
    );
    await expect(page.getByTestId('ai-matching-model')).toHaveValue('');
    await expect(page.getByTestId('ai-matching-model').locator('option').first()).toHaveText(
      `${DEFAULT_MATCHING_MODELS.openrouter.id} (default)`,
    );
    await expect(page.getByTestId('ai-priority-consent')).toBeChecked();
    // An environment key never starts background matching.
    await expect(page.getByTestId('ai-ask-key-status')).toHaveAttribute('data-status', 'environment');
    await expect(page.getByTestId('ai-priority-needs-key')).toContainText(
      "A key from Brief's environment does not start background matching.",
    );
    expect((await page.evaluate(() => window.brief.getAskBackendReadiness())).keyStatus.openrouter).toBe('environment');

    // A vendor change keeps consent (D8): the disclosure names the new destination, and OpenRouter's Shortlist goes.
    await page.getByTestId('ai-ask-backend-llmapi').click();
    await page.getByTestId('ai-activate-vendor').click();
    await expect(page.getByTestId('ai-ask-backend-llmapi')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('ai-shortlist-model')).toHaveCount(0);
    await expect(page.getByTestId('ai-priority-matching-disclosure')).toContainText(
      "llmapi.ai and the model's provider",
    );
    expect(await settings(page)).toMatchObject({ ask: { backend: 'llmapi' }, priorityMatchingConsent: true });
    await page.getByTestId('ai-ask-backend-openrouter').click();
    await page.getByTestId('ai-activate-vendor').click();
    await expect(page.getByTestId('ai-shortlist-model')).toBeVisible();
    await expect(page.getByTestId('ai-priority-matching-disclosure')).toContainText(
      'The shortlist model ranks messages first',
    );

    // The vendor's own key, saved in Settings, is the one key matching uses; it never reaches the window.
    const key = 'e2e-saved-openrouter-key-not-real';
    await page.getByTestId('ai-ask-key-input').fill(key);
    await page.getByTestId('ai-provider-save').click();
    await expect(page.getByTestId('ai-ask-key-status')).toHaveText('Key saved');
    expect(await page.evaluate(() => document.body.innerHTML)).not.toContain(key);
    expect((await page.evaluate(() => window.brief.getAskBackendReadiness())).keyStatus.openrouter).toBe('saved');
    await expect(page.getByTestId('ai-priority-needs-key')).toHaveCount(0);

    // Only Save applies consent to background matching.
    const consent = page.getByTestId('ai-priority-consent');
    await consent.click();
    await page.getByTestId('ai-provider-save').click();
    await expect(page.getByTestId('ai-provider-save')).toBeDisabled();
    await expect(consent).not.toBeChecked();
    await expect(page.getByTestId('ai-priority-paused')).toBeVisible();
    await expect.poll(async () => (await settings(page)).priorityMatchingConsent).toBe(false);
    await consent.click();
    await page.getByTestId('ai-provider-save').click();
    await expect(page.getByTestId('ai-provider-save')).toBeDisabled();
    await expect(consent).toBeChecked();
    await expect.poll(async () => (await settings(page)).priorityMatchingConsent).toBe(true);

    const toggle = page.getByTestId('ai-priority-matching-switch');
    await expect(toggle).toBeChecked();
    await toggle.click();
    await page.getByTestId('ai-provider-save').click();
    await expect(page.getByTestId('ai-provider-save')).toBeDisabled();
    await expect(toggle).not.toBeChecked();
    await expect.poll(async () => (await settings(page)).priorityMatching).toBe(false);
    await app.close();
    app = undefined;

    // The vendor, consent and switch survive a relaunch.
    ({ app, page } = await boot(profile, env));
    await page.evaluate(() => {
      location.hash = '/settings/search-and-assistant?tab=inbox-priority-matching';
    });
    await expect(page.getByRole('tab', { name: 'AI provider' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('ai-ask-backend-openrouter')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('ai-priority-consent')).toBeChecked();
    await expect(page.getByTestId('ai-priority-matching-switch')).not.toBeChecked();

    // Removing the saved key leaves only the environment key, which cannot start matching.
    await page.getByTestId('ai-ask-key-remove').click();
    await page.getByTestId('ai-key-confirm').click();
    await page.getByTestId('ai-provider-save').click();
    await expect(page.getByTestId('ai-ask-key-status')).toHaveAttribute('data-status', 'environment');
    await expect(page.getByTestId('ai-priority-needs-key')).toBeVisible();
    expect((await settings(page)).priorityMatchingConsent).toBe(true);
    expect((await settings(page)).priorityMatching).toBe(false);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
