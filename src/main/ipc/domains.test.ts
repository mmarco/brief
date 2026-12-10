/** The small IPC domains (tasks 10.6, 10.7): each through the real registry, with fake dependencies. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../db';
import { registered, TEST_RENDERER } from './testing/registered';
import { forwardHandlers } from './forward';
import { REQUESTS, type ForwardRequestName, type RequestName } from '../../shared/web/ipc/contract';
import type { ReaderPort } from '../workers/reader-protocol';
import { inProcessReader } from './testing/reader';
import { IpcArgumentError, IpcSenderError, registerAll, type Handlers } from './registry';
import { createSettingsIpc } from './settings';
import { createFdaIpc } from './fda';
import { createSourcesIpc } from './sources';
import { createSearchIpc } from './search';
import { createEmbeddingsIpc } from './embeddings';
import { createDebugIpc } from './debug';
import { identityCipher } from '../tokenCipher';
import { createAskKeyStore } from '../askKeys';
import type { LocalAskModelStatus } from '../../shared/web/localAskModels';
import { DEFAULT_LLM_SETTINGS, type LlmSettings } from '../../shared/web/types';
import { priorityState } from '../../db/inbox/priorities';
import { createLlmapiLimiter } from '../../llm/llmapiLimiter';
import { readPrefs, updatePrefs } from '../prefs-store';
import { ASK_KEY_ENV_NAMES } from '../../llm/askRoute';
import { decisionModelOf } from '../../shared/web/decisionProviders';
import { createPriorityRuntime } from '../priorities/priorityRuntime';
import { createPrioritiesIpc } from './priorities';

/** The local model manager's calls, recorded; each action resolves only when the test says so. */
function fakeLocalAskModel(state: LocalAskModelStatus['state'] = 'not-downloaded') {
  const calls: string[] = [];
  const pending: (() => void)[] = [];
  const action = (name: string) => () => {
    calls.push(name);
    return new Promise<void>((resolve) => pending.push(resolve));
  };
  return {
    calls,
    finish: () => pending.splice(0).forEach((resolve) => resolve()),
    refresh: async (): Promise<LocalAskModelStatus> => {
      calls.push('refresh');
      return { state, managed: true, progress: null, foundPath: null, error: null };
    },
    download: action('download'),
    useFound: action('useFound'),
    start: action('start'),
    stop: action('stop'),
    cancel: () => {
      calls.push('cancel');
    },
  };
}

/** A key store over the test directory with the identity cipher and the given environment. */
function askKeys(env: NodeJS.ProcessEnv = {}, encryptionAvailable = true) {
  return createAskKeyStore({
    stateDir: join(dir, 'connector-state'),
    cipher: identityCipher,
    encryptionAvailable: () => encryptionAvailable,
    env: () => env,
  });
}

vi.mock('../fda.js', async (orig) => ({
  ...(await orig<typeof import('../fda.js')>()),
  startFdaWatcher: vi.fn((opts: { onGrant: () => void }) => {
    grant = opts.onGrant;
    return { stop: vi.fn() };
  }),
}));
let grant: (() => void) | undefined;

let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-ipc-domains-'));
  db = open(':memory:');
  grant = undefined;
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

