import type { PreviewHandlers } from '../../src/renderer/preview/bridge';
import type { RequestResult } from '../../src/shared/web/ipc/contract';
import {
  DEFAULT_PREFERENCES,
  DEFAULT_LLM_SETTINGS,
  type ConnectorState,
  type SetupState,
} from '../../src/shared/web/types/settings';
import { DEFAULT_EMBEDDING_MODEL, type EmbeddingSnapshot } from '../../src/shared/web/embeddingModels';
import { DEFAULT_GROUP_SUGGESTION_SETTINGS } from '../../src/shared/web/contactGroupSuggestions';
import type { SandboxAccount, SandboxWorkspace } from './workspace';
import type { SandboxRuntime } from './runtime';
import type { OllamaCatalog, OllamaModel } from '../../src/shared/web/ollama';

const sandboxOllamaModel = (name: string, tools: boolean): OllamaModel => ({
  name,
  digest: `sha256:sandbox-${name}`,
  modifiedAt: '2026-01-01T09:00:00Z',
  tools,
  completion: true,
});

/** A fictional running Ollama; the sandbox makes no network calls. */
const SANDBOX_OLLAMA_CATALOG: OllamaCatalog = {
  state: 'running',
  version: '0.13.0',
  installed: 2,
  ask: [sandboxOllamaModel('sandbox-chat:7b', true)],
  matching: [sandboxOllamaModel('sandbox-chat:7b', true), sandboxOllamaModel('sandbox-small:1b', false)],
};

type AccountState = NonNullable<ConnectorState['accounts']>[number]['state'];
export function providerAccountKey(account: SandboxAccount) {
  if (account.source === 'gmail') return account.address ?? account.id;
  if (account.source.startsWith('google-')) return 'alex@lumen.example';
  return account.id;
}

