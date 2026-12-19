/**
 * simplify-ai-provider-settings task 8.2: the AI provider tab with one vendor, on owned temporary profiles.
 *
 * - The vendor row ("AI vendor") shows only the selected vendor's controls: its key or Ollama's status, its Ask model,
 *   OpenRouter's Shortlist model, its Matching model and, for a cloud vendor, the consent box (D1, D6, D8).
 * - Ask answers through the loopback Ollama stub (BRIEF_OLLAMA_ORIGIN, e2e/helpers/ollamaStub.cjs via ScriptedModel),
 *   on the newest installed model that can use tools when none is saved (D4).
 * - An Ollama that is not running blocks Ask before Send, "Check again" lets it answer without a relaunch, and an
 *   Ollama that stops during an answer fails it with "Ollama is not running on this Mac" and Retry (D10).
 * - Claude matches in one stage: no Shortlist model, so no ranking stage (D2), on the priority match fixture (D13).
 *
 * Stock Electron, so each launch's environment reaches main directly. No provider key is set and the cloud model lists
 * are answered in the test, so nothing leaves the Mac.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REQUEST_CHANNELS } from '../src/shared/web/ipc/channels';
import { createAskLab, type AskLab } from './helpers/askLab';
import { createTestProfile } from './helpers/platformLaunch';
import { hold, text } from './helpers/scriptedModel';
import { seedSlackPriorityConversations } from './helpers/slackPriorityFixture';
import { startOllamaStub } from './helpers/ollamaStub.cjs';

const NO_KEYS = { ANTHROPIC_API_KEY: '', LLMAPI_API_KEY: '', OPENROUTER_API_KEY: '', OPENAI_API_KEY: '' };

async function launch(profileDir: string, env: Record<string, string>): Promise<ElectronApplication> {
  return electron.launch({
    args: ['.', `--user-data-dir=${profileDir}`],
    env: Object.fromEntries(
      Object.entries({ ...process.env, ...NO_KEYS, ...env }).filter((e): e is [string, string] => e[1] != null),
    ),
    timeout: 30_000,
  });
}

async function openWindow(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.brief));
  await page.setViewportSize({ width: 1280, height: 900 });
  return page;
}

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);

const vendor = (page: Page, id: string) => page.getByTestId(`ai-ask-backend-${id}`);

test("switching vendor shows only that vendor's controls", async () => {
  test.setTimeout(120_000);
  const stub = await startOllamaStub();
  const profile = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    app = await launch(profile.profileDir, { BRIEF_OLLAMA_ORIGIN: stub.url, BRIEF_ASK_KEYS_FIXTURE: '1' });
    const page = await openWindow(app);
    // The cloud vendors' public model lists answer here, empty, so no list is read from the network.
    await app.evaluate(
      ({ ipcMain }, channels) => {
        for (const channel of channels) {
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, () => ({ status: 'ok', models: [] }));
        }
      },
      [
        REQUEST_CHANNELS.getOpenRouterModels,
        REQUEST_CHANNELS.getOpenRouterStructuredModels,
        REQUEST_CHANNELS.getDecisionModels,
        REQUEST_CHANNELS.getLlmapiModels,
        REQUEST_CHANNELS.getOpenAiModels,
      ],
    );
    await go(page, '/settings/search-and-assistant?tab=ai-provider');

    const row = page.getByRole('group', { name: 'AI vendor' });
    await expect(row.getByRole('button')).toHaveText(['OpenRouter', 'Claude', 'OpenAI', 'Ollama', 'LLM API']);
    // A fresh profile starts on OpenRouter.
    await expect(vendor(page, 'openrouter')).toHaveAttribute('aria-pressed', 'true');

    const ASK_MODELS = ['openrouter', 'anthropic', 'openai', 'ollama', 'llmapi'].map((id) => `ai-ask-${id}-model`);
    /** Exactly one Ask model control, the selected vendor's. */
    const onlyAskModel = async (id: string): Promise<void> => {
      for (const testId of ASK_MODELS)
        await expect(page.getByTestId(testId)).toHaveCount(testId === `ai-ask-${id}-model` ? 1 : 0);
    };
    const hint = page.getByTestId('ai-ask-backend-hint');
    const disclosure = page.getByTestId('ai-priority-matching-disclosure');

    await test.step('OpenRouter: key, Ask model, Shortlist and Matching models, consent', async () => {
      await expect(hint).toContainText('Everything below uses OpenRouter.');
      await expect(page.getByTestId('ai-ask-key')).toBeVisible();
      await expect(page.getByTestId('ai-ollama-status')).toHaveCount(0);
      await onlyAskModel('openrouter');
      await expect(page.getByTestId('ai-shortlist-model')).toBeVisible();
      await expect(page.getByLabel('Shortlist model', { exact: true })).toBeVisible();
      await expect(page.getByLabel('Matching model', { exact: true })).toBeVisible();
      await expect(page.getByTestId('ai-priority-consent')).toBeVisible();
      await expect(disclosure).toContainText("OpenRouter and the selected models' providers");
      await expect(disclosure).toContainText('The shortlist model ranks messages first');
    });

    for (const [id, name] of [
      ['anthropic', 'Anthropic'],
      ['openai', 'OpenAI'],
      ['llmapi', 'llmapi.ai'],
    ] as const) {
      await test.step(`${id}: its key, Ask and Matching models, consent, and no Shortlist model`, async () => {
        await vendor(page, id).click();
        await page.getByTestId('ai-activate-vendor').click();
        await expect(vendor(page, id)).toHaveAttribute('aria-pressed', 'true');
        await expect(hint).toContainText(`Everything below uses ${name}.`);
        await expect(page.getByTestId('ai-ask-key')).toBeVisible();
        await expect(page.getByTestId('ai-ollama-status')).toHaveCount(0);
        await onlyAskModel(id);
        await expect(page.getByTestId('ai-shortlist-model')).toHaveCount(0);
        await expect(page.getByLabel('Matching model', { exact: true })).toBeVisible();
        await expect(page.getByTestId('ai-priority-consent')).toBeVisible();
        await expect(disclosure).not.toContainText('shortlist');
      });
    }

    await test.step('Ollama: its status and installed models, no key, no Shortlist model and no consent', async () => {
      await vendor(page, 'ollama').click();
      await page.getByTestId('ai-activate-vendor').click();
      await expect(vendor(page, 'ollama')).toHaveAttribute('aria-pressed', 'true');
      await expect(hint).toContainText('Everything below uses the Ollama on this Mac');
      await expect(page.getByTestId('ai-ask-key')).toHaveCount(0);
      await expect(page.getByTestId('ai-ollama-status')).toHaveAttribute('data-status', 'running');
      await expect(page.getByTestId('ai-ollama-status-text')).toHaveText('Running · 3 models installed');
      await expect(page.getByTestId('ai-ollama-check')).toHaveText('Check again');
      await onlyAskModel('ollama');
      const askModel = page.getByTestId('ai-ask-ollama-model');
      // No saved model: the newest installed one that can use tools; the embedding-only model is in neither list.
      await expect(askModel).toHaveValue('stub-tools:latest');
      await expect(askModel.locator('option')).toHaveText(['stub-tools:latest']);
      await expect(page.getByText('Installed models that can use tools.')).toBeVisible();
      const matching = page.getByTestId('ai-matching-model');
      await expect(matching).toHaveValue('stub-tools:latest');
      await expect(matching.locator('option')).toHaveText(['stub-chat:latest', 'stub-tools:latest']);
      await expect(page.getByText('Installed models that can return structured answers.')).toBeVisible();
      await expect(page.getByTestId('ai-shortlist-model')).toHaveCount(0);
      await expect(page.getByTestId('ai-priority-consent')).toHaveCount(0);
      await expect(disclosure).toHaveText('Runs on this Mac in the background. Nothing leaves the device.');
      await expect(page.getByText('Use earlier Slack messages for matching')).toBeVisible();
    });

    await test.step('back on OpenRouter, its controls return; "Not available" appears nowhere', async () => {
      await vendor(page, 'openrouter').click();
      await page.getByTestId('ai-activate-vendor').click();
      await expect(page.getByTestId('ai-shortlist-model')).toBeVisible();
      await expect(page.getByTestId('ai-ollama-status')).toHaveCount(0);
      await onlyAskModel('openrouter');
      await expect(page.getByTestId('ai-settings')).not.toContainText('Not available');
      // A vendor change keeps consent (D8); a fresh profile starts with it on (D7).
      expect((await page.evaluate(() => window.brief.getLlmSettings())).priorityMatchingConsent).toBe(true);
    });
    expect(stub.requests.filter((r) => r.path === '/v1/chat/completions' || r.path === '/api/chat')).toEqual([]);
  } finally {
    await app?.close();
    await stub.stop();
    profile.cleanup();
  }
});