it('settings: refuses a disallowed external URL without opening it, and saves only the patchable preferences', async () => {
  const opened: string[] = [];
  const invoke = registered(
    createSettingsIpc({
      prefsPath: () => join(dir, 'preferences.json'),
      localAskModel: fakeLocalAskModel(),
      llmapiModels: async () => ({ status: 'unavailable' }),
      openRouterModels: async () => ({ status: 'unavailable' }),
      openRouterStructuredModels: async () => ({ status: 'unavailable' }),
      decisionModels: async () => ({ status: 'unavailable' }),
      openAiModels: { askModels: async () => ({ status: 'unavailable' }), reset: () => {} },
      askKeys: askKeys(),
      openExternal: async (url) => {
        opened.push(url);
      },
    }),
  );
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await invoke('openExternal', 'file:///etc/passwd');
  await invoke('openExternal', 'https://myaccount.google.com/permissions');
  warn.mockRestore();
  expect(opened).toEqual(['https://myaccount.google.com/permissions']);
  expect(invoke<{ fda_check_pending?: boolean }>('setPreferences', { fda_check_pending: true }).fda_check_pending).toBe(
    true,
  );
  expect(() => invoke('setPreferences', { llm: {} })).toThrow(IpcArgumentError);
  expect(() => invoke('setLlmSettings', { ask: { backend: 'codex' } })).toThrow(IpcArgumentError);
  // Nothing answers and no model: Settings says not downloaded, and a saved Ollama choice is refused as an unknown backend.
  expect(await invoke('getLocalAskStatus')).toMatchObject({ state: 'not-downloaded', managed: true });
  expect(() => invoke('setLlmSettings', { ask: { backend: 'ollama' } })).toThrow(IpcArgumentError);
  expect(invoke<{ ask: { backend: string } }>('setLlmSettings', { ask: { backend: 'llamacpp' } }).ask.backend).toBe(
    'llamacpp',
  );
  // LLM API (add-llmapi-ask-backend): its model slot saves, an unknown model key is refused, and the list takes no arguments.
  expect(
    invoke<{ ask: { backend: string; models: { llmapi: string | null } } }>('setLlmSettings', {
      ask: { backend: 'llmapi', models: { llmapi: 'gpt-6-sol' } },
    }).ask,
  ).toMatchObject({ backend: 'llmapi', models: { llmapi: 'gpt-6-sol' } });
  expect(
    invoke<{ ask: { backend: string; models: { openrouter: string | null } } }>('setLlmSettings', {
      ask: { backend: 'openrouter', models: { openrouter: 'z-ai/glm-5.3' } },
    }).ask,
  ).toMatchObject({ backend: 'openrouter', models: { openrouter: 'z-ai/glm-5.3' } });
  expect(() => invoke('setLlmSettings', { ask: { models: { codex: 'x' } } })).toThrow(IpcArgumentError);
  // unify-ai-provider D2: OpenAI's model slot and a decision model save; a provider without decisions is refused.
  expect(
    invoke<{ ask: { models: { openai: string | null } }; decisionModels: { openrouter: string | null } }>(
      'setLlmSettings',
      { ask: { models: { openai: 'gpt-6-luna' } }, decisionModels: { openrouter: 'google/gemini-decision-1' } },
    ),
  ).toMatchObject({
    ask: { models: { openai: 'gpt-6-luna' } },
    decisionModels: { openrouter: 'google/gemini-decision-1' },
  });
  expect(() => invoke('setLlmSettings', { decisionModels: { anthropic: 'x' } })).toThrow(IpcArgumentError);
  expect(() => invoke('setLlmSettings', { priorityReranker: { provider: 'llmapi', model: 'rerank' } })).toThrow(
    IpcArgumentError,
  );
  expect(() =>
    invoke('setLlmSettings', {
      priorityClassifier: { provider: 'anthropic', kind: 'decision', model: 'claude-sonnet-5' },
    }),
  ).toThrow(IpcArgumentError);
  expect(
    invoke<LlmSettings>('setLlmSettings', {
      priorityClassifier: { provider: 'anthropic', kind: 'chat', model: 'claude-sonnet-5' },
    }).priorityClassifier,
  ).toEqual({ provider: 'anthropic', kind: 'chat', model: 'claude-sonnet-5' });
  expect(await invoke('getDecisionModels', 'openrouter')).toEqual({ status: 'unavailable' });
  expect(() => invoke('getDecisionModels', 'anthropic')).toThrow(IpcArgumentError);
  expect(await invoke('getOpenAiModels')).toEqual({ status: 'unavailable' });
  expect(await invoke('getLlmapiModels')).toEqual({ status: 'unavailable' });
  expect(() => invoke('getLlmapiModels', 'https://evil.example')).toThrow(IpcArgumentError);
  expect(await invoke('getOpenRouterModels')).toEqual({ status: 'unavailable' });
  expect(() => invoke('getOpenRouterModels', 'https://evil.example')).toThrow(IpcArgumentError);
});

