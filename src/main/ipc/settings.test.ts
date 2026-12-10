import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REQUESTS } from '../../shared/web/ipc/contract';
import { createSettingsIpc } from './settings';
import type { AskModelList } from '../../shared/web/askBackends';
import type { DecisionProviderId } from '../../shared/web/decisionProviders';
import { open } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { addPriority, setPriorityContextSettings } from '../../db/inbox/priorities';
import { suppressDisallowedPriorityHistory } from '../../db/inbox/priorityAnswers';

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
    openRouterStructuredModels: vi.fn(),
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

it('exposes validated Slack context choices and restarts matching only after a mode change', async () => {
  const db = open(':memory:');
  const onPrioritySettingsChanged = vi.fn();
  const onPriorityContextNarrowed = vi.fn();
  try {
    const h = createSettingsIpc({
      prefsPath: () => join(dir, 'preferences.json'),
      db: () => db,
      onPrioritySettingsChanged,
      onPriorityContextNarrowed,
      localAskModel: {} as never,
      llmapiModels: vi.fn(),
      openRouterModels: vi.fn(),
      openRouterStructuredModels: vi.fn(),
      decisionModels: vi.fn(),
      openAiModels: { askModels: vi.fn(), reset: vi.fn() },
      askKeys: {} as never,
      openExternal: vi.fn(),
    });
    expect(
      REQUESTS.setPriorityContextSettings.args.safeParse([{ historyEnabled: true, includeSentReplies: true }]).success,
    ).toBe(true);
    expect(REQUESTS.setPriorityContextSettings.args.safeParse([{ historyEnabled: 'yes' }]).success).toBe(false);
    expect(REQUESTS.setPriorityContextSettings.args.safeParse([{ modeRevision: 4 }]).success).toBe(false);
    expect(h.getPriorityContextSettings()).toEqual({
      historyEnabled: false,
      includeSentReplies: false,
      modeRevision: 0,
    });
    await h.setPriorityContextSettings({} as never, { includeSentReplies: true });
    expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
    await h.setPriorityContextSettings({} as never, { historyEnabled: true });
    expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
    expect(await h.setPriorityContextSettings({} as never, { historyEnabled: true })).toMatchObject({
      modeRevision: 1,
    });
    expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
    await h.setPriorityContextSettings({} as never, { includeSentReplies: false });
    expect(onPriorityContextNarrowed).toHaveBeenCalledTimes(1);
    expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});

it('suppresses an in-window answer that used a sent reply before the narrower setting returns', async () => {
  const db = open(':memory:');
  try {
    const now = Date.now();
    const record = seedRecord(db, 'slack', 'settings-narrow', {
      edit: (payload) => {
        if (payload.source === 'slack' && payload.type === 'message') payload.timestamp = now - 1000;
      },
    }).id;
    const priority = addPriority(db, 1, 'Decide ownership', now - 1000);
    setPriorityContextSettings(db, { historyEnabled: true, includeSentReplies: true });
    db.prepare(
      `INSERT INTO inbox_priority_answers(record_id,priority_id,probability,answered_at,mode_revision,evidence_signature,evidence_dependencies_json)
      VALUES(?,?,0.8,?,1,'signature',?)`,
    ).run(record, priority.id, now, JSON.stringify({ turns: [{ itemId: 'sent', outgoing: true }] }));
    const h = createSettingsIpc({
      prefsPath: () => join(dir, 'preferences.json'),
      db: () => db,
      onPriorityContextNarrowed: (current) => suppressDisallowedPriorityHistory(current, now),
      localAskModel: {} as never,
      llmapiModels: vi.fn(),
      openRouterModels: vi.fn(),
      openRouterStructuredModels: vi.fn(),
      decisionModels: vi.fn(),
      openAiModels: { askModels: vi.fn(), reset: vi.fn() },
      askKeys: {} as never,
      openExternal: vi.fn(),
    });
    await h.setPriorityContextSettings({} as never, { includeSentReplies: false });
    expect(db.prepare('SELECT 1 FROM inbox_priority_answers WHERE record_id=?').get(record)).toBeUndefined();
  } finally {
    db.close();
  }
});

// unify-ai-provider D5: priority matching re-checks after any provider's key changes, and after a change of the
// provider, the decision models or the switch; nothing else.
function prioritySettingsHandlers() {
  const onSummaryRouteChanged = vi.fn();
  const status = { anthropic: 'missing', llmapi: 'saved', openrouter: 'missing', openai: 'missing' } as const;
  const onAskSettingsChanged = vi.fn();
  const onPrioritySettingsChanged = vi.fn();
  const openAiModelsReset = vi.fn();
  const env = { OPENAI_API_KEY: 'openai-environment-fixture' };
  const h = createSettingsIpc({
    onSummaryRouteChanged,
    prefsPath: () => join(dir, 'preferences.json'),
    localAskModel: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) } as never,
    llmapiModels: vi.fn(),
    openRouterModels: vi.fn(),
    openRouterStructuredModels: vi.fn(),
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
  return { h, setLlm, onAskSettingsChanged, onPrioritySettingsChanged, openAiModelsReset, onSummaryRouteChanged };
}

it('invalidates pending row summaries when the active Assistant model changes', () => {
  const { setLlm, onSummaryRouteChanged } = prioritySettingsHandlers();
  setLlm({ ask: { backend: 'openai' } });
  onSummaryRouteChanged.mockClear();
  setLlm({ ask: { models: { openai: 'summary-model-test' } } });
  expect(onSummaryRouteChanged).toHaveBeenCalledOnce();
  setLlm({ ask: { systemPrompt: 'A different Ask prompt' } });
  expect(onSummaryRouteChanged).toHaveBeenCalledOnce();
});

it('keeps valid row summaries when only Assistant reasoning effort changes', () => {
  const { setLlm, onSummaryRouteChanged } = prioritySettingsHandlers();
  setLlm({ ask: { backend: 'llmapi', efforts: { llmapi: 'low' } } });
  onSummaryRouteChanged.mockClear();
  setLlm({ ask: { efforts: { llmapi: 'high' } } });
  expect(onSummaryRouteChanged).not.toHaveBeenCalled();
});

it('invalidates row summaries for an Assistant route or key change without restarting matching', () => {
  const { h, setLlm, onSummaryRouteChanged, onPrioritySettingsChanged } = prioritySettingsHandlers();
  setLlm({ ask: { backend: 'openai' } });
  expect(onSummaryRouteChanged).toHaveBeenCalledOnce();
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
  h.saveAskKey({} as never, { backend: 'openai', key: 'first' });
  h.saveAskKey({} as never, { backend: 'openai', key: 'replacement' });
  h.removeAskKey({} as never, { backend: 'openai' });
  expect(onSummaryRouteChanged).toHaveBeenCalledTimes(4);
  h.saveAskKey({} as never, { backend: 'llmapi', key: 'unrelated' });
  expect(onSummaryRouteChanged).toHaveBeenCalledTimes(4);
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
});

it('tells priority matching when a selected matching provider key is saved, replaced or removed', () => {
  const { h, onAskSettingsChanged, onPrioritySettingsChanged } = prioritySettingsHandlers();
  h.saveAskKey({} as never, { backend: 'llmapi', key: 'first' });
  h.saveAskKey({} as never, { backend: 'llmapi', key: 'second' });
  h.removeAskKey({} as never, { backend: 'llmapi' });
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
  h.saveAskKey({} as never, { backend: 'anthropic', key: 'claude' });
  h.removeAskKey({} as never, { backend: 'anthropic' });
  h.saveAskKey({} as never, { backend: 'openrouter', key: 'openrouter' });
  h.removeAskKey({} as never, { backend: 'openrouter' });
  h.saveAskKey({} as never, { backend: 'openai', key: 'openai' });
  h.removeAskKey({} as never, { backend: 'openai' });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(2);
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

it('restarts matching only for its own routes, consent or switch', () => {
  const { setLlm, onPrioritySettingsChanged } = prioritySettingsHandlers();
  setLlm({ ask: { backend: 'openrouter' } });
  setLlm({ decisionModels: { openrouter: 'google/gemini-decision-1' } });
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
  setLlm({ priorityMatchingConsent: true });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
  setLlm({ priorityReranker: { provider: 'openrouter', model: 'mongodb/rerank-2.5' } });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(2);
  setLlm({ priorityClassifier: { provider: 'anthropic', kind: 'chat', model: 'claude-sonnet-5' } });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(3);
});

it('does not restart priority matching when Ask changes its provider', () => {
  const { setLlm, onPrioritySettingsChanged } = prioritySettingsHandlers();
  setLlm({ ask: { backend: 'anthropic' } });
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
  expect(setLlm({ ask: { backend: 'openrouter' } }).ask.backend).toBe('openrouter');
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
  setLlm({ ask: { backend: 'openai' } });
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
});

it('does not restart priority matching when an old Ask decision slot changes', () => {
  const { setLlm, onPrioritySettingsChanged } = prioritySettingsHandlers();
  expect(setLlm({ decisionModels: { openrouter: 'google/gemini-decision-1' } }).decisionModels.openrouter).toBe(
    'google/gemini-decision-1',
  );
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
  setLlm({ decisionModels: { openrouter: 'google/gemini-decision-1' } });
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
  setLlm({ decisionModels: { openrouter: null } });
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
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
    openRouterStructuredModels: vi.fn(),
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

it('serves the structured OpenRouter catalog separately from Ask models', async () => {
  const structured = {
    status: 'ok' as const,
    models: [{ id: 'z-ai/glm-5.3', name: 'GLM', family: 'z-ai', deprecated: false }],
  };
  const h = createSettingsIpc({
    prefsPath: () => join(dir, 'preferences.json'),
    localAskModel: {} as never,
    llmapiModels: vi.fn(),
    openRouterModels: vi.fn(async () => ({ status: 'unavailable' as const })),
    openRouterStructuredModels: vi.fn(async () => structured),
    decisionModels: vi.fn(),
    openAiModels: { askModels: vi.fn(), reset: vi.fn() },
    askKeys: {} as never,
    openExternal: vi.fn(),
  });
  expect(await h.getOpenRouterStructuredModels()).toEqual(structured);
  expect(REQUESTS.getOpenRouterStructuredModels.args.safeParse(['unexpected']).success).toBe(false);
});

it('forgets the OpenAI model list on every key save or removal', () => {
  const { h, openAiModelsReset } = prioritySettingsHandlers();
  h.saveAskKey({} as never, { backend: 'openai', key: 'k' });
  h.removeAskKey({} as never, { backend: 'openai' });
  h.saveAskKey({} as never, { backend: 'llmapi', key: 'k' });
  expect(openAiModelsReset).toHaveBeenCalledTimes(3);
});
