import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as childProcess from 'node:child_process';

// No process may start from Settings' Ollama actions: every spawn path is a spy that never runs.
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn(),
  execFile: vi.fn(),
  exec: vi.fn(),
}));
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REQUESTS } from '../../shared/web/ipc/contract';
import * as provider from '../fileIndex/provider';
import { visionVersion } from '../../shared/web/providerSettings';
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

function handlers(extra: Partial<Parameters<typeof createSettingsIpc>[0]> = {}) {
  return createSettingsIpc({
    prefsPath: () => join(dir, 'preferences.json'),
    llmapiModels: vi.fn(),
    openRouterModels: vi.fn(),
    openRouterStructuredModels: vi.fn(),
    decisionModels: vi.fn(),
    openAiModels: { askModels: vi.fn(), reset: vi.fn() },
    askKeys: {} as never,
    openExternal: vi.fn(),
    ...extra,
  });
}

it('validates and commits sparse automatic download choices through settings', () => {
  const schema = REQUESTS.setPreferences.args;
  expect(schema.safeParse([{ automaticDownloads: { slack: 50, gmail: 'manual' } }]).success).toBe(true);
  expect(schema.safeParse([{ automaticDownloads: { slack: 12 } }]).success).toBe(false);
  const h = handlers();
  expect(h.setPreferences({} as never, { automaticDownloads: { slack: 50 } }).automaticDownloads).toEqual({
    slack: 50,
  });
  expect(h.getPreferences().automaticDownloads).toEqual({ slack: 50 });
  expect(h.setPreferences({} as never, { automaticDownloads: {} }).automaticDownloads).toEqual({});
});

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
    expect(
      REQUESTS.setPriorityContextSettings.args.safeParse([{ teamsHistoryEnabled: true, teamsIncludeSentReplies: true }])
        .success,
    ).toBe(true);
    expect(h.getPriorityContextSettings()).toMatchObject({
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

// simplify-ai-provider-settings D1 (task 2.4): priority matching re-checks after the vendor's own key changes, and
// after a change of the vendor, its Matching model, the Shortlist model, consent or the switch; nothing else.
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

it('invalidates row summaries for an Assistant route or key change; an Ask model change keeps matching', () => {
  const { h, setLlm, onSummaryRouteChanged, onPrioritySettingsChanged } = prioritySettingsHandlers();
  setLlm({ ask: { backend: 'openai' } });
  expect(onSummaryRouteChanged).toHaveBeenCalledOnce();
  onPrioritySettingsChanged.mockClear();
  setLlm({ ask: { models: { openai: 'gpt-6-sol' } } });
  expect(onSummaryRouteChanged).toHaveBeenCalledTimes(2);
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
  h.saveAskKey({} as never, { backend: 'openai', key: 'first' });
  h.saveAskKey({} as never, { backend: 'openai', key: 'replacement' });
  h.removeAskKey({} as never, { backend: 'openai' });
  expect(onSummaryRouteChanged).toHaveBeenCalledTimes(5);
  h.saveAskKey({} as never, { backend: 'llmapi', key: 'unrelated' });
  expect(onSummaryRouteChanged).toHaveBeenCalledTimes(5);
});

it('tells priority matching when the selected vendor key is saved, replaced or removed', () => {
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
  setLlm({ priorityMatchingConsent: false });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
  // A Matching model of a vendor that is not selected changes no route.
  setLlm({ matchingModels: { openai: 'gpt-6-sol' } });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
});

it('vendor change restarts matching once', () => {
  const { setLlm, onPrioritySettingsChanged } = prioritySettingsHandlers();
  expect(setLlm({ ask: { backend: 'anthropic' } }).ask.backend).toBe('anthropic');
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
  setLlm({ ask: { backend: 'anthropic' } });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
  setLlm({ ask: { backend: 'ollama' } });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(2);
});

it('matching model change restarts once', () => {
  const { setLlm, onPrioritySettingsChanged } = prioritySettingsHandlers();
  setLlm({ ask: { backend: 'openai' } });
  onPrioritySettingsChanged.mockClear();
  setLlm({ matchingModels: { openai: 'gpt-6-sol' } });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
  setLlm({ matchingModels: { openai: 'gpt-6-sol' } });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
  // Back to the default is a change too.
  setLlm({ matchingModels: { openai: null } });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(2);
});

it('shortlist change restarts once', () => {
  const { setLlm, onPrioritySettingsChanged } = prioritySettingsHandlers();
  setLlm({ shortlistModel: 'mongodb/rerank-3' });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
  setLlm({ shortlistModel: 'mongodb/rerank-3' });
  expect(onPrioritySettingsChanged).toHaveBeenCalledTimes(1);
  // On a vendor without a shortlist, the Shortlist model changes no route.
  setLlm({ ask: { backend: 'llmapi' } });
  onPrioritySettingsChanged.mockClear();
  setLlm({ shortlistModel: 'amazon/rerank-v1' });
  expect(onPrioritySettingsChanged).not.toHaveBeenCalled();
});

it('does not restart priority matching when Ask changes its model or instructions', () => {
  const { setLlm, onPrioritySettingsChanged } = prioritySettingsHandlers();
  setLlm({ ask: { models: { openrouter: 'some/ask-model' } } });
  setLlm({ ask: { systemPrompt: 'Answer briefly.' } });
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

// Value: protects=ask-backends "Ollama status" actions (D4): Brief opens the installed app or the download page and
// never starts, installs or pulls anything itself; fails_when=Open Ollama spawns a process, opens a path that is not
// there, or Get Ollama opens another URL; seam=createSettingsIpc ollama handlers
describe('Ollama settings IPC', () => {
  const catalog = {
    state: 'running' as const,
    version: '0.13.0',
    installed: 1,
    ask: [],
    matching: [],
  };
  function ollamaHandlers(o: { existing?: string[]; platform?: NodeJS.Platform } = {}) {
    const openPath = vi.fn(async () => '');
    const openExternal = vi.fn(async () => undefined);
    const readCatalog = vi.fn(async () => catalog);
    const h = createSettingsIpc({
      prefsPath: () => join(dir, 'preferences.json'),
      llmapiModels: vi.fn(),
      openRouterModels: vi.fn(),
      openRouterStructuredModels: vi.fn(),
      decisionModels: vi.fn(),
      openAiModels: { askModels: vi.fn(), reset: vi.fn() },
      askKeys: {} as never,
      openExternal,
      ollama: {
        catalog: readCatalog,
        exists: (path) => (o.existing ?? []).includes(path),
        homeDir: () => '/Users/test',
        platform: o.platform ?? 'darwin',
        openPath,
      },
    });
    return { h, openPath, openExternal, readCatalog };
  }

  it('declares the four channels: two reads and two effects', () => {
    expect(REQUESTS.getOllamaCatalog.execution).toBe('specialized-read');
    expect(REQUESTS.getOllamaCatalog.args.safeParse([true]).success).toBe(true);
    expect(REQUESTS.getOllamaCatalog.args.safeParse(['yes']).success).toBe(false);
    expect(REQUESTS.ollamaAppInstalled.execution).toBe('main-state-read');
    expect(REQUESTS.openOllama.execution).toBe('effect');
    expect(REQUESTS.getOllama.execution).toBe('effect');
  });

  it('reads the catalog, again on Check again', async () => {
    const { h, readCatalog } = ollamaHandlers();
    await expect(h.getOllamaCatalog({} as never, false)).resolves.toEqual(catalog);
    await h.getOllamaCatalog({} as never, true);
    expect(readCatalog.mock.calls).toEqual([[false], [true]]);
  });

  it('openOllama opens the installed app and spawns nothing', async () => {
    const userApp = join('/Users/test', 'Applications', 'Ollama.app');
    const system = ollamaHandlers({ existing: ['/Applications/Ollama.app', userApp] });
    await system.h.openOllama();
    expect(system.openPath.mock.calls).toEqual([['/Applications/Ollama.app']]);
    const user = ollamaHandlers({ existing: [userApp] });
    await user.h.openOllama();
    expect(user.openPath.mock.calls).toEqual([[userApp]]);
    expect(childProcess.spawn).not.toHaveBeenCalled();
    expect(childProcess.execFile).not.toHaveBeenCalled();
    expect(childProcess.exec).not.toHaveBeenCalled();
  });

  it('ollamaAppInstalled false when neither path exists', async () => {
    const none = ollamaHandlers();
    expect(none.h.ollamaAppInstalled()).toBe(false);
    await none.h.openOllama();
    expect(none.openPath).not.toHaveBeenCalled();
    expect(ollamaHandlers({ existing: ['/Applications/Ollama.app'] }).h.ollamaAppInstalled()).toBe(true);
    // On Windows only Check again and Get Ollama show.
    expect(ollamaHandlers({ existing: ['/Applications/Ollama.app'], platform: 'win32' }).h.ollamaAppInstalled()).toBe(
      false,
    );
  });

  it('getOllama opens the download page', async () => {
    const { h, openExternal, openPath } = ollamaHandlers();
    await h.getOllama();
    expect(openExternal.mock.calls).toEqual([['https://ollama.com/download']]);
    expect(openPath).not.toHaveBeenCalled();
  });
});
it('rejects activation and cross-provider patches and serializes saves', async () => {
  const h = handlers(),
    event = {} as never;
  const current = h.getLlmSettings();
  const base = {
    active: current.ask.backend,
    vendor: current.ask.backend,
    expected: { llm: JSON.stringify(current) },
    llm: { priorityMatching: !current.priorityMatching },
  };
  const schema = REQUESTS.saveProviderSettings.args;
  for (const llm of [{ ask: { backend: 'openai' } }, { ask: { models: { openai: 'model' } } }, { unexpected: true }])
    expect(schema.safeParse([{ ...base, llm }]).success).toBe(false);
  expect(schema.safeParse([{ ...base, vendor: 'anthropic' }]).success).toBe(false);
  const [saved, duplicate] = await Promise.all([
    h.saveProviderSettings(event, base),
    h.saveProviderSettings(event, base),
  ]);
  expect(saved.saved).toEqual(['llm']);
  expect(duplicate.error).toBe('busy');
  expect((await h.saveProviderSettings(event, base)).error).toBe('stale');
  expect(h.getLlmSettings().ask.backend).toBe(current.ask.backend);
});
it('validates a proposed key and route together and retries only unconfirmed writes', async () => {
  const route = vi.spyOn(provider, 'checkRoute').mockRejectedValueOnce(Error('bad route')).mockResolvedValue(undefined);
  const commitVision = vi.fn().mockImplementationOnce(() => {
    throw Error('offline');
  });
  const save = vi.fn();
  const h = handlers({
    askKeys: { save, keyStatus: () => ({ openrouter: 'missing' }), resolveRouterEnv: () => ({}) } as never,
    fileIndex: { handlers: { fileIndexStatus: () => ({ policy: null }) } as never, commitVision },
  });
  const change = {
    active: 'openrouter',
    vendor: 'openrouter',
    expected: { key: 'missing:0', vision: visionVersion(null) },
    credential: { action: 'set', key: 'test-credential' },
    vision: { enabled: true, model: 'fixture/model' },
  } as const;
  try {
    const event = {} as never;
    expect(await h.saveProviderSettings(event, change)).toEqual({ saved: [], error: 'vision' });
    expect(save).not.toHaveBeenCalled();
    expect(commitVision).not.toHaveBeenCalled();
    expect(Object.values(route.mock.calls[0]![0].env)).toContain('test-credential');
    expect(await h.saveProviderSettings(event, change)).toEqual({ saved: ['key'], error: 'vision' });
    expect(await h.saveProviderSettings(event, change)).toEqual({ saved: [], error: 'stale' });
    expect(
      await h.saveProviderSettings(event, {
        active: change.active,
        vendor: change.vendor,
        expected: { vision: change.expected.vision },
        vision: change.vision,
      }),
    ).toEqual({ saved: ['vision'] });
    expect(save).toHaveBeenCalledTimes(1);
  } finally {
    route.mockRestore();
  }
});
it('applies a restriction before saving a new key and preserves unrelated context', async () => {
  const db = open(':memory:');
  try {
    const order: string[] = [];
    const h = handlers({
      db: () => db,
      askKeys: { keyStatus: () => ({ openrouter: 'missing' }), save: () => order.push('key') } as never,
      fileIndex: {
        handlers: { fileIndexStatus: () => ({ policy: null }) } as never,
        commitVision: () => {
          order.push('disable');
        },
      },
    });
    const result = await h.saveProviderSettings({} as never, {
      vendor: 'openrouter',
      active: 'openrouter',
      expected: {
        key: 'missing:0',
        vision: visionVersion(null),
        history: JSON.stringify(h.getPriorityContextSettings()),
      },
      credential: { action: 'set', key: 'fixture' },
      history: { teamsHistoryEnabled: true },
      vision: { enabled: false, model: '' },
    });
    expect(result.history).toMatchObject({ teamsHistoryEnabled: true, historyEnabled: false });
    expect(order).toEqual(['disable', 'key']);
  } finally {
    db.close();
  }
});