// Value: protects=Settings can read and turn the Priority matching switch through IPC, and a change mirrors "matching is
// on" into the profile and re-checks the matcher (add-inbox-priorities D2, "The switch is turned off");
// fails_when=the request schema refuses the field, the save drops it, or the hook does not reach the priority runtime;
// why_new=task 4.4 follow-up; seam=the real registry, settings handlers and priority runtime over an in-memory profile
it('settings: the Priority matching switch is validated, saved, read back and mirrored through priority matching', async () => {
  const keys = askKeys();
  keys.save('llmapi', 'lk-test');
  keys.save('openrouter', 'or-test');
  const prefsPath = join(dir, 'preferences.json');
  updatePrefs(prefsPath, { llm: { ask: { backend: 'llmapi' }, priorityMatchingConsent: true } });
  const fetchImpl = vi.fn();
  const llm = () => readPrefs(prefsPath).llm ?? DEFAULT_LLM_SETTINGS;
  const limiter = createLlmapiLimiter({ now: () => 0 });
  const runtime = createPriorityRuntime({
    db: () => db,
    // No reader: the matcher pauses before it could ask anything.
    reader: () => undefined,
    provider: () => llm().ask.backend,
    keyStatus: (provider) => keys.keyStatus()[provider],
    preference: () => llm().priorityMatching,
    apiKey: (provider) => keys.resolveRouterEnv()[ASK_KEY_ENV_NAMES[provider]],
    decisionModel: (provider) => decisionModelOf(provider, llm().decisionModels),
    decisionModelList: async () => ({ status: 'unavailable' }),
    gateFor: () => limiter,
    clock: { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined },
    fetchImpl: fetchImpl as unknown as typeof fetch,
    log: () => undefined,
    profileRoot: dir,
  });
  const settingsChanged = vi.spyOn(runtime, 'settingsChanged');
  const invoke = registered(
    createSettingsIpc({
      prefsPath: () => prefsPath,
      localAskModel: fakeLocalAskModel(),
      llmapiModels: async () => ({ status: 'unavailable' }),
      openRouterModels: async () => ({ status: 'unavailable' }),
      openRouterStructuredModels: async () => ({ status: 'unavailable' }),
      decisionModels: async () => ({ status: 'unavailable' }),
      openAiModels: { askModels: async () => ({ status: 'unavailable' }), reset: () => {} },
      askKeys: keys,
      openExternal: async () => undefined,
      onPrioritySettingsChanged: () => void runtime.settingsChanged(),
    }),
  );
  await runtime.start();
  expect(priorityState(db).matchingOn).toBe(true);
  expect(invoke<LlmSettings>('getLlmSettings').priorityMatching).toBe(true);

  expect(invoke<LlmSettings>('setLlmSettings', { priorityMatching: false }).priorityMatching).toBe(false);
  expect(settingsChanged).toHaveBeenCalledTimes(1);
  await settingsChanged.mock.results[0]!.value;
  expect(priorityState(db).matchingOn).toBe(false);
  expect(runtime.status()).toEqual({ state: 'off' });
  expect(invoke<LlmSettings>('getLlmSettings').priorityMatching).toBe(false);

  expect(invoke<LlmSettings>('setLlmSettings', { priorityMatching: true }).priorityMatching).toBe(true);
  await settingsChanged.mock.results[1]!.value;
  expect(priorityState(db).matchingOn).toBe(true);

  expect(() => invoke('setLlmSettings', { priorityMatching: 'off' })).toThrow(IpcArgumentError);
  expect(settingsChanged).toHaveBeenCalledTimes(2);

  // Ask's provider is independent of both matching routes; an Ask edit does not restart the matcher.
  invoke('setLlmSettings', { ask: { backend: 'anthropic' } });
  expect(settingsChanged).toHaveBeenCalledTimes(2);
  expect(priorityState(db).matchingOn).toBe(true);
  expect(invoke<LlmSettings>('getLlmSettings').priorityMatching).toBe(true);
  expect(fetchImpl).not.toHaveBeenCalled();
  await runtime.stop();
});

// Value: protects=the Priorities page's requests are validated by the contract before they reach a handler, and valid
// ones reach the priority owners (add-inbox-priorities task 4.5); fails_when=a quadrant outside 1 to 4, a negative
// index, an unknown prompt choice or an extra key reaches the owner, or a valid request is refused; why_new=task 4.5;
// seam=the real registry over createPrioritiesIpc and an in-memory profile
it('priorities: arguments are validated through the registry and valid writes reach the owners', async () => {
  const runtime = {
    summaries: { summarize: vi.fn(async () => []) },
    matcher: { notifyChange: vi.fn() },
    status: () => ({ state: 'off' }) as const,
    onStatus: () => () => undefined,
    onAnnounce: () => () => undefined,
  };
  const announce = vi.fn();
  const invoke = registered(
    createPrioritiesIpc({
      db: () => db,
      reader: () => inProcessReader(() => db),
      send: vi.fn(),
      announce,
      runtime,
      now: () => 1_700_000_000_000,
    }),
  );
  for (const [name, ...args] of [
    ['addPriority', { quadrant: 5, text: 'x' }],
    ['addPriority', { quadrant: 1 }],
    ['addPriority', { quadrant: 1, text: 'x', rank: 0 }],
    ['editPriorityText', { id: '', text: 'x' }],
    ['movePriority', { id: 'p', to: { quadrant: 1, index: -1 } }],
    ['movePriority', { id: 'p', to: { quadrant: 1, index: 0.5 } }],
    ['setPriorityToday', { id: 'p', marked: 'yes' }],
    ['removePriority', 'p'],
    ['clearPriorityTodayMarks', {}],
    ['answerPriorityDayPrompt', { choice: 'later' }],
    ['listPriorities', { day: '2026-12-01' }],
    ['getPriorityMatchingStatus', 'now'],
  ] as const)
    expect(() => invoke(name, ...args), name).toThrow(IpcArgumentError);
  const added = await invoke<Promise<{ ok: true; priority: { id: string } }>>('addPriority', {
    quadrant: 1,
    text: 'Ship the release',
  });
  expect(added.ok).toBe(true);
  expect(await invoke('movePriority', { id: added.priority.id, to: { quadrant: 4, index: 0 } })).toEqual({ ok: true });
  expect(await invoke('listPriorities')).toMatchObject({ priorities: [{ quadrant: 4, text: 'Ship the release' }] });
  expect(invoke('getPriorityMatchingStatus')).toEqual({ state: 'off' });
  expect(announce).toHaveBeenCalledTimes(2);
});

