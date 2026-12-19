/** Fictional Settings accounts shared by the six source screen stories. */
import type { PreviewHandlers } from '../bridge.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { InspectionSummary } from '../../../shared/web/sourceInspection.js';
import type { SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus.js';
import type { AccountKind, AccountKindView, AccountMode } from '../../../shared/web/accountMode.js';
import { DEFAULT_LLM_SETTINGS, DEFAULT_PREFERENCES } from '../../../shared/web/types/settings.js';
import type { OllamaCatalog, OllamaModel } from '../../../shared/web/ollama.js';

export const SETTINGS_STORY_CLOCK = Date.UTC(2026, 11, 9, 9, 42);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const CHECKED = SETTINGS_STORY_CLOCK - 2 * 60 * 1000;
const EARLIER_CHECKED = CHECKED - 2 * 60 * 1000;

type Account = NonNullable<ConnectorState['accounts']>[number];
const account = (id: string, key: string, label: string, count: number, extra: Partial<Account> = {}): Account => ({
  id,
  key,
  label,
  count,
  state: 'connected',
  ...extra,
});
const row = (id: string, accounts: Account[], status: ConnectorState['status'] = 'connected'): ConnectorState => ({
  id,
  status,
  accounts,
});

const apple = 'alex@example.com';
const google = 'alex@example.com';
const googleOther = 'studio@example.net';
const microsoft = 'alex@example.com';
const microsoftWork = 'studio@example.net';
const whatsapp = '+1 202-555-0142';

export const SETTINGS_STORY_STATUSES: ConnectorState[] = [
  row('imessage', [account('story-messages', 'messages-on-this-mac', 'Messages on this Mac', 18_204)]),
  row('apple-mail', [
    account('story-apple-mail', apple, apple, 4_812),
    account('story-apple-mail-kept', 'studio@example.net', 'studio@example.net', 648, {
      state: 'disconnected-retained',
    }),
  ]),
  row('apple-calendar', [account('story-apple-calendar', apple, apple, 224)]),
  row('apple-contacts', [account('story-apple-contacts', apple, apple, 246)]),
  row('apple-notes', [account('story-apple-notes', apple, apple, 84, { setAside: { note: 2 } })]),
  row('gmail', [
    account('story-gmail', google, google, 9_812, { state: 'importing' }),
    account('story-gmail-other', googleOther, googleOther, 2_315, { state: 'sign-in-needed' }),
  ]),
  row('google-calendar', [
    account('story-google-calendar', google, google, 312),
    account('story-google-calendar-other', googleOther, googleOther, 65, { state: 'sign-in-needed' }),
  ]),
  row('google-contacts', [
    account('story-google-contacts', google, google, 620),
    account('story-google-contacts-other', googleOther, googleOther, 112, { state: 'sign-in-needed' }),
  ]),
  row('google-drive', [
    account('story-google-drive', google, google, 482),
    account('story-google-drive-other', googleOther, googleOther, 86, { state: 'sign-in-needed' }),
  ]),
  row('outlook-mail', [
    account('story-outlook-personal', microsoft, microsoft, 8_512, {
      state: 'importing',
      microsoft: { accountType: 'personal', tenantDomain: null },
    }),
    account('story-outlook-work', microsoftWork, microsoftWork, 1_280, {
      state: 'sign-in-needed',
      microsoft: { accountType: 'work', tenantDomain: 'example.net' },
    }),
  ]),
  row('whatsapp', [
    account('story-whatsapp', whatsapp, whatsapp, 6_418),
    account('story-whatsapp-kept', '+1 202-555-0178', '+1 202-555-0178', 2_935, {
      state: 'disconnected-retained',
    }),
  ]),
  row('slack', [
    account('story-slack', 'northstar-studio.example', 'Northstar Studio', 24_318, {
      state: 'importing',
      slack: {
        pausedUntil: null,
        needsSelection: false,
        windowDays: 180,
        reclaim: { files: 18, bytes: 72 * 1024 * 1024, suggest: true },
      },
    }),
    account('story-slack-other', 'field-notes.example', 'Field Notes', 6_420, {
      state: 'sign-in-needed',
      slack: { pausedUntil: null, needsSelection: false, windowDays: 180, reclaim: null },
    }),
  ]),
  row('obsidian', [
    account('story-vault', '~/Vaults/Studio Notes', 'Studio Notes', 1_204, {
      context: 'work',
      lastCheck: EARLIER_CHECKED,
    }),
    account('story-vault-unavailable', '~/Vaults/Personal Journal', 'Personal Journal', 412, {
      state: 'importing',
      context: 'personal',
      lastCheck: CHECKED,
    }),
  ]),
];

const inspection = (
  source: InspectionSummary['source'],
  accountId: string,
  label: string,
  count: number,
  extra: Partial<InspectionSummary> = {},
): InspectionSummary => ({
  source,
  accountId,
  label,
  count,
  enabled: true,
  phase: 'complete',
  lastSuccess: CHECKED,
  lowerBound: SETTINGS_STORY_CLOCK - 365 * DAY,
  pendingBodies: 0,
  pendingAttachments: 0,
  failedAttachments: 0,
  ...extra,
});

export const SETTINGS_STORY_INSPECTION: InspectionSummary[] = SETTINGS_STORY_STATUSES.flatMap((source) =>
  source.id === 'apple-contacts' || source.id === 'google-contacts'
    ? []
    : (source.accounts ?? []).map((held) =>
        inspection(source.id as InspectionSummary['source'], held.id, held.label, held.count, {
          enabled: held.state !== 'disconnected-retained',
        }),
      ),
);

const sync = (source: SourceSyncSnapshot['source'], accountId: string, label: string): SourceSyncSnapshot => ({
  source,
  accountId,
  label,
  enabled: true,
  status: 'idle',
  lastAttemptAt: source === 'outlook-mail' && accountId === 'story-outlook-personal' ? EARLIER_CHECKED : CHECKED,
  lastSuccessAt: source === 'outlook-mail' && accountId === 'story-outlook-personal' ? EARLIER_CHECKED : CHECKED,
  nextEligibleAt: SETTINGS_STORY_CLOCK + 15 * 60 * 1000,
  errorCode: null,
  filePending: 0,
  fileFailed: 0,
  projectionPending: 0,
  projectionFailed: 0,
});

export const SETTINGS_STORY_SYNC: SourceSyncSnapshot[] = SETTINGS_STORY_STATUSES.flatMap((source) =>
  (source.accounts ?? []).map((held) => {
    const base = sync(source.id as SourceSyncSnapshot['source'], held.id, held.label);
    if (held.state === 'sign-in-needed') return { ...base, status: 'reconnect-required', lastSuccessAt: CHECKED - DAY };
    if (held.state === 'disconnected-retained') return { ...base, enabled: false, status: 'disconnected' };
    if (held.state === 'unavailable') return { ...base, status: 'unavailable' };
    if (source.id === 'apple-mail')
      return { ...base, lastSuccessAt: SETTINGS_STORY_CLOCK, oldestInWindow: Date.UTC(2026, 5, 10) };
    if (source.id === 'imessage') return { ...base, lastSuccessAt: SETTINGS_STORY_CLOCK };
    if (source.id === 'apple-calendar' || source.id === 'apple-contacts')
      return { ...base, lastSuccessAt: SETTINGS_STORY_CLOCK - 60_000 };
    if (held.state !== 'importing') return base;
    const noun = source.id === 'obsidian' ? 'notes' : source.id === 'google-calendar' ? 'events' : 'messages';
    return {
      ...base,
      status: 'checking',
      progress: {
        step: source.id === 'slack' ? 'listing' : source.id === 'outlook-mail' ? 'preparing-search' : 'reading',
        read: { noun, count: held.count },
        ...(source.id === 'slack' ? { listed: { noun: 'conversations' as const, total: 24 } } : {}),
        ...(source.id === 'obsidian' ? { of: { done: 412, total: 860 } } : {}),
        lastCommitAt: SETTINGS_STORY_CLOCK - (source.id === 'gmail' ? 60_000 : 11_000),
        failed: false,
        readingDone: source.id === 'outlook-mail',
        quietForMs: source.id === 'gmail' ? 60_000 : 11_000,
        windowStartMs: source.id === 'obsidian' ? null : SETTINGS_STORY_CLOCK - 365 * DAY,
        reach: source.id === 'obsidian' ? 'none' : 'newest-first',
      },
      filePending: source.id === 'gmail' ? 18 : 0,
      projectionPending: source.id === 'outlook-mail' ? 272 : 0,
    };
  }),
);

let storyMode: AccountMode = 'all';
const initialStoryKinds = (): AccountKindView[] =>
  SETTINGS_STORY_STATUSES.flatMap((source) =>
    (source.accounts ?? []).map((held) => {
      const kind: AccountKind =
        held.id === 'story-messages' ||
        held.id === 'story-whatsapp' ||
        held.id === 'story-outlook-personal' ||
        (held.key === google && (source.id === 'gmail' || source.id.startsWith('google-'))) ||
        (held.key === apple && source.id.startsWith('apple-')) ||
        held.id === 'story-vault-unavailable'
          ? 'personal'
          : held.id === 'story-slack-other'
            ? 'both'
            : 'work';
      return { accountId: held.id, kind, chosen: true };
    }),
  );
let storyKinds = initialStoryKinds();
export const resetCompactSettingsFixture = (): void => {
  storyMode = 'all';
  storyKinds = initialStoryKinds();
};
const kindView = () => ({ mode: storyMode, kinds: storyKinds });
const setStoryKind = (accountId: string, kind: AccountKind | null): void => {
  storyKinds = storyKinds.filter((entry) => entry.accountId !== accountId);
  if (kind) storyKinds.push({ accountId, kind, chosen: true });
};
const statusFor = (source: string): ConnectorState =>
  SETTINGS_STORY_STATUSES.find((row) => row.id === source) ?? { id: source, status: 'not-connected' };

const slackPicker = {
  rows: [
    {
      conversationId: 'CSTORY01',
      kind: 'channel' as const,
      name: 'design',
      starred: true,
      muted: false,
      archived: false,
      selected: true,
      suggested: true,
      sectionName: 'Northstar Studio',
      memberCount: 18,
      fromMe: 42,
      mentions: 9,
      score: 83,
    },
    {
      conversationId: 'DSTORY02',
      kind: 'im' as const,
      name: 'Maya Chen',
      starred: false,
      muted: false,
      archived: false,
      selected: true,
      suggested: true,
      sectionName: null,
      memberCount: 2,
      fromMe: 27,
      mentions: 4,
      score: 71,
    },
  ],
  catalog: { state: 'ready' as const, readAt: CHECKED, failedAt: null },
  suggestions: { state: 'ready' as const, readAt: CHECKED },
  windowDays: 365,
};

export const compactSettingsHandlers: PreviewHandlers = {
  getPreferences: () => ({
    ...DEFAULT_PREFERENCES,
    permissions: {
      full_disk_access: 'granted',
      automation: 'unprompted',
    },
  }),
  listConnectorStatus: () => SETTINGS_STORY_STATUSES,
  inspectionSummaries: () => SETTINGS_STORY_INSPECTION,
  listSourceSyncStatus: () => SETTINGS_STORY_SYNC,
  getWhatsappHistory: () => ({
    'story-whatsapp': { chats: 32, reached: 28, exhausted: 0, pending: 0, unanswered: 3, unread: 1 },
    'story-whatsapp-kept': { chats: 12, reached: 10, exhausted: 2, pending: 0, unanswered: 0 },
  }),
  accountMode: kindView,
  setAccountMode: (mode) => {
    storyMode = mode;
    return kindView();
  },
  setAccountKind: (accountId, kind) => {
    setStoryKind(accountId, kind);
    return kindView();
  },
  setAccountGroupKind: (_brand, key, kind) => {
    for (const source of SETTINGS_STORY_STATUSES) {
      for (const held of source.accounts ?? []) if (held.key === key) setStoryKind(held.id, kind);
    }
    return kindView();
  },
  browserRepairCandidates: () => ({
    count: 3,
    candidates: [
      { account: { provider: 'google', accountKey: googleOther }, label: googleOther, state: 'sign-in-needed' },
      { account: { provider: 'microsoft', accountKey: microsoftWork }, label: microsoftWork, state: 'sign-in-needed' },
      {
        account: { provider: 'slack', accountKey: 'field-notes.example' },
        label: 'Field Notes',
        state: 'sign-in-needed',
      },
    ],
  }),
  browserRepairStart: () => ({ kind: 'closed', progress: [] }),
  browserSignInCancel: () => false,
  browserSignedInChoices: () => [],
  browserSignInProgress: () => [
    { provider: 'google', source: 'gmail', mode: 'connect', accountKey: null, phase: 'checking', results: null },
  ],
  connectConnector: (source) => statusFor(source),
  cancelConnect: (source) => statusFor(source),
  disconnectConnector: (source) => statusFor(source),
  deleteSourceData: (source) => statusFor(source),
  retrySourceRetention: () => 'complete',
  checkBrowserAccount: () => 'connected',
  setObsidianVaultContext: () => statusFor('obsidian'),
  getSlackPicker: () => slackPicker,
  refreshSlackPicker: () => slackPicker,
  setSlackSelection: () => statusFor('slack'),
  setSlackWindow: () => statusFor('slack'),
  freeSlackFiles: () => ({ files: 0, bytes: 0 }),
  retrySourceRead: () => true,
  sourceSetAside: (accountId) =>
    accountId === 'story-apple-notes'
      ? [
          {
            kind: 'note',
            reasonCode: 'apple-notes-note-unavailable',
            firstFailedAt: CHECKED - DAY,
            nextTryAt: SETTINGS_STORY_CLOCK + HOUR,
          },
          {
            kind: 'note',
            reasonCode: 'apple-notes-note-unreadable',
            firstFailedAt: CHECKED - 2 * DAY,
            nextTryAt: null,
          },
        ]
      : [],
  getAppBundlePath: () => '/Applications/Brief.app',
  getLlmSettings: () => DEFAULT_LLM_SETTINGS,
  getPriorityContextSettings: () => ({ historyEnabled: false, includeSentReplies: false, modeRevision: 0 }),
  getAskBackendReadiness: () => ({
    anthropic: true,
    llmapi: false,
    openrouter: false,
    openai: false,
    keyStatus: { anthropic: 'saved', llmapi: 'missing', openrouter: 'missing', openai: 'missing' },
  }),
  // The preview has no network: model lists read as unavailable, so Settings shows the saved or default model.
  getDecisionModels: () => ({ status: 'unavailable' }),
  getOpenAiModels: () => ({ status: 'unavailable' }),
  getOllamaCatalog: () => OLLAMA_STORY_RUNNING,
  ollamaAppInstalled: () => true,
  openOllama: () => undefined,
  getOllama: () => undefined,
};

const ollamaModel = (name: string, modifiedAt: string, tools: boolean): OllamaModel => ({
  name,
  digest: `sha256:preview-${name}`,
  modifiedAt,
  tools,
  completion: true,
});

/** A fictional Ollama on this Mac with six installed models (the design's "Running · 6 models installed"). */
export const OLLAMA_STORY_RUNNING: OllamaCatalog = {
  state: 'running',
  version: '0.13.0',
  installed: 6,
  ask: [
    ollamaModel('qwen3:14b', '2026-12-08T09:00:00Z', true),
    ollamaModel('llama3.2:3b', '2026-11-02T09:00:00Z', true),
  ],
  matching: [
    ollamaModel('qwen3:14b', '2026-12-08T09:00:00Z', true),
    ollamaModel('llama3.2:3b', '2026-11-02T09:00:00Z', true),
    ollamaModel('gemma3:4b', '2026-10-20T09:00:00Z', false),
  ],
};

/** Nothing answers at the standard address. */
export const OLLAMA_STORY_NOT_RUNNING: OllamaCatalog = {
  state: 'not-running',
  version: null,
  installed: 0,
  ask: [],
  matching: [],
};

/** The ordinary preview remains small; source screen stories opt in to the compact fixture. */
export const settingsHandlers: PreviewHandlers = {
  getPreferences: () => ({
    ...DEFAULT_PREFERENCES,
    permissions: { full_disk_access: 'granted', automation: 'unprompted' },
  }),
  // The preview has no work Microsoft account, so Teams has no source state.
  getTeamsSourceStates: () => [],
  readTeamsView: () => ({ accounts: [], conversations: [], messages: [], more: false, older: false }),
  listConnectorStatus: () => [
    { id: 'gmail', status: 'connected' },
    { id: 'slack', status: 'connected' },
    { id: 'imessage', status: 'connected' },
    { id: 'google-calendar', status: 'connected' },
    { id: 'apple-calendar', status: 'connected' },
    { id: 'apple-notes', status: 'connected' },
    { id: 'obsidian', status: 'connected' },
  ],
  getAppBundlePath: () => '/Applications/Brief.app',
  getLlmSettings: () => DEFAULT_LLM_SETTINGS,
  getPriorityContextSettings: () => ({ historyEnabled: false, includeSentReplies: false, modeRevision: 0 }),
  getAskBackendReadiness: () => ({
    anthropic: true,
    llmapi: false,
    openrouter: false,
    openai: false,
    keyStatus: { anthropic: 'saved', llmapi: 'missing', openrouter: 'missing', openai: 'missing' },
  }),
  getDecisionModels: () => ({ status: 'unavailable' }),
  getOpenRouterModels: () => ({ status: 'unavailable' }),
  getOpenRouterStructuredModels: () => ({ status: 'unavailable' }),
  getOpenAiModels: () => ({ status: 'unavailable' }),
  getOllamaCatalog: () => OLLAMA_STORY_RUNNING,
  ollamaAppInstalled: () => true,
  openOllama: () => undefined,
  getOllama: () => undefined,
};
