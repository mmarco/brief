// @vitest-environment jsdom
/**
 * Settings › Search and Assistant › AI provider (simplify-ai-provider-settings D6, D8), driven in jsdom.
 *
 * The section owns the IPC, so the test stubs brief() and asserts on what a save SENDS: one field at a time, never
 * the whole block.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  AiSettingsSection,
  AskBackendEntry,
  AskKeyField,
  AskPromptField,
  DEFAULT_MODEL_LABEL,
  LLMAPI_LIST_LOADING,
  LLMAPI_LIST_UNAVAILABLE,
  KEY_REJECTION_TEXT,
} from './AiSettingsSection.js';
import type {
  AskBackendId,
  AskBackendReadiness,
  AskKeyStatus,
  AskModelList,
  KeyedAskBackendId,
  LlmapiModelList,
} from '../../../shared/web/askBackends.js';
import type { DecisionProviderId } from '../../../shared/web/decisionProviders.js';
import type { OllamaCatalog, OllamaModel } from '../../../shared/web/ollama.js';
import { DEFAULT_ASK_SYSTEM_PROMPT } from '../../../shared/web/askPrompt.js';
import {
  DEFAULT_LLM_SETTINGS,
  DEFAULT_LLMAPI_EFFORT,
  DEFAULT_LLMAPI_MODEL,
  type LlmSettings,
  type LlmSettingsPatch,
} from '../../../shared/web/types.js';
import { brief, setBriefForTests } from '../lib/brief.js';
import { resetAskReadinessForTests, useOllamaCatalog } from '../lib/useAskReadiness.js';

const h = React.createElement;

let container: HTMLDivElement;
let root: Root;

function mount(node: React.ReactElement): void {
  act(() => {
    root.render(node);
  });
}

/**
 * Type into a React-controlled field.
 *
 * React keeps its own value tracker on the DOM node and skips an event whose
 * value it believes is unchanged, so assigning `el.value` and dispatching
 * `input` fires nothing. Setting through the prototype's own setter updates
 * the tracker as a real keystroke would.
 */