it('fda: drains the boot banner once, starts one watcher and tells the window on a grant', () => {
  let banner: 'fda-granted' | null = 'fda-granted';
  const sent: string[] = [];
  const invoke = registered(
    createFdaIpc({
      chatDbPath: () => join(dir, 'absent'),
      prefsPath: () => join(dir, 'preferences.json'),
      takeBootBanner: () => {
        const v = banner;
        banner = null;
        return v;
      },
      relaunch: () => undefined,
      execPath: join(dir, 'B.app', 'Contents', 'MacOS', 'B'),
      send: ((name: string) => {
        sent.push(name);
      }) as never,
    }),
  );
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  expect(invoke('getBootBanner')).toBe('fda-granted');
  expect(invoke('getBootBanner')).toBeNull();
  expect(invoke('getAppBundlePath')).toBe(join(dir, 'B.app'));
  expect(invoke('startFdaWatcher')).toBe(true);
  expect(invoke('startFdaWatcher')).toBe(false);
  grant?.();
  expect(sent).toEqual(['onFdaWatcherGrant']);
  expect(invoke('startFdaWatcher')).toBe(true);
  log.mockRestore();
});

it('search, embeddings and debug refuse before the database opens and otherwise answer', async () => {
  const search = registered(createSearchIpc({ db: () => null, retrieval: () => undefined, region: () => 'US' }));
  expect(() => search('search', 'x')).toThrow('DB not open');
  expect(() => search('search', 'x', { perGroupLimit: 0 })).toThrow(IpcArgumentError);
  const snapshot = { enabled: false } as never;
  const embeddings = registered(
    createEmbeddingsIpc(() => ({
      snapshot: () => snapshot,
      useInstalled: () => snapshot,
      downloadAndUse: () => snapshot,
      cancel: () => snapshot,
      disable: () => snapshot,
    })),
  );
  expect(embeddings('getSourceEmbeddings')).toBe(snapshot);
  const debug = registered(
    createDebugIpc(
      () => db,
      () => undefined,
      false,
    ),
  );
  expect(debug('getStats')).toMatchObject({ contacts: 0, sourceRecords: 0 });
  await expect(debug('rebuildSearchIndex')).rejects.toThrow('retrieval-unavailable');
  expect(debug('sourceSearchPreviewEnabled')).toBe(false);
});

it('sources: delegates each operation with its validated arguments', async () => {
  const calls: unknown[][] = [];
  const state = { id: 'gmail', status: 'connected' } as never;
  const invoke = registered(
    createSourcesIpc({
      statuses: async () => [state],
      syncStatus: async () => [],
      whatsappHistory: async () => ({}),
      setAside: () => [],
      retryRetention: async (...args) => {
        calls.push(['retry', ...args]);
        return 'complete';
      },
      connect: async (...args) => {
        calls.push(['connect', ...args]);
        return state;
      },
      cancel: (...args) => {
        calls.push(['cancel', ...args]);
        return state;
      },
      disconnect: async (...args) => {
        calls.push(['disconnect', ...args]);
        return state;
      },
      deleteRetained: async (...args) => {
        calls.push(['delete', ...args]);
        return state;
      },
    }),
  );
  await invoke('connectConnector', 'gmail', { backfillDays: 30 });
  await invoke('disconnectConnector', 'gmail', { retention: 'keep' });
  await invoke('disconnectConnector', 'imessage');
  invoke('cancelConnect', 'gmail');
  invoke('cancelConnect', 'gmail', { accountId: 'a2' });
  expect(() => invoke('cancelConnect', 'gmail', { accountId: 'a2', all: true })).toThrow(IpcArgumentError);
  await invoke('deleteSourceData', 'apple-calendar', { accountId: 'a1' });
  await invoke('retrySourceRetention', 'operation-id');
  expect(() => invoke('retrySourceRetention', { operationId: 'id', mode: 'delete' })).toThrow(IpcArgumentError);
  expect(() => invoke('disconnectConnector', 'gmail', { retention: 'erase' })).toThrow(IpcArgumentError);
  expect(calls).toEqual([
    ['connect', 'gmail', { backfillDays: 30 }],
    ['disconnect', 'gmail', { retention: 'keep' }],
    ['disconnect', 'imessage', undefined],
    ['cancel', 'gmail', undefined],
    ['cancel', 'gmail', { accountId: 'a2' }],
    ['delete', 'apple-calendar', { accountId: 'a1' }],
    ['retry', 'operation-id'],
  ]);
  expect(await invoke('listConnectorStatus')).toEqual([{ id: 'gmail', status: 'connected' }]);
  expect(await invoke('getWhatsappHistory')).toEqual({});
  expect(() => invoke('getWhatsappHistory', 'gmail')).toThrow(IpcArgumentError);
});