test('ask answers through the ollama stub', async () => {
  test.setTimeout(120_000);
  const lab: AskLab = await createAskLab();
  lab.model.script(() => text(['Answered ', 'on this Mac.']));
  try {
    const page = await lab.launch();
    await page.setViewportSize({ width: 1280, height: 860 });
    await go(page, '/settings/search-and-assistant?tab=ai-provider');
    await vendor(page, 'ollama').click();
    await page.getByTestId('ai-activate-vendor').click();
    await expect(page.getByTestId('ai-ollama-status')).toHaveAttribute('data-status', 'running');

    await go(page, '/ask');
    await expect(page.getByTestId('ask-model')).toHaveText('stub-tools:latest');
    await page.getByTestId('ask-question').fill('What is the plan?');
    await page.getByTestId('ask-question').press('Enter');
    await expect(page.locator('.ask-answer__text')).toContainText('Answered on this Mac.', { timeout: 30_000 });
    const answer = lab.rows<{ id: string }>("SELECT id FROM chat_messages WHERE role='assistant'")[0]!;
    expect(await lab.settled(answer.id)).toBe('complete');
    expect(
      lab.rows<{ provider: string; model_id: string; tier: number }>(
        'SELECT provider, model_id, tier FROM chat_messages WHERE id=?',
        answer.id,
      )[0],
    ).toEqual({ provider: 'local', model_id: 'stub-tools:latest', tier: 0 });
    // The chat request named the model main picked, after a catalog read at the stub's address.
    expect(lab.model.requests.length).toBeGreaterThanOrEqual(1);
    expect((lab.model.requests[0] as unknown as { model?: string }).model).toBe('stub-tools:latest');
    expect(lab.model.ollamaRequests.map((r) => r.path)).toContain('/api/version');
  } finally {
    await lab.cleanup();
  }
});