function typeInto(el: HTMLTextAreaElement | HTMLInputElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function byTestId(id: string): HTMLElement {
  const el = container.querySelector(`[data-testid="${id}"]`);
  if (el === null) throw new Error(`no element with data-testid="${id}"`);
  return el as HTMLElement;
}
const missingTestId = (id: string): boolean => container.querySelector(`[data-testid="${id}"]`) === null;

const click = (el: HTMLElement): void =>
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
const choose = (el: HTMLSelectElement, value: string): void =>
  act(() => {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
const optionTexts = (id: string): (string | null)[] =>
  [...(byTestId(id) as HTMLSelectElement).options].map((o) => o.textContent);

const LIST: LlmapiModelList = {
  status: 'ok',
  models: [
    {
      id: 'gpt-6-sol',
      name: 'GPT-6 Sol',
      family: 'openai',
      deprecated: false,
      reasoningLevels: ['none', 'low', 'medium', 'high', 'xhigh'],
    },
    {
      id: 'gemini-3.8-flash',
      name: 'Gemini 3.8 Flash',
      family: 'gemini-flash',
      deprecated: false,
      reasoningLevels: ['low', 'medium', 'high'],
    },
    { id: 'gpt-5.2-codex', name: 'GPT-5.2 Codex', family: 'openai', deprecated: true, reasoningLevels: [] },
  ],
};

const DECISIONS: AskModelList = {
  status: 'ok',
  models: [
    { id: '~typesafe/jev-latest', name: 'Jev', family: 'typesafe', deprecated: false },
    { id: 'google/gemini-decision-1', name: 'Gemini Decision 1', family: 'google', deprecated: false },
  ],
};
const CHATS: AskModelList = {
  status: 'ok',
  models: [{ id: 'z-ai/glm-5.3', name: 'GLM 5.3', family: 'z-ai', deprecated: false }],
};

const ollamaModel = (name: string, modifiedAt: string, tools: boolean): OllamaModel => ({
  name,
  digest: `sha256:${name}`,
  modifiedAt,
  tools,
  completion: true,
});
const QWEN = ollamaModel('qwen3:14b', '2026-12-10T10:00:00Z', true);
const LLAMA = ollamaModel('llama3.2:3b', '2026-11-01T10:00:00Z', true);
const GEMMA = ollamaModel('gemma3:4b', '2026-12-11T10:00:00Z', false);
const RUNNING: OllamaCatalog = {
  state: 'running',
  version: '0.13.0',
  installed: 6,
  ask: [LLAMA, QWEN],
  matching: [LLAMA, QWEN, GEMMA],
};
const NOT_RUNNING: OllamaCatalog = { state: 'not-running', version: null, installed: 0, ask: [], matching: [] };

interface Stub {
  backend?: AskBackendId;
  settings?: Partial<LlmSettings>;
  ask?: Partial<LlmSettings['ask']>;
  /** The selected vendor's key; other vendors default to missing. */
  key?: AskKeyStatus;
  keys?: Partial<Record<KeyedAskBackendId, AskKeyStatus>>;
  llmapiList?: LlmapiModelList;
  decisionList?: AskModelList;
  chatList?: AskModelList;
  openAiList?: AskModelList;
  ollama?: OllamaCatalog;
  ollamaApp?: boolean;
}

/** brief() for the whole section: settings, key statuses, every model list and Ollama. */
function stubBrief({
  backend = 'openrouter',
  settings = {},
  ask = {},
  key = 'saved',
  keys = {},
  llmapiList = LIST,
  decisionList = DECISIONS,
  chatList = CHATS,
  openAiList = { status: 'unavailable' },
  ollama = RUNNING,
  ollamaApp = true,
}: Stub = {}) {
  let stored: LlmSettings = {
    ...DEFAULT_LLM_SETTINGS,
    ...settings,
    ask: { ...DEFAULT_LLM_SETTINGS.ask, backend, ...ask },
  };
  const get = vi.fn(async () => stored);
  const set = vi.fn(async (patch: LlmSettingsPatch) => {
    stored = {
      ...stored,
      ask: {
        ...stored.ask,
        backend: patch.ask?.backend ?? stored.ask.backend,
        models: { ...stored.ask.models, ...(patch.ask?.models ?? {}) },
        // Mirrors main: a new LLM API model clears its effort unless the save sets one.
        efforts: {
          llmapi:
            patch.ask?.efforts && 'llmapi' in patch.ask.efforts
              ? (patch.ask.efforts.llmapi ?? null)
              : patch.ask?.models?.llmapi !== undefined && patch.ask.models.llmapi !== stored.ask.models.llmapi
                ? null
                : stored.ask.efforts.llmapi,
        },
        systemPrompt: patch.ask?.systemPrompt ?? stored.ask.systemPrompt,
      },
      priorityMatching: patch.priorityMatching ?? stored.priorityMatching,
      matchingModels: { ...stored.matchingModels, ...(patch.matchingModels ?? {}) },
      shortlistModel: patch.shortlistModel !== undefined ? patch.shortlistModel : stored.shortlistModel,
      priorityMatchingConsent: patch.priorityMatchingConsent ?? stored.priorityMatchingConsent,
    };
    // An unknown saved vendor is noted until the person picks one.
    if (patch.ask?.backend !== undefined) delete stored.ask.unavailableBackend;
    return stored;
  });
  let status: Record<KeyedAskBackendId, AskKeyStatus> = {
    anthropic: 'missing',
    llmapi: 'missing',
    openrouter: 'missing',
    openai: 'missing',
    ...(backend === 'ollama' ? {} : { [backend]: key }),
    ...keys,
  };
  const usable = (s: AskKeyStatus): boolean => s === 'saved' || s === 'environment';
  const readiness = vi.fn(async () => ({
    anthropic: usable(status.anthropic),
    llmapi: usable(status.llmapi),
    openrouter: usable(status.openrouter),
    openai: usable(status.openai),
    keyStatus: { ...status },
  }));
  const saveAskKey = vi.fn(async ({ backend: b }: { backend: KeyedAskBackendId; key: string }) => {
    status = { ...status, [b]: 'saved' };
    return { ...status };
  });
  const removeAskKey = vi.fn(async ({ backend: b }: { backend: KeyedAskBackendId }) => {
    status = { ...status, [b]: 'missing' };
    return { ...status };
  });
  const getLlmapiModels = vi.fn(async () => llmapiList);
  const getDecisionModels = vi.fn(async (_provider: DecisionProviderId) => decisionList);
  const getOpenRouterStructuredModels = vi.fn(async () => chatList);
  const getOpenAiModels = vi.fn(async () => openAiList);
  const getOpenRouterModels = vi.fn(async (): Promise<AskModelList> => ({ status: 'unavailable' }));
  const getOllamaCatalog = vi.fn(async (_refresh: boolean) => ollama);
  const ollamaAppInstalled = vi.fn(async () => ollamaApp);
  const openOllama = vi.fn(async () => undefined);
  const getOllama = vi.fn(async () => undefined);
  let context = { historyEnabled: true, includeSentReplies: true, modeRevision: 0 };
  const getPriorityContextSettings = vi.fn(async () => context);
  const setPriorityContextSettings = vi.fn(
    async (patch: { historyEnabled?: boolean; includeSentReplies?: boolean }) => {
      context = { ...context, ...patch, modeRevision: context.modeRevision + 1 };
      return context;
    },
  );
  const saveProviderSettings = vi.fn(
    async ({ vendor, llm, history, credential }: Parameters<(typeof window.brief)['saveProviderSettings']>[0]) => {
      const result: import('../../../shared/web/providerSettings').ProviderSaveResult = { saved: [] };
      if (credential && vendor !== 'ollama') {
        if (credential.action === 'set') await saveAskKey({ backend: vendor, key: credential.key });
        else await removeAskKey({ backend: vendor });
        result.saved.push('key');
      }
      if (llm) {
        result.llm = await set(llm as LlmSettingsPatch);
        result.saved.push('llm');
      }
      if (history) {
        result.history = await setPriorityContextSettings(history as Parameters<typeof setPriorityContextSettings>[0]);
        result.saved.push('history');
      }
      return result;
    },
  );
  setBriefForTests({
    saveProviderSettings,
    getLlmSettings: get,
    setLlmSettings: set,
    getAskBackendReadiness: readiness,
    saveAskKey,
    removeAskKey,
    getLlmapiModels,
    getDecisionModels,
    getOpenRouterStructuredModels,
    getOpenAiModels,
    getOpenRouterModels,
    getOllamaCatalog,
    ollamaAppInstalled,
    openOllama,
    getOllama,
    getPriorityContextSettings,
    setPriorityContextSettings,
  });
  return {
    get,
    set,
    saveProviderSettings,
    saveAskKey,
    removeAskKey,
    getLlmapiModels,
    getDecisionModels,
    getOpenRouterStructuredModels,
    getOllamaCatalog,
    ollamaAppInstalled,
    openOllama,
    getOllama,
  };
}

/** Let the stubbed IPC promises settle inside act(). */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function mountSection(props: Parameters<typeof AiSettingsSection>[0] = {}): Promise<void> {
  mount(h(AiSettingsSection, props));
  for (let i = 0; i < 4; i++) await settle();
}

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  resetAskReadinessForTests();
  container = document.createElement('div');
  document.body.appendChild(container);
  act(() => {
    root = createRoot(container);
  });
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  setBriefForTests(null);
});

const entryProps = {
  disabled: false,
  llmapiModels: null,
  onBackend: () => undefined,
  onModel: () => undefined,
  onEffort: () => undefined,
};

it('associates the AI field labels and key feedback with their native controls', () => {
  mount(
    h(AskKeyField, {
      backend: 'anthropic',
      status: 'missing',
      disabled: false,
      error: 'Key rejected',
      onSave: vi.fn(),
      onRemove: vi.fn(),
    }),
  );
  const keyInput = byTestId('ai-ask-key-input') as HTMLInputElement;
  expect(keyInput.labels?.[0]?.textContent).toBe('Anthropic key');
  expect(keyInput.getAttribute('aria-describedby')?.split(/\s+/)).toContain(byTestId('ai-ask-key-error').id);

  mount(
    h(AskBackendEntry, { ...entryProps, ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'llmapi' }, llmapiModels: LIST }),
  );
  expect(byTestId('ai-ask-backend').getAttribute('aria-label')).toBe('AI vendor');
  expect((byTestId('ai-ask-llmapi-model') as HTMLSelectElement).labels?.[0]?.textContent).toBe('Model');
  expect((byTestId('ai-ask-llmapi-effort') as HTMLSelectElement).labels?.[0]?.textContent).toBe('Reasoning effort');
  mount(h(AskBackendEntry, { ...entryProps, ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'llmapi' } }));
  expect(
    (byTestId('ai-ask-llmapi-model') as HTMLSelectElement).getAttribute('aria-describedby')?.split(/\s+/),
  ).toContain(byTestId('ai-ask-llmapi-list').id);
  mount(h(AskPromptField, { value: 'Draft', disabled: false, onChange: vi.fn(), onReset: vi.fn() }));
  expect((byTestId('ai-ask-prompt') as HTMLTextAreaElement).labels?.[0]?.textContent).toBe('Instructions');
});

it('associates a key save refusal without marking the cleared native password value as invalid syntax', () => {
  mount(
    h(AskKeyField, {
      backend: 'anthropic',
      status: 'missing',
      disabled: false,
      error: 'Could not save this key. Try again.',
      onSave: vi.fn(),
      onRemove: vi.fn(),
    }),
  );
  const input = byTestId('ai-ask-key-input') as HTMLInputElement;
  const error = byTestId('ai-ask-key-error');
  expect(input.value).toBe('');
  expect(input.getAttribute('aria-invalid')).toBeNull();
  expect(input.getAttribute('aria-describedby')?.split(/\s+/)).toContain(error.id);
  expect(error.getAttribute('role')).toBe('alert');
});