it('ask and chats: malformed requests are refused before any row is written; a long question is not', async () => {
  const { createAskIpc } = await import('./ask');
  const { createChatsIpc } = await import('./chats');
  const { DEFAULT_LLM_SETTINGS } = await import('../../shared/web/types');
  const { inProcessReader } = await import('./testing/reader');
  const chats = createChatsIpc({
    db: () => db,
    reader: () => inProcessReader(() => db),
    windows: () => [],
    abortChat: () => undefined,
  });
  const ask = createAskIpc({
    db: () => db,
    windows: () => [],
    llmSettings: () => DEFAULT_LLM_SETTINGS,
    tools: async () => {
      throw new Error('no tools in this test');
    },
    backend: () => {
      throw new Error('no backend in this test');
    },
    // The selected backend is configured, so the long question reaches the handler (REV-24 refuses an unset key).
    env: () => ({ OPENROUTER_API_KEY: 'test-key' }),
    announceChatsChanged: () => undefined,
  });
  const invoke = registered({ ...chats.handlers, ...ask.handlers });
  expect(() => invoke('askSend', { chatId: null, question: 'hi' })).toThrow(/askSend: 0\.parentMessageId/);
  expect(() => invoke('askSend', { chatId: null, parentMessageId: null, question: 42 })).toThrow(IpcArgumentError);
  expect(() => invoke('askRegenerate', { userMessageId: '' })).toThrow(IpcArgumentError);
  expect(() => invoke('switchBranch', { chatId: 'c', messageId: 'm', delta: 2 })).toThrow(/switchBranch: 0\.delta/);
  expect(() => invoke('listChats', {})).toThrow(IpcArgumentError);
  expect(db.prepare('SELECT count(*) n FROM chats').get()).toEqual({ n: 0 });
  // D46: no size check on the Ask path; a long question reaches the handler (which then answers without tools here).
  const long = 'x'.repeat(200_000);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const sent = await invoke<Promise<{ chatId: string }>>('askSend', {
    chatId: null,
    parentMessageId: null,
    question: long,
  });
  expect(sent.chatId).toBeTruthy();
  await new Promise((r) => setTimeout(r, 20));
  warn.mockRestore();
  expect(
    (db.prepare("SELECT content FROM chat_messages WHERE role='user'").get() as { content: string }).content,
  ).toHaveLength(200_000);
});

it('fda: the grant reaches every window on its declared channel through the real event sender', async () => {
  const { createEventSender } = await import('./events');
  const channels: string[] = [];
  const windows = [{ isDestroyed: () => false, webContents: { send: (channel: string) => channels.push(channel) } }];
  const invoke = registered(
    createFdaIpc({
      chatDbPath: () => join(dir, 'absent'),
      prefsPath: () => join(dir, 'preferences.json'),
      takeBootBanner: () => null,
      relaunch: () => undefined,
      execPath: '/B.app/Contents/MacOS/B',
      send: createEventSender(() => windows),
    }),
  );
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  invoke('startFdaWatcher');
  grant?.();
  log.mockRestore();
  expect(channels).toEqual(['brief:fda-watcher-grant']);
});

it('getAskBackendReadiness reports key presence only, never a key (complete-uat-ws06-ask-sessions D3)', () => {
  const anthropicKey = 'anthropic-test-credential';
  const openRouterKey = 'openrouter-test-credential';
  const invoke = registered(
    createSettingsIpc({
      prefsPath: () => join(dir, 'preferences.json'),
      localAskModel: fakeLocalAskModel(),
      llmapiModels: async () => ({ status: 'unavailable' }),
      openRouterModels: async () => ({ status: 'unavailable' }),
      openRouterStructuredModels: async () => ({ status: 'unavailable' }),
      decisionModels: async () => ({ status: 'unavailable' }),
      openAiModels: { askModels: async () => ({ status: 'unavailable' }), reset: () => {} },
      askKeys: askKeys({ ANTHROPIC_API_KEY: anthropicKey, LLMAPI_API_KEY: '', OPENROUTER_API_KEY: openRouterKey }),
      openExternal: async () => undefined,
    }),
  );
  const result = invoke('getAskBackendReadiness');
  expect(result).toEqual({
    anthropic: true,
    llmapi: false,
    openrouter: true,
    openai: false,
    keyStatus: { anthropic: 'environment', llmapi: 'missing', openrouter: 'environment', openai: 'missing' },
  });
  expect(JSON.stringify(result)).not.toContain(anthropicKey);
  expect(JSON.stringify(result)).not.toContain(openRouterKey);
});