export function sourceSettings(ws: SandboxWorkspace, rt: SandboxRuntime): PreviewHandlers {
  function merge<T extends object>(base: T, patch: Partial<{ [K in keyof T]: T[K] | undefined }>): T {
    const result = { ...base };
    for (const key of Object.keys(patch) as (keyof T)[]) if (patch[key] !== undefined) result[key] = patch[key];
    return result;
  }
  const states = () => rt.read<Record<string, AccountState>>('accountStates', {});
  const baselineStamp = ws.now;
  const preference = () =>
    rt.read('preferences', {
      ...DEFAULT_PREFERENCES,
      permissions: {
        ...DEFAULT_PREFERENCES.permissions,
        contacts: 'granted',
        calendars: 'granted',
        full_disk_access: 'granted',
      },
    } as typeof DEFAULT_PREFERENCES);
  const readSetup = () =>
    rt.read<SetupState>('setup', {
      status: 'finished',
      checked: [],
      importWindow: null,
      updatedAt: baselineStamp,
      startedFrom: 'settings',
    });
  const model = () => rt.read('models', DEFAULT_LLM_SETTINGS);
  const recent = () => rt.read<RequestResult<'getRecentEmoji'>>('recentEmoji', []);
  const keys = () =>
    rt.read<RequestResult<'saveAskKey'>>('demoKeys', {
      anthropic: 'saved',
      llmapi: 'missing',
      openrouter: 'missing',
      openai: 'missing',
    });
  function status(id: string): ConnectorState {
    const current = states();
    const accounts = ws.accounts
      .filter((a) => a.source === id)
      .map((a) => ({
        id: a.id,
        key: providerAccountKey(a),
        label: a.label,
        state: current[a.id] ?? ('connected' as AccountState),
        count: rt.read<string[]>('removedAccountIds', []).includes(a.id)
          ? 0
          : ws.records.filter((r) => r.accountId === a.id).length,
        context: rt.read('context:' + a.id, a.kind),
        ...(id === 'gmail' ? { gmailSending: 'allowed' as const, gmailStarSync: 'allowed' as const } : {}),
        ...(id === 'slack'
          ? {
              slack: {
                pausedUntil: null,
                needsSelection: false,
                windowDays: rt.read('slackWindow:' + a.id, 90),
                reclaim: null,
                signsOut: true,
              },
            }
          : {}),
      }));
    return {
      id,
      status: accounts.some((a) => a.state === 'connected')
        ? 'connected'
        : accounts.some((a) => a.state === 'permission-denied')
          ? 'permission-denied'
          : 'not-connected',
      accounts,
      retainedData: accounts.some((a) => a.state === 'disconnected-retained'),
    };
  }
  function change(id: string, key: string | undefined, state: AccountState, remove = false) {
    const accounts = ws.accounts.filter(
      (a) => a.source === id && (!key || a.id === key || providerAccountKey(a) === key),
    );
    const current = states();
    const removed = new Set(rt.read<string[]>('removedAccountIds', []));
    for (const a of accounts) {
      current[a.id] = state;
      if (remove) removed.add(a.id);
      else if (state === 'connected') removed.delete(a.id);
    }
    rt.write('accountStates', current);
    rt.write('removedAccountIds', [...removed]);
    rt.emit('onConnectorStatusChanged', undefined);
    for (const a of accounts)
      rt.emit('onSourceDataChanged', { accountId: a.id, sequence: Date.now(), ...(remove ? { removal: true } : {}) });
    if (remove) rt.emit('onSourceEvidencePurged', { recordIds: [], accountIds: accounts.map((a) => a.id) });
    return status(id);
  }
  function connect(id: string, key?: string) {
    const denied = rt.read('denyNextConnection', false);
    rt.write('denyNextConnection', false);
    rt.notify(
      denied ? 'Demo permission denied. Retry to grant access to the fixture.' : 'Connected to the fixture account.',
    );
    return change(id, key, denied ? 'permission-denied' : 'connected');
  }
  const simulation = () => {
    rt.notify('Opened the simulated source in this workspace.');
  };
  const embed = (enabled: boolean): EmbeddingSnapshot => ({
    selected: DEFAULT_EMBEDDING_MODEL,
    active: enabled ? DEFAULT_EMBEDDING_MODEL : null,
    pending: null,
    enabled,
    sequence: enabled ? 1 : 0,
    phase: enabled ? 'ready' : 'off',
    progress: null,
    error: null,
  });
  function embedSet(enabled: boolean) {
    const snapshot = embed(rt.write('embedding', enabled));
    rt.emit('onSourceEmbeddingsChanged', snapshot);
    return snapshot;
  }
  const groupSettings = () =>
    rt.read<RequestResult<'getGroupSuggestionSettings'>>('groupSettings', {
      ...DEFAULT_GROUP_SUGGESTION_SETTINGS,
      defaultInstructions: DEFAULT_GROUP_SUGGESTION_SETTINGS.instructions,
      backend: 'anthropic',
      modelId: null,
      routeFingerprint: 'sandbox',
    });
  const picker = (id: string): RequestResult<'getSlackPicker'> => ({
    rows: ws.conversations
      .filter((row) => row.conversation.accountId === id)
      .map((row, i) => ({
        conversationId: row.conversation.identity.id,
        name: row.representative.label ?? row.representative.title ?? 'Channel',
        kind: 'channel',
        starred: false,
        muted: false,
        archived: false,
        selected: rt.read('channel:' + id + ':' + row.conversation.identity.id, true),
        suggested: true,
        sectionName: null,
        memberCount: 6,
        fromMe: 2,
        mentions: 1,
        score: 10 - i,
      })),
    catalog: { state: 'ready', readAt: baselineStamp, failedAt: null },
    suggestions: { state: 'ready', readAt: baselineStamp },
    windowDays: rt.read('slackWindow:' + id, 90),
  });
  return {
    getPreferences: preference,
    setPreferences: (patch) => {
      const base = preference();
      return rt.write('preferences', {
        ...base,
        fda_check_pending: patch.fda_check_pending ?? base.fda_check_pending ?? false,
        permissions: merge(base.permissions, patch.permissions ?? {}),
      });
    },
    getSetup: readSetup,
    updateSetup: (patch) =>
      rt.write('setup', {
        ...merge(readSetup(), {
          ...patch,
          checked: patch.checked as SetupState['checked'] | undefined,
          importWindow: patch.importWindow as SetupState['importWindow'] | undefined,
        }),
        updatedAt: Date.now(),
      }),
    getRecentEmoji: recent,
    addRecentEmoji: (item) =>
      rt.write(
        'recentEmoji',
        [item, ...recent().filter((x) => JSON.stringify(x) !== JSON.stringify(item))].slice(0, 32),
      ),
    getWhatsappHistory: () =>
      Object.fromEntries(
        ws.accounts
          .filter((a) => a.source === 'whatsapp')
          .map((a) => {
            const n = ws.conversations.filter((c) => c.conversation.accountId === a.id).length;
            return [a.id, { chats: n, reached: n, exhausted: 0, pending: 0, unanswered: 0 }];
          }),
      ),
    listConnectorStatus: () => [...new Set(ws.accounts.map((a) => a.source))].map(status),
    listSourceSyncStatus: () =>
      ws.accounts.map((a) => {
        const state = states()[a.id] ?? 'connected';
        return {
          source: a.source,
          accountId: a.id,
          label: a.label,
          enabled: state === 'connected',
          status:
            state === 'connected' ? 'idle' : state === 'permission-denied' ? 'permission-required' : 'disconnected',
          lastAttemptAt: baselineStamp,
          lastSuccessAt: baselineStamp,
          nextEligibleAt: null,
          errorCode: null,
          filePending: 0,
          fileFailed: 0,
          projectionPending: 0,
          projectionFailed: 0,
        };
      }),
    connectConnector: (id, options) => connect(id, options?.accountKey),
    disconnectConnector: (id, o) => {
      if (!o?.retention) throw Error('Choose whether to keep the records.');
      return change(
        id,
        o.accountId,
        o.retention === 'keep' ? 'disconnected-retained' : 'available',
        o.retention === 'delete',
      );
    },
    deleteSourceData: (id, o) => change(id, o?.accountId, 'available', true),
    cancelConnect: (id, o) => change(id, o?.accountId, 'paused'),
    retrySourceRetention: () => 'complete',
    // The sandbox has no Brief-owned browser profile: no upgrade notice, nothing to repair, and no Chrome to open.
    browserUpgradeNotice: () => null,
    browserUpgradeNoticeShown: () => undefined,
    browserRepairCandidates: () => ({ count: 0, candidates: [] }),
    browserRepairStart: () => ({ kind: 'unavailable', reason: 'not-installed' }),
    browserSignInCancel: () => false,
    checkBrowserAccount: () => 'needs-update',
    browserSignedInChoices: () => [],
    browserSignInProgress: () => [],
    sourceSetAside: () => [],
    // No sandbox source has a stopped read, so a retry has no check to start.
    retrySourceRead: () => false,
    dismissBrowserSignedInChoice: () => undefined,
    setObsidianVaultContext: (id, context) => {
      rt.write('context:' + id, context);
      return status('obsidian');
    },
    getSlackPicker: picker,
    refreshSlackPicker: picker,
    setSlackSelection: (id, items) => {
      for (const i of items) rt.write('channel:' + id + ':' + i.conversationId, i.selected);
      return status('slack');
    },
    setSlackWindow: (id, n) => {
      rt.write('slackWindow:' + id, n);
      return status('slack');
    },
    freeSlackFiles: () => ({ files: 0, bytes: 0 }),
    getSlackDevSession: () => ({ available: false }),
    slackSignInLink: () => ({ ok: false }),
    slackSignInWithSession: () => connect('slack'),
    slackSignInWithDevSession: () => connect('slack'),
    slackSignInWithBrowser: () => connect('slack'),
    microsoftApprovalLink: () => '#/settings/microsoft',
    openExternal: simulation,
    openInObsidian: () => {
      simulation();
      return { ok: true };
    },
    openDriveFile: () => {
      simulation();
      return true;
    },
    probeFda: () => (preference().permissions.full_disk_access === 'granted' ? 'granted' : 'denied'),
    requestFdaRestart: simulation,
    startFdaWatcher: () => true,
    stopFdaWatcher: () => undefined,
    getBootBanner: () => null,
    getAppBundlePath: () => 'Brief sandbox',
    getLlmSettings: model,
    setLlmSettings: (p) => {
      // A sandbox state saved before v24 lacks the newer fields; the defaults fill them, as prefs-store does.
      const base = { ...DEFAULT_LLM_SETTINGS, ...model() };
      return rt.write('models', {
        priorityMatching: p.priorityMatching ?? base.priorityMatching,
        decisionModels: merge(base.decisionModels ?? DEFAULT_LLM_SETTINGS.decisionModels, p.decisionModels ?? {}),
        matchingModels: merge(base.matchingModels, p.matchingModels ?? {}),
        shortlistModel: p.shortlistModel !== undefined ? p.shortlistModel : base.shortlistModel,
        priorityMatchingConsent: p.priorityMatchingConsent ?? base.priorityMatchingConsent,
        ask: {
          ...base.ask,
          backend: p.ask?.backend ?? base.ask.backend,
          systemPrompt: p.ask?.systemPrompt ?? base.ask.systemPrompt,
          models: merge(base.ask.models, p.ask?.models ?? {}),
          efforts: merge(base.ask.efforts, p.ask?.efforts ?? {}),
        },
      });
    },
    getAskBackendReadiness: () => {
      const k = keys();
      return {
        anthropic: k.anthropic === 'saved',
        llmapi: k.llmapi === 'saved',
        openrouter: k.openrouter === 'saved',
        openai: k.openai === 'saved',
        keyStatus: k,
      };
    },
    saveAskKey: ({ backend }) => rt.write('demoKeys', { ...keys(), [backend]: 'saved' }),
    removeAskKey: ({ backend }) => rt.write('demoKeys', { ...keys(), [backend]: 'missing' }),
    getLlmapiModels: () => ({
      status: 'ok',
      models: [
        {
          id: 'sandbox-reasoning',
          name: 'Sample reasoning model',
          family: 'Sandbox',
          deprecated: false,
          reasoningLevels: ['low', 'high'],
        },
      ],
    }),
    getOpenRouterModels: () => ({
      status: 'ok',
      models: [{ id: 'sandbox/chat', name: 'Sample chat model', family: 'Sandbox', deprecated: false }],
    }),
    getOpenRouterStructuredModels: () => ({
      status: 'ok',
      models: [{ id: 'sandbox/structured', name: 'Sample structured model', family: 'Sandbox', deprecated: false }],
    }),
    getDecisionModels: () => ({ status: 'unavailable' }),
    getOpenAiModels: () => ({ status: 'unavailable' }),
    getOllamaCatalog: () => SANDBOX_OLLAMA_CATALOG,
    ollamaAppInstalled: () => false,
    openOllama: () => undefined,
    getOllama: () => undefined,
    getSourceEmbeddings: () => embed(rt.read('embedding', false)),
    downloadSourceEmbedding: () => embedSet(true),
    useInstalledSourceEmbedding: () => embedSet(true),
    cancelSourceEmbedding: () => embedSet(false),
    disableSourceEmbedding: () => embedSet(false),
    rebuildSearchIndex: () => ({ rows: ws.records.length }),
    getGroupSuggestionSettings: groupSettings,
    saveGroupSuggestionSettings: (patch) => {
      const base = groupSettings();
      return rt.write('groupSettings', {
        ...base,
        enabled: patch.enabled ?? base.enabled,
        instructions: patch.resetInstructions ? base.defaultInstructions : (patch.instructions ?? base.instructions),
      });
    },
  };
}