// Value: protects=REV-24 in Settings and ask-backends "Cloud keys are saved in Settings": each cloud vendor says where
// its key comes from and no hint promises a local fallback; fails_when=Settings shows a key value, omits a status, or
// still says to edit .env and restart; seam=AskBackendEntry readiness prop
describe('AskBackendEntry key status (complete-uat-ws06-ask-sessions D5, self-contained-mac-install D3)', () => {
  const readinessOf = (anthropic: AskKeyStatus, llmapi: AskKeyStatus = 'missing'): AskBackendReadiness => ({
    anthropic: anthropic === 'saved' || anthropic === 'environment',
    llmapi: llmapi === 'saved' || llmapi === 'environment',
    openrouter: false,
    openai: false,
    keyStatus: { anthropic, llmapi, openrouter: 'missing', openai: 'missing' },
  });
  const entry = (backend: 'anthropic' | 'llmapi' | 'ollama', readiness: AskBackendReadiness) =>
    h(AskBackendEntry, { ...entryProps, ask: { ...DEFAULT_LLM_SETTINGS.ask, backend }, readiness });
  it('shows each of the four key statuses beside the selected vendor, and what a missing key means', () => {
    const cases: [AskKeyStatus, string, boolean][] = [
      ['saved', 'Key saved', false],
      ['environment', "Using the key from Brief's environment", false],
      ['missing', 'No key', true],
      ['unreadable', "Saved key can't be read on this Mac; save it again", true],
    ];
    for (const [status, label, needed] of cases) {
      mount(entry('anthropic', readinessOf(status)));
      expect(byTestId('ai-ask-key-status').textContent).toBe(label);
      expect(byTestId('ai-ask-key-status').dataset.status).toBe(status);
      expect(!missingTestId('ai-ask-key-needed')).toBe(needed);
    }
    mount(entry('llmapi', readinessOf('saved', 'missing')));
    expect(byTestId('ai-ask-key-status').textContent).toBe('No key');
    expect(byTestId('ai-ask-key-needed').textContent).toBe("Ask can't run until a key is saved.");
    mount(entry('ollama', readinessOf('missing', 'missing')));
    expect(missingTestId('ai-ask-key-status')).toBe(true);
    expect(missingTestId('ai-ask-key-input')).toBe(true);
  });
  it('hints no longer promise a local fallback or a restart', () => {
    for (const backend of ['anthropic', 'llmapi'] as const) {
      mount(entry(backend, readinessOf('missing', 'missing')));
      expect(byTestId('ai-ask-backend-hint').textContent).not.toMatch(/without it|on this computer and says so/);
      expect(container.textContent).not.toMatch(/restart Brief|\.env/);
    }
  });
  // Value: protects=ask-backends "OpenRouter disclosure in Settings", "Context snapshot with each question" and "OpenAI
  // provider": every cloud vendor's disclosure names the account metadata sent with each question, and Ollama's does
  // not; fails_when=the sentence is dropped for a cloud vendor or claimed for Ollama; seam=AskBackendEntry hint
  it('names the account metadata each question carries for every cloud vendor, and not for Ollama', () => {
    const context = "Each question carries your account names, record counts and today's date.";
    for (const backend of ['openrouter', 'anthropic', 'openai', 'llmapi'] as const) {
      mount(h(AskBackendEntry, { ...entryProps, ask: { ...DEFAULT_LLM_SETTINGS.ask, backend } }));
      const hint = byTestId('ai-ask-backend-hint').textContent ?? '';
      expect(hint).toMatch(/^Everything below uses /);
      expect(hint.endsWith(` ${context}`)).toBe(true);
    }
    mount(h(AskBackendEntry, { ...entryProps, ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'ollama' } }));
    expect(byTestId('ai-ask-backend-hint').textContent).not.toContain('account names');
  });
  it('no key value is rendered', () => {
    mount(entry('anthropic', readinessOf('saved', 'saved')));
    expect(container.textContent).not.toMatch(/sk-|ANTHROPIC_API_KEY=/);
  });
});

// Value: protects=ask-backends "Save a key" / "Remove a key": Settings saves, replaces and removes a key through main,
// shows the new status without a restart, shows each refusal's reason, and the key's characters never stay in the
// window; fails_when=the key lingers in the DOM, a rejection is swallowed, or the status waits for a relaunch;
// seam=AiSettingsSection over a stubbed brief()
describe('AiSettingsSection cloud keys', () => {
  const KEY = 'sk-ant-api03-typed-in-settings-0123456789';

  it('saves a pasted key, clears the field, shows Key saved without a relaunch, and removes it', async () => {
    const { saveAskKey, removeAskKey } = stubBrief({ backend: 'anthropic', key: 'missing' });
    await mountSection();
    expect(byTestId('ai-ask-key-status').textContent).toBe('No key');
    const input = byTestId('ai-ask-key-input') as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(missingTestId('ai-ask-key-save')).toBe(true);
    expect(byTestId('ai-ask-key-needed').textContent).toBe("Ask can't run until a key is saved.");
    expect(missingTestId('ai-ask-key-remove')).toBe(true);
    typeInto(input, `  ${KEY}\n`);
    expect(document.body.innerHTML).not.toContain(KEY);
    click(byTestId('ai-provider-save'));
    await settle();
    await settle();
    // A password field drops the pasted line break; main trims the spaces (askKeys.test.ts).
    expect(saveAskKey).toHaveBeenCalledWith({ backend: 'anthropic', key: `  ${KEY}` });
    expect(input.value).toBe('');
    expect(byTestId('ai-ask-key-status').textContent).toBe('Key saved');
    // Saved: the status with Replace and Remove, and no field until Replace.
    expect(byTestId('ai-ask-key-replace').textContent).toBe('Replace');
    expect(missingTestId('ai-ask-key-input')).toBe(true);
    expect(document.body.innerHTML).not.toContain(KEY);
    click(byTestId('ai-ask-key-remove'));
    expect(removeAskKey).not.toHaveBeenCalled();
    click(byTestId('ai-key-confirm'));
    click(byTestId('ai-provider-save'));
    await settle();
    await settle();
    expect(removeAskKey).toHaveBeenCalledWith({ backend: 'anthropic' });
    expect(byTestId('ai-ask-key-status').textContent).toBe('No key');
  });

  it('shows why main refused an empty key', async () => {
    const stub = stubBrief({ backend: 'anthropic', key: 'missing' });
    stub.saveAskKey.mockImplementation(async () => {
      throw new Error("Error invoking remote method 'brief:saveAskKey': AskKeyRejected: ask-key-rejected-empty");
    });
    await mountSection();
    typeInto(byTestId('ai-ask-key-input') as HTMLInputElement, '   ');
    click(byTestId('ai-provider-save'));
    await settle();
    expect(byTestId('ai-ask-key-error').textContent).toBe(KEY_REJECTION_TEXT.empty);
    expect(byTestId('ai-ask-key-status').textContent).toBe('No key');
  });

  it('shows why main refused when this Mac cannot encrypt, and nothing of the key remains', async () => {
    const stub = stubBrief({ backend: 'anthropic', key: 'environment' });
    stub.saveAskKey.mockImplementation(async () => {
      throw new Error(
        "Error invoking remote method 'brief:saveAskKey': AskKeyRejected: ask-key-rejected-encryption-unavailable",
      );
    });
    await mountSection();
    expect(byTestId('ai-ask-key-status').textContent).toBe("Using the key from Brief's environment");
    const input = byTestId('ai-ask-key-input') as HTMLInputElement;
    typeInto(input, KEY);
    click(byTestId('ai-provider-save'));
    await settle();
    expect(byTestId('ai-ask-key-error').textContent).toBe(KEY_REJECTION_TEXT['encryption-unavailable']);
    expect(input.value).toBe('');
    expect(document.body.innerHTML).not.toContain(KEY);
  });
});