// Value: protects=ask-backends "Cloud keys are saved in Settings" (self-contained-mac-install 3.3): the key crosses
// renderer → main once, inside saveAskKey, and no request's result ever carries it back; fails_when=a status, readiness
// or rejection echoes the key, or a save needs a restart to reach readiness; seam=the settings domain through the real
// registry
it('saveAskKey and removeAskKey return statuses only, and readiness follows them without a restart', () => {
  const secret = 'sk-ant-api03-never-echoed-0123456789';
  const outputs: unknown[] = [];
  const invoke = registered(
    createSettingsIpc({
      prefsPath: () => join(dir, 'preferences.json'),
      localAskModel: fakeLocalAskModel(),
      llmapiModels: async () => ({ status: 'unavailable' }),
      openRouterModels: async () => ({ status: 'unavailable' }),
      openRouterStructuredModels: async () => ({ status: 'unavailable' }),
      decisionModels: async () => ({ status: 'unavailable' }),
      openAiModels: { askModels: async () => ({ status: 'unavailable' }), reset: () => {} },
      askKeys: askKeys(),
      openExternal: async () => undefined,
    }),
  );
  const call = <T>(name: Parameters<typeof invoke>[0], ...args: unknown[]): T => {
    const out = invoke<T>(name, ...args);
    outputs.push(out);
    return out;
  };
  expect(call('getAskBackendReadiness')).toMatchObject({ anthropic: false });
  expect(call('saveAskKey', { backend: 'anthropic', key: `  ${secret}\n` })).toEqual({
    anthropic: 'saved',
    llmapi: 'missing',
    openrouter: 'missing',
    openai: 'missing',
  });
  expect(call('getAskBackendReadiness')).toEqual({
    anthropic: true,
    llmapi: false,
    openrouter: false,
    openai: false,
    keyStatus: { anthropic: 'saved', llmapi: 'missing', openrouter: 'missing', openai: 'missing' },
  });
  expect(call('saveAskKey', { backend: 'openrouter', key: secret })).toEqual({
    anthropic: 'saved',
    llmapi: 'missing',
    openrouter: 'saved',
    openai: 'missing',
  });
  expect(call('getAskBackendReadiness')).toMatchObject({ openrouter: true, keyStatus: { openrouter: 'saved' } });
  expect(call('removeAskKey', { backend: 'openrouter' })).toMatchObject({ anthropic: 'saved', openrouter: 'missing' });
  expect(call('getAskBackendReadiness')).toMatchObject({ openrouter: false, keyStatus: { openrouter: 'missing' } });
  expect(call('removeAskKey', { backend: 'anthropic' })).toEqual({
    anthropic: 'missing',
    llmapi: 'missing',
    openrouter: 'missing',
    openai: 'missing',
  });
  expect(call('getAskBackendReadiness')).toMatchObject({ anthropic: false });
  // The contract bounds and shapes the input; neither refusal names the key.
  const refused: string[] = [];
  for (const args of [
    [{ backend: 'anthropic', key: 'x'.repeat(513) }],
    [{ backend: 'codex', key: secret }],
    [{ backend: 'anthropic', key: secret, extra: 1 }],
    [{ backend: 'llmapi', key: '   ' }],
  ]) {
    try {
      call('saveAskKey', ...args);
      throw new Error('expected a refusal');
    } catch (err) {
      refused.push(String(err instanceof Error ? `${err.message} ${err.stack}` : err));
    }
  }
  expect(refused[0]).toMatch(/saveAskKey/);
  expect(refused[3]).toContain('ask-key-rejected-empty');
  for (const r of refused) expect(r).not.toContain(secret);
  for (const out of outputs) expect(JSON.stringify(out)).not.toContain(secret);
});