test('ollama not running blocks ask', async () => {
  test.setTimeout(180_000);
  const lab: AskLab = await createAskLab();
  lab.model.script(() => text('Answered once Ollama runs.'));
  // The stub's port, with nothing listening on it until the test starts the stub again.
  const port = Number(new URL(lab.model.url).port);
  await lab.model.stop();
  try {
    const page = await lab.launch();
    await page.setViewportSize({ width: 1280, height: 860 });
    await lab.selectBackend('ollama');
    const chats = () => lab.count('SELECT count(*) n FROM chats');

    await test.step('Settings says Ollama is not running and offers Check again', async () => {
      await go(page, '/settings/search-and-assistant?tab=ai-provider');
      await expect(page.getByTestId('ai-ollama-status')).toHaveAttribute('data-status', 'not-running');
      await expect(page.getByTestId('ai-ollama-status-text')).toHaveText('Not running on this Mac');
      // Open Ollama when the app is installed on this Mac, else Get Ollama.
      await expect(page.getByTestId('ai-ollama-open').or(page.getByTestId('ai-ollama-get'))).toBeVisible();
      await expect(page.getByTestId('ai-priority-matching-disclosure')).toHaveText(
        'Matching waits until Ollama is running.',
      );
    });

    await test.step('the question box holds Send, and nothing is stored or sent', async () => {
      await go(page, '/ask');
      const caption = page.getByTestId('ask-caption');
      await expect(caption).toContainText('Ollama is not running on this Mac.');
      await expect(caption).toHaveAttribute('data-blocked', 'true');
      await expect(page.getByTestId('ask-settings-link')).toBeVisible();
      const box = page.getByTestId('ask-question');
      await box.fill('What is the plan?');
      await expect(page.getByTestId('ask-send')).toBeDisabled();
      await box.press('Enter');
      await expect(box).toHaveValue('What is the plan?');
      expect(chats()).toBe(0);
      expect(lab.model.requests).toHaveLength(0);
    });

    await test.step('after Ollama starts, Check again lets Ask answer without a relaunch', async () => {
      await lab.model.start(port);
      await go(page, '/settings/search-and-assistant?tab=ai-provider');
      await page.getByTestId('ai-ollama-check').click();
      await expect(page.getByTestId('ai-ollama-status')).toHaveAttribute('data-status', 'running');
      await go(page, '/ask');
      await expect(page.getByTestId('ask-model')).toHaveText('stub-tools:latest');
      await page.getByTestId('ask-question').fill('What is the plan?');
      await page.getByTestId('ask-question').press('Enter');
      await expect(page.locator('.ask-answer__text')).toContainText('Answered once Ollama runs.', {
        timeout: 30_000,
      });
    });

    await test.step('Ollama stopping during an answer fails it with Retry, and nothing goes elsewhere', async () => {
      const held = hold();
      lab.model.script(() => held.reply);
      const before = lab.model.requests.length;
      await page.getByTestId('ask-question').fill('And the venue?');
      await page.getByTestId('ask-question').press('Enter');
      await expect.poll(() => lab.model.requests.length).toBeGreaterThan(before);
      await lab.model.stop();
      await expect(page.getByTestId('ask-answer-error').last()).toContainText('Ollama is not running on this Mac', {
        timeout: 30_000,
      });
      await expect(page.getByRole('button', { name: 'Retry' }).last()).toBeVisible();
      const failed = lab.rows<{ status: string; provider: string }>(
        "SELECT status, provider FROM chat_messages WHERE role='assistant' ORDER BY created_at DESC LIMIT 1",
      )[0];
      expect(failed).toEqual({ status: 'error', provider: 'local' });
    });
  } finally {
    await lab.cleanup();
  }
});

