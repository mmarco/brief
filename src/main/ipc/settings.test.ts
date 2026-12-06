import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REQUESTS } from '../../shared/web/ipc/contract';
import { createSettingsIpc } from './settings';
import type { AskModelList } from '../../shared/web/askBackends';
import type { DecisionProviderId } from '../../shared/web/decisionProviders';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-settings-ipc-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function handlers() {
  return createSettingsIpc({
    prefsPath: () => join(dir, 'preferences.json'),
    localAskModel: {} as never,
    llmapiModels: vi.fn(),
    openRouterModels: vi.fn(),
    decisionModels: vi.fn(),
    openAiModels: { askModels: vi.fn(), reset: vi.fn() },
    askKeys: {} as never,
    openExternal: vi.fn(),
  });
}

it('declares the recent emoji add as a strict effect of one standard or custom emoji', () => {
  const schema = REQUESTS.addRecentEmoji.args;
  const accountId = '00000000-0000-4000-8000-000000000001';
  expect(REQUESTS.addRecentEmoji.execution).toBe('effect');
  expect(REQUESTS.getRecentEmoji.execution).toBe('main-state-read');
  expect(schema.safeParse([{ char: '🎉' }]).success).toBe(true);
  expect(schema.safeParse([{ custom: 'shipit', accountId }]).success).toBe(true);
  expect(schema.safeParse([{ custom: 'shipit' }]).success).toBe(false);
  expect(schema.safeParse([{ custom: 'ship it', accountId }]).success).toBe(false);
  expect(schema.safeParse([{ char: '🎉', custom: 'shipit', accountId }]).success).toBe(false);
  expect(schema.safeParse([{ char: '' }]).success).toBe(false);
});

it('records a chosen emoji first and reads the list back', () => {
  const h = handlers();
  expect(h.getRecentEmoji()).toEqual([]);
  h.addRecentEmoji({} as never, { char: '👍' });
  expect(h.addRecentEmoji({} as never, { custom: 'shipit', accountId: 'a' })).toEqual([
    { custom: 'shipit', accountId: 'a' },
    { char: '👍' },
  ]);
  expect(h.getRecentEmoji()).toEqual([{ custom: 'shipit', accountId: 'a' }, { char: '👍' }]);
});

// unify-ai-provider D5: priority matching re-checks after any provider's key changes, and after a change of the
// provider, the decision models or the switch; nothing else.
function prioritySettingsHandlers() {
  const status = { anthropic: 'missing', llmapi: 'saved', openrouter: 'missing', openai: 'missing' } as const;
  const onAskSettingsChanged = vi.fn();
  const onPrioritySettingsChanged = vi.fn();
  const openAiModelsReset = vi.fn();
  const env = { OPENAI_API_KEY: 'openai-environment-fixture' };
  const h = createSettingsIpc({
    prefsPath: () => join(dir, 'preferences.json'),
    localAskModel: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) } as never,
    llmapiModels: vi.fn(),
    openRouterModels: vi.fn(),
    decisionModels: vi.fn(),
    openAiModels: { askModels: vi.fn(), reset: openAiModelsReset },
    askKeys: {
      resolveRouterEnv: vi.fn(() => env),
      keyStatus: vi.fn(() => ({ ...status, openai: 'environment' as const })),
      save: vi.fn(() => status),
      remove: vi.fn(() => status),
    },
    openExternal: vi.fn(),
    onAskSettingsChanged,
    onPrioritySettingsChanged,
  });
  const setLlm = (patch: Parameters<typeof h.setLlmSettings>[1]) => h.setLlmSettings({} as never, patch);
  return { h, setLlm, onAskSettingsChanged, onPrioritySettingsChanged, openAiModelsReset };
}

it('tells priority matching when any provider key is saved, replaced or removed', () => {
  const { h, onAskSettingsChanged, onPrioritySettingsChanged } = prioritySettingsHandlers();
  h.saveAskKey({} as never, { backend: 'llmapi', key: 'first' });
  h.saveAskKey({} as never, { backend: 'llmapi', key: 'second' });
  h.removeAskKey({} as never, { backend: 'llmapi' });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(3);
  h.saveAskKey({} as never, { backend: 'anthropic', key: 'claude' });
  h.removeAskKey({} as never, { backend: 'anthropic' });
  h.saveAskKey({} as never, { backend: 'openrouter', key: 'openrouter' });
  h.removeAskKey({} as never, { backend: 'openrouter' });
  h.saveAskKey({} as never, { backend: 'openai', key: 'openai' });
  h.removeAskKey({} as never, { backend: 'openai' });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(9);
  expect(onAskSettingsChanged).toHaveBeenCalledTimes(9);
});