it('saveAskKey is refused with its reason when this Mac cannot encrypt, and nothing is saved', () => {
  const invoke = registered(
    createSettingsIpc({
      prefsPath: () => join(dir, 'preferences.json'),
      localAskModel: fakeLocalAskModel(),
      llmapiModels: async () => ({ status: 'unavailable' }),
      openRouterModels: async () => ({ status: 'unavailable' }),
      openRouterStructuredModels: async () => ({ status: 'unavailable' }),
      decisionModels: async () => ({ status: 'unavailable' }),
      openAiModels: { askModels: async () => ({ status: 'unavailable' }), reset: () => {} },
      askKeys: askKeys({}, false),
      openExternal: async () => undefined,
    }),
  );
  expect(() => invoke('saveAskKey', { backend: 'llmapi', key: 'lk-plain' })).toThrow(
    /^ask-key-rejected-encryption-unavailable$/,
  );
  expect(invoke('getAskBackendReadiness')).toMatchObject({ keyStatus: { anthropic: 'missing', llmapi: 'missing' } });
});

it('refuses no free text by length: a long link, search and title reach their handlers', async () => {
  const opened: string[] = [];
  const settings = registered(
    createSettingsIpc({
      prefsPath: () => join(dir, 'preferences.json'),
      localAskModel: fakeLocalAskModel(),
      llmapiModels: async () => ({ status: 'unavailable' }),
      openRouterModels: async () => ({ status: 'unavailable' }),
      openRouterStructuredModels: async () => ({ status: 'unavailable' }),
      decisionModels: async () => ({ status: 'unavailable' }),
      openAiModels: { askModels: async () => ({ status: 'unavailable' }), reset: () => {} },
      askKeys: askKeys(),
      openExternal: async (url) => {
        opened.push(url);
      },
    }),
  );
  const link = `https://t.example.com/c?u=${'a'.repeat(10_000)}`;
  await settings('openExternal', link);
  expect(opened).toEqual([link]);
  const search = registered(createSearchIpc({ db: () => null, retrieval: () => undefined, region: () => 'US' }));
  expect(() => search('search', 'q'.repeat(20_000))).toThrow('DB not open');
});

it('search: counts sum source kinds into tabs, refuse an unknown tab, and are unavailable with the worker', async () => {
  const asked: string[] = [];
  const retrieval = {
    query: async () => ({ hits: [], mode: 'lexical' as const, indexing: false }),
    counts: async (query: string) => {
      asked.push(query);
      return {
        counts: { gmail: 3, 'apple-mail': 2, imessage: 4, 'apple-contacts': 7 },
        capped: ['apple-mail'],
        indexing: true,
      };
    },
  };
  const search = registered(createSearchIpc({ db: () => db, retrieval: () => retrieval as never, region: () => 'US' }));
  const none = { mail: false, messages: false, calendar: false, notes: false, drive: false };
  expect(await search('searchCounts', 'budget')).toEqual({
    counts: { mail: 5, messages: 4, calendar: 0, notes: 0, drive: 0 },
    capped: { ...none, mail: true },
    indexing: true,
  });
  expect(await search('searchCounts', '   ')).toEqual({
    counts: { mail: 0, messages: 0, calendar: 0, notes: 0, drive: 0 },
    capped: none,
    indexing: false,
  });
  expect(asked).toEqual(['budget']);
  expect(() => search('search', 'x', { group: 'photos' })).toThrow(IpcArgumentError);
  await expect(search('search', 'x', { group: 'mail' })).resolves.toMatchObject({ sourceHits: [] });
  const closed = registered(createSearchIpc({ db: () => db, retrieval: () => undefined, region: () => 'US' }));
  await expect(closed('searchCounts', 'budget')).rejects.toThrow('retrieval-unavailable');
});