test('claude fixture matches in one stage', async () => {
  test.setTimeout(180_000);
  const PRIORITY = 'Decide which product owns backup itinerary';
  const profile = createTestProfile();
  // A prepared brief.db and no preferences file: not a fresh profile, so consent starts off (D7) and is saved below.
  const targets = await seedSlackPriorityConversations(profile.profileDir);
  const fixture = join(profile.profileDir, 'priority-match-fixture.json');
  writeFileSync(fixture, JSON.stringify([{ contains: '', answers: { [PRIORITY]: 1 } }]));
  let app: ElectronApplication | undefined;
  try {
    app = await launch(profile.profileDir, {
      BRIEF_PRIORITY_MATCH_FIXTURE: fixture,
      BRIEF_OLLAMA_ORIGIN: 'http://127.0.0.1:1',
    });
    expect(await app.evaluate(() => process.env.BRIEF_PRIORITY_MATCH_FIXTURE)).toBe(fixture);
    const page = await openWindow(app);
    expect((await page.evaluate(() => window.brief.getLlmSettings())).priorityMatchingConsent).toBe(false);
    await page.evaluate(() =>
      window.brief.setLlmSettings({ ask: { backend: 'anthropic' }, priorityMatchingConsent: true }),
    );

    await go(page, '/settings/search-and-assistant?tab=ai-provider');
    await expect(vendor(page, 'anthropic')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('ai-shortlist-model')).toHaveCount(0);
    await expect(page.getByTestId('ai-priority-consent')).toBeChecked();
    await expect(page.getByTestId('ai-priority-matching-disclosure')).toContainText('to Anthropic in the background.');

    await page.evaluate(() => {
      const observed: string[] = [];
      window.brief.onPriorityMatchingStatus((status) => observed.push(status.state));
      Object.assign(window, { matchingStates: observed });
    });
    const added = await page.evaluate((text) => window.brief.addPriority({ quadrant: 1, text }), PRIORITY);
    expect(added.ok).toBe(true);

    const ids = Object.values(targets);
    const answered = (): number => {
      const db = new Database(join(profile.profileDir, 'brief.db'), { readonly: true });
      try {
        return (
          db
            .prepare(
              `SELECT count(*) n FROM inbox_priority_answers a JOIN inbox_priorities p ON p.id=a.priority_id
               WHERE p.text=? AND a.probability=1 AND a.record_id IN (${ids.map(() => '?').join(',')})`,
            )
            .get(PRIORITY, ...ids) as { n: number }
        ).n;
      } finally {
        db.close();
      }
    };
    await expect.poll(answered, { timeout: 60_000 }).toBe(ids.length);
    const states = await page.evaluate(() => (window as unknown as { matchingStates: string[] }).matchingStates);
    // One stage: straight to the matching progress, never a ranking stage (D2).
    expect(states).toContain('matching');
    expect(states).not.toContain('ranking');
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