it('keeps a saved OpenRouter Ask model visible when the public catalog no longer lists it', () => {
  mount(
    h(AskBackendEntry, {
      ...entryProps,
      ask: {
        ...DEFAULT_LLM_SETTINGS.ask,
        backend: 'openrouter',
        models: { ...DEFAULT_LLM_SETTINGS.ask.models, openrouter: 'example/previous-model' },
      },
      openRouterModels: {
        status: 'ok',
        models: [{ id: 'example/current-model', name: 'Current Model', family: 'example', deprecated: false }],
      },
    }),
  );
  const select = byTestId('ai-ask-openrouter-model') as HTMLSelectElement;
  expect(select.value).toBe('example/previous-model');
  expect([...select.options].map((option) => option.textContent)).toEqual([
    'nvidia/nemotron-3.5-lightning:free (default)',
    'example/previous-model (not listed)',
    'Current Model · example/current-model',
  ]);
  expect(select.querySelector('optgroup')?.label).toBe('example');
});

describe('LLM API model choice (add-llmapi-ask-backend)', () => {
  const llmapi = (model: string | null) => ({
    ...DEFAULT_LLM_SETTINGS.ask,
    backend: 'llmapi' as const,
    models: { ...DEFAULT_LLM_SETTINGS.ask.models, llmapi: model },
  });

  it('offers the default first, then the gateway models grouped by family, and names llmapi.ai and its upstreams', () => {
    mount(h(AskBackendEntry, { ...entryProps, ask: llmapi(null), llmapiModels: LIST }));
    expect(optionTexts('ai-ask-llmapi-model')).toEqual([
      DEFAULT_MODEL_LABEL.llmapi,
      'Gemini 3.8 Flash · gemini-3.8-flash',
      'GPT-5.2 Codex · gpt-5.2-codex (deprecated)',
      'GPT-6 Sol · gpt-6-sol',
    ]);
    expect(DEFAULT_MODEL_LABEL.llmapi).toBe(`${DEFAULT_LLMAPI_MODEL} (default)`);
    expect([...container.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['gemini-flash', 'openai']);
    expect((byTestId('ai-ask-llmapi-model') as HTMLSelectElement).value).toBe('');
    expect(byTestId('ai-ask-backend-hint').textContent).toBe(
      "Everything below uses llmapi.ai. Records it reads, personal ones included, are sent to llmapi.ai and the model's provider. Each question carries your account names, record counts and today's date.",
    );
  });

  it('keeps a saved model the list no longer has, marked as not listed', () => {
    mount(h(AskBackendEntry, { ...entryProps, ask: llmapi('old-model'), llmapiModels: LIST }));
    expect((byTestId('ai-ask-llmapi-model') as HTMLSelectElement).value).toBe('old-model');
    expect(optionTexts('ai-ask-llmapi-model')).toContain('old-model (not listed)');
    expect(optionTexts('ai-ask-llmapi-model')).toContain('GPT-6 Sol · gpt-6-sol');
  });

  it('says the list is unavailable and still offers the saved model and the default', () => {
    mount(h(AskBackendEntry, { ...entryProps, ask: llmapi('gpt-6-sol'), llmapiModels: { status: 'unavailable' } }));
    expect(optionTexts('ai-ask-llmapi-model')).toEqual([DEFAULT_MODEL_LABEL.llmapi, 'gpt-6-sol']);
    expect((byTestId('ai-ask-llmapi-model') as HTMLSelectElement).value).toBe('gpt-6-sol');
    expect(byTestId('ai-ask-llmapi-list').textContent).toBe(LLMAPI_LIST_UNAVAILABLE);
  });

  it('says the list is loading until main answers', () => {
    mount(h(AskBackendEntry, { ...entryProps, ask: llmapi(null) }));
    expect(byTestId('ai-ask-llmapi-list').textContent).toBe(LLMAPI_LIST_LOADING);
  });

  it('saves a picked model into the LLM API slot, and the default as null', async () => {
    const { set, getLlmapiModels } = stubBrief({ backend: 'llmapi' });
    await mountSection();
    expect(getLlmapiModels).toHaveBeenCalledTimes(1);
    const select = byTestId('ai-ask-llmapi-model') as HTMLSelectElement;
    choose(select, 'gpt-6-sol');
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenLastCalledWith({ ask: { models: { llmapi: 'gpt-6-sol' } } });
    choose(select, '');
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenLastCalledWith({ ask: { models: { llmapi: null } } });
  });

  it('asks llmapi.ai for nothing while Claude is selected, and reads a failed request as unavailable', async () => {
    const { getLlmapiModels } = stubBrief({ backend: 'anthropic' });
    await mountSection();
    expect(getLlmapiModels).not.toHaveBeenCalled();
    getLlmapiModels.mockImplementationOnce(async () => {
      throw new Error('ipc down');
    });
    click(byTestId('ai-ask-backend-llmapi'));
    expect(getLlmapiModels).not.toHaveBeenCalled();
    click(byTestId('ai-activate-vendor'));
    await settle();
    await settle();
    expect(getLlmapiModels).toHaveBeenCalledTimes(1);
    expect(byTestId('ai-ask-llmapi-list').dataset.status).toBe('unavailable');
  });
});

describe('LLM API effort (benchmark-fast-ask-models D3)', () => {
  const ask = (model: string | null, effort: LlmSettings['ask']['efforts']['llmapi']) => ({
    ...DEFAULT_LLM_SETTINGS.ask,
    backend: 'llmapi' as const,
    models: { ...DEFAULT_LLM_SETTINGS.ask.models, llmapi: model },
    efforts: { llmapi: effort },
  });
  const options = () => optionTexts('ai-ask-llmapi-effort');
  // The shipped default model, by default or by name, shows its shipped effort as the default.
  const defaultFor = (id: string) =>
    id === DEFAULT_LLMAPI_MODEL && DEFAULT_LLMAPI_EFFORT !== null
      ? `${DEFAULT_LLMAPI_EFFORT} (default)`
      : 'Model default';
  const entry = (a: LlmSettings['ask'], list: LlmapiModelList | null) =>
    h(AskBackendEntry, { ...entryProps, ask: a, llmapiModels: list });

  it("offers the model's default and exactly the levels the gateway lists for the chosen model", () => {
    mount(entry(ask('gpt-6-sol', null), LIST));
    expect(options()).toEqual([defaultFor('gpt-6-sol'), 'none', 'low', 'medium', 'high', 'xhigh']);
    const defaultLevels =
      LIST.status === 'ok' ? (LIST.models.find((m) => m.id === DEFAULT_LLMAPI_MODEL)?.reasoningLevels ?? []) : [];
    mount(entry(ask(null, null), LIST));
    expect(options()).toEqual([
      DEFAULT_LLMAPI_EFFORT === null ? 'Model default' : `${DEFAULT_LLMAPI_EFFORT} (default)`,
      ...defaultLevels,
    ]);
  });

  it('is hidden for a model that lists no level, or while the list is loading, with nothing saved', () => {
    mount(entry(ask('gpt-5.2-codex', null), LIST));
    expect(missingTestId('ai-ask-llmapi-effort')).toBe(true);
    mount(entry(ask('gpt-6-sol', null), null));
    expect(missingTestId('ai-ask-llmapi-effort')).toBe(true);
  });

  it('keeps a saved level visible when the model no longer lists it or the list is unavailable', () => {
    mount(entry(ask('gpt-5.2-codex', 'low'), LIST));
    expect(options()).toEqual(['Model default', 'low (not listed)']);
    expect((byTestId('ai-ask-llmapi-effort') as HTMLSelectElement).value).toBe('low');
    mount(entry(ask('gpt-6-sol', 'none'), { status: 'unavailable' }));
    expect(options()).toEqual([defaultFor('gpt-6-sol'), 'none']);
  });

  it('saves a picked effort alone, and a new model clears it', async () => {
    const { set } = stubBrief({ backend: 'llmapi', ask: { models: ask('gpt-6-sol', null).models } });
    await mountSection();
    choose(byTestId('ai-ask-llmapi-effort') as HTMLSelectElement, 'none');
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenLastCalledWith({ ask: { efforts: { llmapi: 'none' } } });
    expect((byTestId('ai-ask-llmapi-effort') as HTMLSelectElement).value).toBe('none');
    choose(byTestId('ai-ask-llmapi-model') as HTMLSelectElement, 'gemini-3.8-flash');
    click(byTestId('ai-provider-save'));
    await settle();
    expect((byTestId('ai-ask-llmapi-effort') as HTMLSelectElement).value).toBe('');
  });
});

describe('AskPromptField', () => {
  it('disables Reset while the prompt is the shipped one', () => {
    mount(
      h(AskPromptField, {
        value: DEFAULT_ASK_SYSTEM_PROMPT,
        disabled: false,
        onChange: () => undefined,
        onReset: () => undefined,
      }),
    );
    expect((byTestId('ai-ask-prompt-reset') as HTMLButtonElement).disabled).toBe(true);
  });

  it('enables Reset once the prompt is edited, and reports the edit', () => {
    const onChange = vi.fn();
    mount(h(AskPromptField, { value: 'Cite everything.', disabled: false, onChange, onReset: () => undefined }));
    expect((byTestId('ai-ask-prompt-reset') as HTMLButtonElement).disabled).toBe(false);
    typeInto(byTestId('ai-ask-prompt') as HTMLTextAreaElement, 'Cite everything, briefly.');
    expect(onChange).toHaveBeenCalledWith('Cite everything, briefly.');
  });
});

describe('AiSettingsSection', () => {
  it('loads OpenRouter, the default vendor, with no question-filter or source settings and no Ollama read', async () => {
    const { getOllamaCatalog } = stubBrief();
    await mountSection();
    expect(byTestId('ai-ask-backend-openrouter').getAttribute('aria-pressed')).toBe('true');
    expect(missingTestId('ai-ask-sources')).toBe(true);
    expect(missingTestId('query-filter-settings')).toBe(true);
    expect(getOllamaCatalog).not.toHaveBeenCalled();
  });

  // Value: protects=BUG-014 (uat-20261023-16): the AI provider tab never promises the removed missing-key fallback;
  // fails_when=a text says answers fall back to this computer or to edit .env and restart; seam=AiSettingsSection text
  it('promises no missing-key fallback or restart (BUG-014)', async () => {
    stubBrief({ key: 'missing' });
    await mountSection();
    expect(byTestId('ai-settings').textContent).not.toMatch(/fall back|restart|\.env|Not available/);
  });

  // Value: protects=ask-backends "Saved Claude model not in the list" (simplify-ai-provider-settings 5.2, D6);
  // fails_when=Claude's Ask model is free text again, or an upgraded profile's saved name is dropped or replaced;
  // seam=AiSettingsSection over a stubbed brief()
  it('saved claude model not in the list stays selected as not listed', async () => {
    const { set } = stubBrief({
      backend: 'anthropic',
      ask: { models: { ...DEFAULT_LLM_SETTINGS.ask.models, anthropic: 'claude-sonnet-4-retired' } },
    });
    await mountSection();
    expect(missingTestId('ai-ask-model')).toBe(true);
    const select = byTestId('ai-ask-anthropic-model') as HTMLSelectElement;
    expect(select.labels?.[0]?.textContent).toBe('Model');
    expect(select.value).toBe('claude-sonnet-4-retired');
    expect(optionTexts('ai-ask-anthropic-model')).toEqual([
      'Claude Sonnet 5 (default)',
      'claude-sonnet-4-retired (not listed)',
      'Claude Sonnet 5.5 · claude-sonnet-5-5',
      'Claude Haiku 5.5 · claude-haiku-5-5',
      'Claude Opus 5.5 · claude-opus-5-5',
    ]);
    choose(select, 'claude-opus-5-5');
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenLastCalledWith({ ask: { models: { anthropic: 'claude-opus-5-5' } } });
    choose(byTestId('ai-ask-anthropic-model') as HTMLSelectElement, '');
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenLastCalledWith({ ask: { models: { anthropic: null } } });
    expect(optionTexts('ai-ask-anthropic-model')).not.toContain('claude-sonnet-4-retired (not listed)');
  });

  it('sends the shipped prompt when Reset to default is clicked', async () => {
    const { set } = stubBrief({ ask: { systemPrompt: 'Cite everything.' } });
    await mountSection();
    click(byTestId('ai-ask-prompt-reset'));
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenCalledWith({ ask: { systemPrompt: DEFAULT_ASK_SYSTEM_PROMPT } });
  });

  // The raw message of a refused read never shows (source-item-resilience "A row reports each failure by its kind").
  it('shows a plain sentence when the settings cannot be read', async () => {
    setBriefForTests({
      getLlmSettings: vi.fn(async () => {
        throw new Error("Error invoking remote method 'brief:getLlmSettings': SqliteError: prefs-unreadable");
      }),
      getPriorityContextSettings: vi.fn(async () => ({
        historyEnabled: false,
        includeSentReplies: false,
        modeRevision: 0,
      })),
      setLlmSettings: vi.fn(),
    });
    mount(h(AiSettingsSection));
    await settle();
    const text = byTestId('ai-settings').textContent ?? '';
    expect(text).toContain('Brief could not do that. Try again.');
    expect(text).not.toMatch(/remote method|SqliteError|prefs-unreadable/);
  });
});

// Value: protects=ask-backends "One AI vendor for every model feature" and "Ollama status", inbox-priorities "The
// Matching model comes from the selected vendor" and "Priority matching sends text only to the selected vendor"
// (simplify-ai-provider-settings 5.1, D6, D8); fails_when=another vendor's key, list or shortlist shows, consent resets
// on a vendor switch, or an Ollama that is not running offers its lists; seam=AiSettingsSection over a stubbed brief()
describe('one AI vendor (simplify-ai-provider-settings 5.1)', () => {
  it('openrouter shows shortlist and grouped matching list', async () => {
    const { set, getDecisionModels, getOpenRouterStructuredModels } = stubBrief();
    await mountSection();
    expect([...byTestId('ai-ask-backend').querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'OpenRouter',
      'Claude',
      'OpenAI',
      'Ollama',
      'LLM API',
    ]);
    expect(byTestId('ai-ask-backend-hint').textContent).toBe(
      "Everything below uses OpenRouter. Records it reads, personal ones included, are sent to OpenRouter and the model's provider. Each question carries your account names, record counts and today's date.",
    );
    expect(container.querySelectorAll('form[data-testid$="-key"], [data-testid$="-key"][data-status]').length).toBe(1);
    expect(byTestId('ai-openrouter-links').textContent).toContain('Create an OpenRouter key');
    expect(optionTexts('ai-shortlist-model')).toEqual(['Voyage 2.5 Lite (default)', 'Voyage 3', 'Amazon Rerank 1.0']);
    expect(getDecisionModels).toHaveBeenCalledWith('openrouter');
    expect(getOpenRouterStructuredModels).toHaveBeenCalledOnce();
    const matching = byTestId('ai-matching-model') as HTMLSelectElement;
    expect(matching.labels?.[0]?.textContent).toBe('Matching model');
    expect(matching.value).toBe('');
    expect([...matching.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['Decision models', 'Chat models']);
    // The default model appears once, as the default, as ListedModelSelect shows it (final review finding 8).
    expect(optionTexts('ai-matching-model')).toEqual([
      '~typesafe/jev-latest (default)',
      'Gemini Decision 1 · google/gemini-decision-1',
      'GLM 5.3 · z-ai/glm-5.3',
    ]);
    // The order of the designs: switch, shortlist, matching model, disclosure, consent, Slack choices.
    const order = [
      'ai-priority-matching-switch',
      'ai-shortlist-model',
      'ai-matching-model',
      'ai-priority-matching-disclosure',
      'ai-priority-consent',
      'ai-priority-history-switch',
      'ai-priority-sent-switch',
    ].map(byTestId);
    for (let i = 1; i < order.length; i++)
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(byTestId('ai-priority-matching-disclosure').textContent).toContain(
      "to OpenRouter and the selected models' providers in the background",
    );
    choose(matching, 'chat:z-ai/glm-5.3');
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenLastCalledWith({ matchingModels: { openrouter: { id: 'z-ai/glm-5.3', kind: 'chat' } } });
    choose(byTestId('ai-shortlist-model') as HTMLSelectElement, 'mongodb/rerank-3');
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenLastCalledWith({ shortlistModel: 'mongodb/rerank-3' });
    choose(byTestId('ai-matching-model') as HTMLSelectElement, '');
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenLastCalledWith({ matchingModels: { openrouter: null } });
  });

  it('claude shows one key and no shortlist', async () => {
    const { set, getDecisionModels } = stubBrief({ backend: 'anthropic' });
    await mountSection();
    expect(byTestId('ai-ask-backend-anthropic').getAttribute('aria-pressed')).toBe('true');
    expect(byTestId('ai-ask-backend-hint').textContent).toBe(
      "Everything below uses Anthropic. Records it reads, personal ones included, are sent to Anthropic. Each question carries your account names, record counts and today's date.",
    );
    expect(container.querySelectorAll('[data-testid="ai-ask-key"]').length).toBe(1);
    expect(container.querySelector('[data-testid^="ai-matching-"][data-testid$="-key"]')).toBeNull();
    expect(missingTestId('ai-shortlist-model')).toBe(true);
    expect(missingTestId('ai-openrouter-links')).toBe(true);
    expect(missingTestId('ai-classifier-kind')).toBe(true);
    expect(getDecisionModels).not.toHaveBeenCalled();
    expect(optionTexts('ai-matching-model')).toEqual([
      'Claude Sonnet 5 (default)',
      'Claude Sonnet 5.5 · claude-sonnet-5-5',
      'Claude Haiku 5.5 · claude-haiku-5-5',
      'Claude Opus 5.5 · claude-opus-5-5',
    ]);
    const disclosure = byTestId('ai-priority-matching-disclosure').textContent ?? '';
    expect(disclosure).toBe(
      "Sends each new message's title, text and participants, with your priorities, to Anthropic in the background.",
    );
    expect(byTestId('ai-priority-consent').closest('label')?.textContent).toBe('Allow background matching');
    choose(byTestId('ai-matching-model') as HTMLSelectElement, 'claude-opus-5-5');
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenLastCalledWith({ matchingModels: { anthropic: 'claude-opus-5-5' } });
  });

  it('openai offers only its decision models, and its disclosure names OpenAI and row summaries', async () => {
    const { getDecisionModels, getOpenRouterStructuredModels } = stubBrief({
      backend: 'openai',
      decisionList: {
        status: 'ok',
        models: [{ id: 'gpt-6-luna', name: 'GPT-6 Luna', family: 'openai', deprecated: false }],
      },
    });
    await mountSection();
    expect(getDecisionModels).toHaveBeenCalledWith('openai');
    expect(getOpenRouterStructuredModels).not.toHaveBeenCalled();
    expect(optionTexts('ai-matching-model')).toEqual(['gpt-6-luna (default)']);
    expect(byTestId('ai-priority-matching-disclosure').textContent).toBe(
      "Sends each new message's title, text and participants, with your priorities, to OpenAI in the background. Longer messages also go there to summarize each row.",
    );
  });

  it('ollama running shows status and no key and no consent', async () => {
    const { getOllamaCatalog, ollamaAppInstalled, set } = stubBrief({ backend: 'ollama' });
    await mountSection();
    expect(getOllamaCatalog).toHaveBeenCalledWith(false);
    expect(ollamaAppInstalled).toHaveBeenCalled();
    expect(byTestId('ai-ask-backend-hint').textContent).toBe(
      'Everything below uses the Ollama on this Mac and the models you installed. Nothing leaves the device.',
    );
    expect(byTestId('ai-ollama-status-text').textContent).toBe('Running · 6 models installed');
    expect(byTestId('ai-ollama-check').textContent).toBe('Check again');
    expect(missingTestId('ai-ollama-open')).toBe(true);
    expect(missingTestId('ai-ollama-get')).toBe(true);
    expect(missingTestId('ai-ask-key')).toBe(true);
    expect(missingTestId('ai-priority-consent')).toBe(true);
    expect(missingTestId('ai-shortlist-model')).toBe(true);
    // No saved model: the most recently modified one of each list shows as selected.
    const ask = byTestId('ai-ask-ollama-model') as HTMLSelectElement;
    expect(ask.disabled).toBe(false);
    expect(ask.value).toBe('qwen3:14b');
    expect(optionTexts('ai-ask-ollama-model')).toEqual(['llama3.2:3b', 'qwen3:14b']);
    expect(container.textContent).toContain('Installed models that can use tools.');
    const matching = byTestId('ai-matching-model') as HTMLSelectElement;
    expect(matching.disabled).toBe(false);
    expect(matching.value).toBe('gemma3:4b');
    expect(container.textContent).toContain('Installed models that can return structured answers.');
    expect(byTestId('ai-priority-matching-disclosure').textContent).toBe(
      'Runs on this Mac in the background. Nothing leaves the device.',
    );
    expect((byTestId('ai-priority-history-switch') as HTMLInputElement).disabled).toBe(false);
    choose(ask, 'llama3.2:3b');
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenLastCalledWith({ ask: { models: { ollama: 'llama3.2:3b' } } });
    choose(byTestId('ai-matching-model') as HTMLSelectElement, 'qwen3:14b');
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenLastCalledWith({ matchingModels: { ollama: 'qwen3:14b' } });
    click(byTestId('ai-ollama-check'));
    await settle();
    expect(getOllamaCatalog).toHaveBeenLastCalledWith(true);
  });

  it("ollama not running disables both model lists and shows 'Matching waits until Ollama is running.'", async () => {
    const { openOllama } = stubBrief({
      backend: 'ollama',
      ollama: NOT_RUNNING,
      ask: { models: { ...DEFAULT_LLM_SETTINGS.ask.models, ollama: 'qwen3:14b' } },
      settings: { matchingModels: { ...DEFAULT_LLM_SETTINGS.matchingModels, ollama: 'qwen3:14b' } },
    });
    await mountSection();
    expect(byTestId('ai-ollama-status-text').textContent).toBe('Not running on this Mac');
    expect(byTestId('ai-ollama-check').textContent).toBe('Check again');
    const ask = byTestId('ai-ask-ollama-model') as HTMLSelectElement;
    const matching = byTestId('ai-matching-model') as HTMLSelectElement;
    expect(ask.disabled).toBe(true);
    expect(matching.disabled).toBe(true);
    expect(ask.value).toBe('qwen3:14b');
    expect(optionTexts('ai-ask-ollama-model')).toEqual(['qwen3:14b']);
    expect(byTestId('ai-priority-matching-disclosure').textContent).toBe('Matching waits until Ollama is running.');
    click(byTestId('ai-ollama-open'));
    await settle();
    expect(openOllama).toHaveBeenCalledOnce();
  });

  it('ollama not installed offers Get Ollama, which opens the download page through main', async () => {
    const { getOllama, openOllama } = stubBrief({ backend: 'ollama', ollama: NOT_RUNNING, ollamaApp: false });
    await mountSection();
    expect(missingTestId('ai-ollama-open')).toBe(true);
    click(byTestId('ai-ollama-get'));
    await settle();
    expect(getOllama).toHaveBeenCalledOnce();
    expect(openOllama).not.toHaveBeenCalled();
  });

  // Value: protects=the carried finding that Ask follows "Check again" without a restart: Settings reads through the
  // window's one Ollama catalog, so every Ask reader gets the new state; fails_when=Check again updates only the
  // Settings row and the question box keeps "not running"; seam=useOllamaCatalog beside AiSettingsSection
  it('check again reaches every ask reader of the ollama catalog', async () => {
    const { getOllamaCatalog } = stubBrief({ backend: 'ollama', ollama: NOT_RUNNING });
    function Probe(): React.ReactElement {
      const catalog = useOllamaCatalog(true);
      return h('output', { 'data-testid': 'probe' }, catalog?.state ?? 'unknown');
    }
    mount(h(React.Fragment, null, h(AiSettingsSection), h(Probe)));
    for (let i = 0; i < 4; i++) await settle();
    expect(byTestId('probe').textContent).toBe('not-running');
    const usable: OllamaCatalog = { state: 'no-model', version: '0.13.0', installed: 1, ask: [], matching: [] };
    getOllamaCatalog.mockImplementation(async () => usable);
    click(byTestId('ai-ollama-check'));
    for (let i = 0; i < 2; i++) await settle();
    expect(getOllamaCatalog).toHaveBeenLastCalledWith(true);
    expect(byTestId('probe').textContent).toBe('no-model');
    expect(byTestId('ai-ollama-status-text').textContent).toBe('Running · no installed model can answer Ask');
  });

  it('ollama too old says it needs an update, with Get Ollama and Check again', async () => {
    stubBrief({ backend: 'ollama', ollama: { ...NOT_RUNNING, state: 'too-old', version: '0.5.1' } });
    await mountSection();
    expect(byTestId('ai-ollama-status-text').textContent).toBe('Ollama needs an update');
    expect(byTestId('ai-ollama-get').textContent).toBe('Get Ollama');
    expect(byTestId('ai-ollama-check').textContent).toBe('Check again');
    expect(container.textContent).not.toContain('no installed model');
    expect((byTestId('ai-matching-model') as HTMLSelectElement).disabled).toBe(true);
    // Running Ollama does not help: it needs an update (final review finding 7).
    expect(byTestId('ai-priority-matching-disclosure').textContent).toBe('Matching waits until Ollama is updated.');
  });

  it('ollama with only embedding models says no installed model can answer Ask', async () => {
    stubBrief({
      backend: 'ollama',
      ollama: { state: 'no-model', version: '0.13.0', installed: 1, ask: [], matching: [] },
    });
    await mountSection();
    expect(byTestId('ai-ollama-status-text').textContent).toBe('Running · no installed model can answer Ask');
    expect(missingTestId('ai-ollama-get')).toBe(true);
    expect(optionTexts('ai-ask-ollama-model')).toEqual(['No installed model']);
  });

  it('unlisted openrouter matching model stays selected with its kind', async () => {
    const { set } = stubBrief({
      settings: {
        matchingModels: {
          ...DEFAULT_LLM_SETTINGS.matchingModels,
          openrouter: { id: 'example/retired-chat', kind: 'chat' },
        },
      },
    });
    await mountSection();
    const matching = byTestId('ai-matching-model') as HTMLSelectElement;
    expect(matching.value).toBe('chat:example/retired-chat');
    expect(optionTexts('ai-matching-model')).toContain('example/retired-chat (not listed)');
    choose(byTestId('ai-shortlist-model') as HTMLSelectElement, 'amazon/rerank-v1');
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenLastCalledWith({ shortlistModel: 'amazon/rerank-v1' });
    expect((byTestId('ai-matching-model') as HTMLSelectElement).value).toBe('chat:example/retired-chat');
  });

  it('only explicit activation saves ask.backend and leaves consent unchanged', async () => {
    const { set } = stubBrief({ keys: { openai: 'saved' }, settings: { priorityMatchingConsent: true } });
    await mountSection();
    expect((byTestId('ai-priority-consent') as HTMLInputElement).checked).toBe(true);
    click(byTestId('ai-ask-backend-openai'));
    await settle();
    expect(set).not.toHaveBeenCalled();
    expect(byTestId('active-ai-provider').textContent).toContain('OpenRouter');
    click(byTestId('ai-activate-vendor'));
    await settle();
    expect(byTestId('active-ai-provider').textContent).toContain('OpenAI');
    await settle();
    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith({ ask: { backend: 'openai' } });
    expect(byTestId('ai-ask-backend-openai').getAttribute('aria-pressed')).toBe('true');
    expect((byTestId('ai-priority-consent') as HTMLInputElement).checked).toBe(true);
    expect(byTestId('ai-priority-matching-disclosure').textContent).toContain('to OpenAI in the background');
    expect(byTestId('ai-priority-consent').getAttribute('aria-describedby')).toBe('ai-priority-matching-disclosure');
    // Clicking the selected vendor saves nothing.
    click(byTestId('ai-ask-backend-openai'));
    await settle();
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('keeps the active vendor when activation fails and lets the user retry', async () => {
    const { set } = stubBrief();
    await mountSection();
    set.mockRejectedValueOnce(new Error('Cannot save preferences'));
    click(byTestId('ai-ask-backend-openai'));
    expect(byTestId('ai-ask-key-needed').textContent).toContain('OpenAI');
    click(byTestId('ai-activate-vendor'));
    await settle();
    expect(byTestId('active-ai-provider').textContent).toContain('OpenRouter');
    expect(byTestId('ai-activate-vendor').hasAttribute('disabled')).toBe(false);
    click(byTestId('ai-activate-vendor'));
    await settle();
    expect(byTestId('active-ai-provider').textContent).toContain('OpenAI');
  });

  it('unknown saved vendor shows OpenRouter selected with an unavailable note', async () => {
    stubBrief({ ask: { unavailableBackend: 'codex' } });
    await mountSection();
    expect(byTestId('ai-ask-backend-openrouter').getAttribute('aria-pressed')).toBe('true');
    const note = byTestId('ai-ask-backend-unavailable').textContent ?? '';
    expect(note).toContain('codex');
    expect(note).toContain('OpenRouter');
    expect(note).not.toContain('Claude');
    expect(note).not.toMatch(/Not available/);
  });

  it('a cloud vendor without a Settings-saved key says what matching needs', async () => {
    stubBrief({ backend: 'llmapi', key: 'environment', settings: { priorityMatchingConsent: true } });
    await mountSection();
    expect(byTestId('ai-priority-needs-key').textContent).toContain('LLM API key');
    expect((byTestId('ai-priority-history-switch') as HTMLInputElement).disabled).toBe(true);
  });

  it('lets the person allow background matching separately from the switch', async () => {
    const { set } = stubBrief({ settings: { priorityMatchingConsent: false } });
    await mountSection();
    expect((byTestId('ai-priority-consent') as HTMLInputElement).checked).toBe(false);
    expect(byTestId('ai-priority-paused').textContent).toContain('Allow background matching');
    expect((byTestId('ai-priority-history-switch') as HTMLInputElement).disabled).toBe(true);
    click(byTestId('ai-priority-consent'));
    click(byTestId('ai-provider-save'));
    await settle();
    expect(set).toHaveBeenLastCalledWith({ priorityMatchingConsent: true });
    expect((byTestId('ai-priority-consent') as HTMLInputElement).checked).toBe(true);
    expect((byTestId('ai-priority-history-switch') as HTMLInputElement).disabled).toBe(false);
    expect(byTestId('ai-priority-history-disclosure').textContent).toContain('OpenRouter');
  });

  it('names the vendor that refused its saved key', async () => {
    stubBrief({ backend: 'openai' });
    Object.assign(brief(), {
      getPriorityMatchingStatus: vi.fn(async () => ({ state: 'key-refused', provider: 'openai' })),
    });
    await mountSection();
    expect(byTestId('ai-priority-matching-key-refused').textContent).toBe('OpenAI refused the OpenAI key.');
  });

  it('setup shows only the vendor part', async () => {
    stubBrief({ backend: 'ollama' });
    await mountSection({ section: 'setup' });
    expect(byTestId('ai-ollama-status-text').textContent).toBe('Running · 6 models installed');
    expect(missingTestId('ai-ask-section')).toBe(true);
    expect(missingTestId('ai-priority-entry')).toBe(true);
  });

  it('shows Teams context and sent replies as independent default-off choices', async () => {
    stubBrief({ backend: 'anthropic', settings: { priorityMatchingConsent: true } });
    await mountSection();
    const history = byTestId('ai-priority-teams-history-switch') as HTMLInputElement;
    const sent = byTestId('ai-priority-teams-sent-switch') as HTMLInputElement;
    expect(history.checked).toBe(false);
    expect(sent.checked).toBe(false);
    expect(sent.disabled).toBe(true);
    expect(byTestId('ai-priority-teams-history-disclosure').textContent).toContain('168 hours');
    click(history);
    await settle();
    expect((byTestId('ai-priority-teams-history-switch') as HTMLInputElement).checked).toBe(true);
    expect((byTestId('ai-priority-teams-sent-switch') as HTMLInputElement).disabled).toBe(false);
  });

  it('scrolls the matching section into view when asked to', async () => {
    stubBrief();
    const scroll = vi.fn();
    const old = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      await mountSection({ focus: 'matching' });
      expect(scroll).toHaveBeenCalledWith({ block: 'start' });
    } finally {
      Element.prototype.scrollIntoView = old;
    }
  });
});
it('submits changed groups once and disables Save after revert and confirmation', async () => {
  const { saveProviderSettings } = stubBrief({ backend: 'anthropic', settings: { priorityMatchingConsent: true } });
  await mountSection();
  const save = byTestId('ai-provider-save') as HTMLButtonElement;
  expect(container.querySelectorAll('form')).toHaveLength(1);
  expect(save.disabled).toBe(true);
  click(byTestId('ai-priority-history-switch'));
  expect(save.disabled).toBe(false);
  click(byTestId('ai-priority-history-switch'));
  expect(save.disabled).toBe(true);
  click(byTestId('ai-priority-teams-history-switch'));
  click(byTestId('ai-priority-teams-sent-switch'));
  click(byTestId('ai-priority-history-switch'));
  expect(saveProviderSettings).not.toHaveBeenCalled();
  click(save);
  expect(save.disabled).toBe(true);
  click(save);
  await settle();
  expect(saveProviderSettings).toHaveBeenCalledTimes(1);
  expect(saveProviderSettings).toHaveBeenCalledWith(
    expect.objectContaining({
      history: { historyEnabled: false, teamsHistoryEnabled: true, teamsIncludeSentReplies: true },
    }),
  );
  expect(save.disabled).toBe(true);
});
it('keeps non-secret changes after a partial save and retries without the submitted key', async () => {
  const { saveProviderSettings } = stubBrief({
    backend: 'anthropic',
    key: 'missing',
    ask: { systemPrompt: 'Saved instructions' },
  });
  saveProviderSettings.mockResolvedValueOnce({ saved: ['key'], error: 'llm' });
  await mountSection();
  typeInto(byTestId('ai-ask-key-input') as HTMLInputElement, 'fixture-only-key');
  click(byTestId('ai-ask-prompt-reset'));
  const save = byTestId('ai-provider-save') as HTMLButtonElement;
  expect(saveProviderSettings).not.toHaveBeenCalled();
  click(save);
  await settle();
  expect(document.activeElement?.textContent).toContain('Saved key');
  expect((byTestId('ai-ask-key-input') as HTMLInputElement).value).toBe('');
  expect(save.disabled).toBe(false);
  click(save);
  await settle();
  expect(saveProviderSettings.mock.calls[1]?.[0]).not.toHaveProperty('credential');
  expect(saveProviderSettings.mock.calls[1]?.[0].llm?.ask?.systemPrompt).toBe(DEFAULT_ASK_SYSTEM_PROMPT);
  expect(save.disabled).toBe(true);
});
it('retains the draft on stale settings and prevents a second overwrite', async () => {
  const { saveProviderSettings } = stubBrief({ backend: 'anthropic', settings: { priorityMatchingConsent: false } });
  saveProviderSettings.mockResolvedValueOnce({ saved: [], error: 'stale' });
  await mountSection();
  click(byTestId('ai-priority-consent'));
  click(byTestId('ai-provider-save'));
  await settle();
  expect(document.activeElement?.textContent).toContain('Settings changed');
  expect((byTestId('ai-priority-consent') as HTMLInputElement).checked).toBe(true);
  expect((byTestId('ai-provider-save') as HTMLButtonElement).disabled).toBe(true);
});