// Value: protects=pure reader forwards are declared in the contract (`read:`) and built by one helper (refactoring-roadmap-2026-10 D11): each reaches its named read on the port with the window's arguments, only after the sender check, and refuses while the database is closed; fails_when=a forward skips the sender check, drops or reorders an argument, asks another read, or asks the reader before the database opens; seam=registerAll over forwardHandlers with a recording ReaderPort
it('every contract-declared reader forward reaches its read with its arguments, after the sender check', async () => {
  // A valid argument tuple per forward, to pass the zod check; a forward added later is still covered below without one.
  const samples: Partial<Record<ForwardRequestName, unknown[]>> = {
    listPriorityDoneCounts: [{ unread: true }],
    getInboxPriorityRowOriginal: [
      { mode: 'prioritized', bucket: 'attention', limit: 25 },
      'stale',
      'always',
      'missing',
      'v1',
    ],
    listPriorityDoneConversations: [{ groupId: 'always', limit: 50 }],
    listInspectedContent: [{ source: 'gmail', limit: 50 }],
    listInboxSource: [{ source: 'gmail', limit: 50, unread: true }],
    inboxAccountCounts: [{ unread: true }],
    inboxAttentionCounts: [{ unread: false }],
    listInboxFeed: [{ limit: 50 }],
    getContact: ['contact-1'],
    getContactComposition: ['contact-1'],
    listContactInteractions: ['contact-1', { limit: 50 }],
    listIdentitiesPage: [{ filter: 'all', limit: 50 }],
    getContactSourceCounts: ['contact-1'],
    getContactInteractionText: ['contact-1', 'record-1'],
    attentionGroups: [],
    attentionPolicy: [],
    listContactGroups: [],
  };
  const forwards = (Object.keys(REQUESTS) as RequestName[]).filter(
    (name): name is ForwardRequestName => 'read' in REQUESTS[name],
  );
  expect(forwards.length).toBeGreaterThanOrEqual(Object.keys(samples).length);
  const asked: Array<[string, unknown[]]> = [];
  let open = true;
  const port = {
    read: (name: string, ...args: unknown[]) => {
      asked.push([name, args]);
      return Promise.resolve({ answered: name });
    },
  } as unknown as ReaderPort;
  const handlers = forwardHandlers({
    need: () => {
      if (!open) throw new Error('DB not open');
    },
    reader: () => port,
  });
  expect(Object.keys(handlers).sort()).toEqual([...forwards].sort());
  const map = new Map<string, (event: never, ...args: unknown[]) => unknown>();
  const trusted = { id: 1 };
  registerAll(
    { handle: (channel, fn) => map.set(channel, fn as never) },
    {
      ...Object.fromEntries(
        (Object.keys(REQUESTS) as RequestName[]).map((name) => [
          name,
          () => {
            throw new Error(`stub ${name}`);
          },
        ]),
      ),
      ...handlers,
    } as Handlers,
    { rendererUrl: () => TEST_RENDERER, isBriefWindow: (c) => c === (trusted as never) },
    { now: () => 0, log: () => undefined },
  );
  const stranger = { sender: { id: 2 }, senderFrame: { url: TEST_RENDERER, parent: null } } as never;
  const window = { sender: trusted, senderFrame: { url: `${TEST_RENDERER}#/inbox`, parent: null } } as never;
  for (const name of forwards) {
    const read = (REQUESTS[name] as { read: string }).read;
    const call = map.get(REQUESTS[name].channel)!;
    // The sender check comes first: another frame is refused before its arguments are even parsed.
    expect(() => call(stranger, ...(samples[name] ?? []))).toThrow(IpcSenderError);
    expect(asked).toEqual([]);
    const args = samples[name];
    if (args) {
      await expect(call(window, ...args)).resolves.toEqual({ answered: read });
      // The window's arguments as validated, unchanged and in order.
      expect(asked).toEqual([[read, args]]);
      open = false;
      expect(() => call(window, ...args)).toThrow('DB not open');
      open = true;
    } else {
      const sentinel = [{ forwarded: name }];
      await expect((handlers[name] as (...a: unknown[]) => unknown)(window, ...sentinel)).resolves.toEqual({
        answered: read,
      });
      expect(asked).toEqual([[read, sentinel]]);
    }
    asked.length = 0;
  }
});

// Value: protects=ask-backends "Brief manages the local model" (5.3): Settings drives Download, Cancel, Use found file and
// Start through main, which answers at once while the work runs, and choosing another backend stops Brief's server;
// fails_when=an action blocks the window until a 7 GB download ends, takes arguments, or a backend change leaves the
// server running; seam=the settings domain through the real registry
it('local model: actions return at once, take no arguments, and the selected backend starts or stops the server', async () => {
  const model = fakeLocalAskModel();
  const invoke = registered(
    createSettingsIpc({
      prefsPath: () => join(dir, 'preferences.json'),
      localAskModel: model,
      llmapiModels: async () => ({ status: 'unavailable' }),
      openRouterModels: async () => ({ status: 'unavailable' }),
      openRouterStructuredModels: async () => ({ status: 'unavailable' }),
      decisionModels: async () => ({ status: 'unavailable' }),
      openAiModels: { askModels: async () => ({ status: 'unavailable' }), reset: () => {} },
      askKeys: askKeys(),
      openExternal: async () => undefined,
    }),
  );
  for (const name of [
    'downloadLocalAskModel',
    'useFoundLocalAskModel',
    'startLocalAskModel',
    'cancelLocalAskModel',
  ] as const) {
    expect(await invoke(name)).toBeUndefined();
    expect(() => invoke(name, 'https://evil.example/model.gguf')).toThrow(IpcArgumentError);
  }
  expect(model.calls).toEqual(['download', 'useFound', 'start', 'cancel']);
  model.calls.length = 0;
  invoke('setLlmSettings', { ask: { models: { llamacpp: 'bonsai' } } });
  expect(model.calls).toEqual([]);
  invoke('setLlmSettings', { ask: { backend: 'anthropic' } });
  invoke('setLlmSettings', { ask: { backend: 'llamacpp' } });
  expect(model.calls).toEqual(['stop', 'start']);
  model.finish();
});