it('tells priority matching when the switch changes, and not for another Ask setting', () => {
  const { setLlm, onPrioritySettingsChanged } = prioritySettingsHandlers();
  expect(setLlm({ ask: { systemPrompt: 'Be brief.' } }).priorityMatching).toBe(true);
  setLlm({ ask: { models: { openai: 'gpt-6-luna' } } });
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
  expect(setLlm({ priorityMatching: false }).priorityMatching).toBe(false);
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
  setLlm({ priorityMatching: false });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
  expect(setLlm({ priorityMatching: true }).priorityMatching).toBe(true);
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(2);
});

it('tells priority matching when the provider changes', () => {
  const { setLlm, onPrioritySettingsChanged } = prioritySettingsHandlers();
  setLlm({ ask: { backend: 'anthropic' } });
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
  expect(setLlm({ ask: { backend: 'openrouter' } }).ask.backend).toBe('openrouter');
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
  setLlm({ ask: { backend: 'openai' } });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(2);
});

it('tells priority matching when a decision model changes', () => {
  const { setLlm, onPrioritySettingsChanged } = prioritySettingsHandlers();
  expect(setLlm({ decisionModels: { openrouter: 'google/gemini-decision-1' } }).decisionModels.openrouter).toBe(
    'google/gemini-decision-1',
  );
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
  setLlm({ decisionModels: { openrouter: 'google/gemini-decision-1' } });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
  setLlm({ decisionModels: { openrouter: null } });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(2);
});

it('reports OpenAI readiness and its key status, never the key', () => {
  const { h } = prioritySettingsHandlers();
  const readiness = h.getAskBackendReadiness();
  expect(readiness).toMatchObject({ openai: true, anthropic: false, keyStatus: { openai: 'environment' } });
  expect(JSON.stringify(readiness)).not.toContain('openai-environment-fixture');
});

// unify-ai-provider D7: the decision model lists and the OpenAI Ask list, read in main; never a key.
it('answers the decision model list of the asked provider, and the OpenAI Ask list', async () => {
  const lists: Record<DecisionProviderId, AskModelList> = {
    llmapi: { status: 'ok', models: [{ id: 'jev-latest', name: 'Jev', family: 'jev', deprecated: false }] },
    openrouter: { status: 'unavailable' },
    openai: { status: 'ok', models: [] },
  };
  const decisionModels = vi.fn(async (provider: DecisionProviderId) => lists[provider]);
  const askModels = vi.fn(async () => ({ status: 'unavailable' as const }));
  const h = createSettingsIpc({
    prefsPath: () => join(dir, 'preferences.json'),
    localAskModel: {} as never,
    llmapiModels: vi.fn(),
    openRouterModels: vi.fn(),
    decisionModels,
    openAiModels: { askModels, reset: vi.fn() },
    askKeys: {} as never,
    openExternal: vi.fn(),
  });
  for (const provider of ['llmapi', 'openrouter', 'openai'] as const)
    expect(await h.getDecisionModels({} as never, provider)).toEqual(lists[provider]);
  expect(decisionModels.mock.calls.map(([p]) => p)).toEqual(['llmapi', 'openrouter', 'openai']);
  expect(await h.getOpenAiModels()).toEqual({ status: 'unavailable' });
  expect(REQUESTS.getDecisionModels.args.safeParse(['anthropic']).success).toBe(false);
});

it('forgets the OpenAI model list on every key save or removal', () => {
  const { h, openAiModelsReset } = prioritySettingsHandlers();
  h.saveAskKey({} as never, { backend: 'openai', key: 'k' });
  h.removeAskKey({} as never, { backend: 'openai' });
  h.saveAskKey({} as never, { backend: 'llmapi', key: 'k' });
  expect(openAiModelsReset).toHaveBeenCalledTimes(3);
});
