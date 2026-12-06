// @vitest-environment jsdom
/**
 * Settings → AI (D74, D75), driven in jsdom.
 *
 * The section owns the IPC, so the test stubs brief() and asserts on what
 * a save SENDS: one feature at a time, never the whole block.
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
  LOCAL_STATUS_LABEL,
  LocalModelPanel,
  localModelText,
  PriorityMatchingSwitch,
} from './AiSettingsSection.js';
import { BONSAI_MODEL, type LocalAskModelStatus, type LocalAskState } from '../../../shared/web/localAskModels.js';
import type {
  AskBackendId,
  AskBackendReadiness,
  AskKeyStatus,
  AskModelList,
  KeyedAskBackendId,
  LlmapiModelList,
} from '../../../shared/web/askBackends.js';
import type { DecisionProviderId } from '../../../shared/web/decisionProviders.js';
import { DEFAULT_ASK_SYSTEM_PROMPT } from '../../../shared/web/askPrompt.js';
import {
  DEFAULT_LLM_SETTINGS,
  DEFAULT_LLMAPI_EFFORT,
  DEFAULT_LLMAPI_MODEL,
  type LlmSettings,
  type LlmSettingsPatch,
} from '../../../shared/web/types.js';
import type { PriorityMatchingStatus } from '../../../shared/web/types/priorities.js';
import { brief, setBriefForTests } from '../lib/brief.js';
import { resetAskReadinessForTests } from '../lib/useAskReadiness.js';
import { priorityKeyRefusedText } from './priorities/priorityMatchingText.js';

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

/** A local model status: Brief-managed unless `managed` says otherwise. */
const local = (state: LocalAskState, extra: Partial<LocalAskModelStatus> = {}): LocalAskModelStatus => ({
  state,
  managed: true,
  progress: null,
  foundPath: null,
  error: null,
  ...extra,
});

function stubBrief(
  settings: Pick<LlmSettings, 'ask'> & Partial<LlmSettings>,
  localStatus: LocalAskModelStatus = local('ready'),
  list: LlmapiModelList = LIST,
): {
  get: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
  probe: ReturnType<typeof vi.fn>;
  models: ReturnType<typeof vi.fn>;
} {
  let stored: LlmSettings = {
    priorityMatching: true,
    decisionModels: DEFAULT_LLM_SETTINGS.decisionModels,
    ...settings,
  };
  const get = vi.fn(async () => stored);
  const set = vi.fn(async (patch: LlmSettingsPatch) => {
    stored = {
      ask: {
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
      decisionModels: { ...stored.decisionModels, ...(patch.decisionModels ?? {}) },
    };
    return stored;
  });
  const probe = vi.fn(async () => localStatus);
  const models = vi.fn(async () => list);
  setBriefForTests({
    getLlmSettings: get,
    setLlmSettings: set,
    getLocalAskStatus: probe,
    getLlmapiModels: models,
  });
  return { get, set, probe, models };
}

/** Let the stubbed IPC promises settle inside act(). */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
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

it('associates all six AI field labels and key feedback with their native controls', () => {
  const key = h(AskKeyField, {
    backend: 'anthropic',
    status: 'missing',
    disabled: false,
    error: 'Key rejected',
    onSave: vi.fn(),
    onRemove: vi.fn(),
  });
  mount(key);
  const keyInput = byTestId('ai-ask-key-input') as HTMLInputElement;
  expect(keyInput.labels?.[0]?.textContent).toBe('Anthropic key');
  expect(keyInput.getAttribute('aria-describedby')?.split(/\s+/)).toContain(byTestId('ai-ask-key-error').id);

  mount(
    h(AskBackendEntry, {
      ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'llmapi' },
      disabled: false,
      localStatus: null,
      llmapiModels: LIST,
      onBackend: vi.fn(),
      onModel: vi.fn(),
      onEffort: vi.fn(),
    }),
  );
  expect((byTestId('ai-ask-backend') as HTMLSelectElement).labels?.[0]?.textContent).toBe('Provider');
  expect((byTestId('ai-ask-backend') as HTMLSelectElement).getAttribute('aria-describedby')?.split(/\s+/)).toContain(
    byTestId('ai-ask-backend-hint').id,
  );
  expect((byTestId('ai-ask-llmapi-model') as HTMLSelectElement).labels?.[0]?.textContent).toBe('Ask model');
  expect((byTestId('ai-ask-llmapi-effort') as HTMLSelectElement).labels?.[0]?.textContent).toBe('Reasoning effort');
  mount(
    h(AskBackendEntry, {
      ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'llmapi' },
      disabled: false,
      localStatus: null,
      llmapiModels: null,
      onBackend: vi.fn(),
      onModel: vi.fn(),
      onEffort: vi.fn(),
    }),
  );
  expect(
    (byTestId('ai-ask-llmapi-model') as HTMLSelectElement).getAttribute('aria-describedby')?.split(/\s+/),
  ).toContain(byTestId('ai-ask-llmapi-list').id);
  mount(
    h(AskBackendEntry, {
      ask: DEFAULT_LLM_SETTINGS.ask,
      disabled: false,
      localStatus: null,
      llmapiModels: null,
      onBackend: vi.fn(),
      onModel: vi.fn(),
      onEffort: vi.fn(),
    }),
  );
  expect((byTestId('ai-ask-model') as HTMLInputElement).labels?.[0]?.textContent).toBe('Ask model');
  mount(h(AskPromptField, { value: 'Draft', disabled: false, onChange: vi.fn(), onReset: vi.fn() }));
  expect((byTestId('ai-ask-prompt') as HTMLTextAreaElement).labels?.[0]?.textContent).toBe('Ask instructions');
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

// Value: protects=REV-24 in Settings and ask-backends "Cloud keys are saved in Settings" (self-contained-mac-install
// 3.4): each cloud backend says where its key comes from and no hint promises a local fallback; fails_when=Settings
// shows a key value, omits a status, or still says to edit .env and restart; seam=AskBackendEntry readiness prop
describe('AskBackendEntry key status (complete-uat-ws06-ask-sessions D5, self-contained-mac-install D3)', () => {
  const readinessOf = (anthropic: AskKeyStatus, llmapi: AskKeyStatus = 'missing'): AskBackendReadiness => ({
    anthropic: anthropic === 'saved' || anthropic === 'environment',
    llmapi: llmapi === 'saved' || llmapi === 'environment',
    openrouter: false,
    openai: false,
    keyStatus: { anthropic, llmapi, openrouter: 'missing', openai: 'missing' },
  });
  const entry = (backend: 'anthropic' | 'llmapi' | 'llamacpp', readiness: AskBackendReadiness) =>
    h(AskBackendEntry, {
      ask: { ...DEFAULT_LLM_SETTINGS.ask, backend },
      disabled: false,
      localStatus: null,
      llmapiModels: null,
      readiness,
      onBackend: () => undefined,
      onModel: () => undefined,
      onEffort: () => undefined,
    });
  it('shows each of the four key statuses beside the selected backend, and what a missing key means', () => {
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
      expect(container.querySelector('[data-testid="ai-ask-key-needed"]') !== null).toBe(needed);
    }
    mount(entry('llmapi', readinessOf('saved', 'missing')));
    expect(byTestId('ai-ask-key-status').textContent).toBe('No key');
    expect(byTestId('ai-ask-key-needed').textContent).toBe("Ask and matching can't run until a key is saved.");
    mount(entry('llamacpp', readinessOf('missing', 'missing')));
    expect(container.querySelector('[data-testid="ai-ask-key-status"]')).toBeNull();
    expect(container.querySelector('[data-testid="ai-ask-key-input"]')).toBeNull();
  });
  it('hints no longer promise a local fallback or a restart', () => {
    for (const backend of ['anthropic', 'llmapi'] as const) {
      mount(entry(backend, readinessOf('missing', 'missing')));
      expect(byTestId('ai-ask-backend-hint').textContent).not.toMatch(/without it|on this computer and says so/);
      expect(container.textContent).not.toMatch(/restart Brief|\.env/);
    }
  });
  it('no key value is rendered', () => {
    mount(entry('anthropic', readinessOf('saved', 'saved')));
    expect(container.textContent).not.toMatch(/sk-|ANTHROPIC_API_KEY=/);
  });
});

// Value: protects=ask-backends "Save a key" / "Remove a key" (self-contained-mac-install 3.4): Settings saves, replaces
// and removes a key through main, shows the new status without a restart, shows each refusal's reason, and the key's
// characters never stay in the window; fails_when=the key lingers in the DOM, a rejection is swallowed, or the status
// waits for a relaunch; seam=AiSettingsSection over a stubbed brief()
describe('AiSettingsSection cloud keys', () => {
  const KEY = 'sk-ant-api03-typed-in-settings-0123456789';
  function stubKeys(initial: Record<'anthropic' | 'llmapi', AskKeyStatus>, save?: () => Promise<never>) {
    let status = { openrouter: 'missing' as AskKeyStatus, openai: 'missing' as AskKeyStatus, ...initial };
    const readiness = vi.fn(async () => ({
      anthropic: status.anthropic === 'saved' || status.anthropic === 'environment',
      llmapi: status.llmapi === 'saved' || status.llmapi === 'environment',
      openrouter: status.openrouter === 'saved' || status.openrouter === 'environment',
      openai: status.openai === 'saved' || status.openai === 'environment',
      keyStatus: { ...status },
    }));
    const saveAskKey = vi.fn(
      save ??
        (async ({ backend }: { backend: 'anthropic' | 'llmapi'; key: string }) => {
          status = { ...status, [backend]: 'saved' };
          return { ...status };
        }),
    );
    const removeAskKey = vi.fn(async ({ backend }: { backend: 'anthropic' | 'llmapi' }) => {
      status = { ...status, [backend]: 'missing' };
      return { ...status };
    });
    stubBrief(DEFAULT_LLM_SETTINGS);
    Object.assign(brief(), { getAskBackendReadiness: readiness, saveAskKey, removeAskKey });
    return { readiness, saveAskKey, removeAskKey };
  }
  const click = (id: string): void =>
    act(() => {
      byTestId(id).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

  it('saves a pasted key, clears the field, shows Key saved without a relaunch, and removes it', async () => {
    const { saveAskKey, removeAskKey } = stubKeys({ anthropic: 'missing', llmapi: 'missing' });
    mount(h(AiSettingsSection));
    await settle();
    await settle();
    expect(byTestId('ai-ask-key-status').textContent).toBe('No key');
    const input = byTestId('ai-ask-key-input') as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(byTestId('ai-ask-key-save').textContent).toBe('Save key');
    expect(byTestId('ai-ask-key-needed').textContent).toBe("Ask can't run until a key is saved.");
    expect(container.querySelector('[data-testid="ai-ask-key-remove"]')).toBeNull();
    typeInto(input, `  ${KEY}\n`);
    expect(document.body.innerHTML).not.toContain(KEY);
    click('ai-ask-key-save');
    await settle();
    await settle();
    // A password field drops the pasted line break; main trims the spaces (askKeys.test.ts).
    expect(saveAskKey).toHaveBeenCalledWith({ backend: 'anthropic', key: `  ${KEY}` });
    expect(input.value).toBe('');
    expect(byTestId('ai-ask-key-status').textContent).toBe('Key saved');
    // Saved: the status with Replace and Remove, and no field until Replace.
    expect(byTestId('ai-ask-key-replace').textContent).toBe('Replace');
    expect(container.querySelector('[data-testid="ai-ask-key-input"]')).toBeNull();
    expect(document.body.innerHTML).not.toContain(KEY);
    click('ai-ask-key-remove');
    await settle();
    await settle();
    expect(removeAskKey).toHaveBeenCalledWith({ backend: 'anthropic' });
    expect(byTestId('ai-ask-key-status').textContent).toBe('No key');
  });

  it('shows why main refused an empty key', async () => {
    stubKeys({ anthropic: 'missing', llmapi: 'missing' }, async () => {
      throw new Error("Error invoking remote method 'brief:saveAskKey': AskKeyRejected: ask-key-rejected-empty");
    });
    mount(h(AiSettingsSection));
    await settle();
    await settle();
    typeInto(byTestId('ai-ask-key-input') as HTMLInputElement, '   ');
    click('ai-ask-key-save');
    await settle();
    expect(byTestId('ai-ask-key-error').textContent).toBe(KEY_REJECTION_TEXT.empty);
    expect(byTestId('ai-ask-key-status').textContent).toBe('No key');
  });

  it('shows why main refused when this Mac cannot encrypt, and nothing of the key remains', async () => {
    stubKeys({ anthropic: 'environment', llmapi: 'missing' }, async () => {
      throw new Error(
        "Error invoking remote method 'brief:saveAskKey': AskKeyRejected: ask-key-rejected-encryption-unavailable",
      );
    });
    mount(h(AiSettingsSection));
    await settle();
    await settle();
    expect(byTestId('ai-ask-key-status').textContent).toBe("Using the key from Brief's environment");
    const input = byTestId('ai-ask-key-input') as HTMLInputElement;
    typeInto(input, KEY);
    click('ai-ask-key-save');
    await settle();
    expect(byTestId('ai-ask-key-error').textContent).toBe(KEY_REJECTION_TEXT['encryption-unavailable']);
    expect(input.value).toBe('');
    expect(document.body.innerHTML).not.toContain(KEY);
  });
});

describe('AskBackendEntry', () => {
  it("shows the stored backend and that backend's default as the model placeholder", () => {
    mount(
      h(AskBackendEntry, {
        ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'llamacpp' },
        disabled: false,
        localStatus: local('not-running', { managed: false }),
        llmapiModels: null,
        onBackend: () => undefined,
        onModel: () => undefined,
        onEffort: () => undefined,
      }),
    );
    expect((byTestId('ai-ask-backend') as HTMLSelectElement).value).toBe('llamacpp');
    expect((byTestId('ai-ask-model') as HTMLInputElement).placeholder).toBe(DEFAULT_MODEL_LABEL.llamacpp);
    expect(byTestId('ai-ask-local-status').textContent).toBe(LOCAL_STATUS_LABEL['not-running']);
    expect(byTestId('ai-ask-local-status').textContent).toContain('on this computer');
  });

  it('says when llama-server is still loading the model', () => {
    mount(
      h(AskBackendEntry, {
        ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'llamacpp' },
        disabled: false,
        localStatus: local('loading', { managed: false }),
        llmapiModels: null,
        onBackend: () => undefined,
        onModel: () => undefined,
        onEffort: () => undefined,
      }),
    );
    expect(byTestId('ai-ask-local-status').dataset.status).toBe('loading');
    expect(byTestId('ai-ask-local-status').textContent).toBe(LOCAL_STATUS_LABEL.loading);
  });

  it('notes a saved backend this version does not know', () => {
    mount(
      h(AskBackendEntry, {
        ask: { ...DEFAULT_LLM_SETTINGS.ask, unavailableBackend: 'codex' },
        disabled: false,
        localStatus: null,
        llmapiModels: null,
        onBackend: () => undefined,
        onModel: () => undefined,
        onEffort: () => undefined,
      }),
    );
    expect(byTestId('ai-ask-backend-unavailable').textContent).toContain('codex');
    expect(document.querySelector('[data-testid="ai-ask-local-status"]')).toBeNull();
  });

  it('says personal records go to Anthropic when Claude is chosen', () => {
    mount(
      h(AskBackendEntry, {
        ask: DEFAULT_LLM_SETTINGS.ask,
        disabled: false,
        localStatus: null,
        llmapiModels: null,
        onBackend: () => undefined,
        onModel: () => undefined,
        onEffort: () => undefined,
      }),
    );
    expect(byTestId('ai-entry-ask').textContent).toContain('personal ones included');
  });
});

it('keeps a saved OpenRouter model visible when the public catalog no longer lists it', () => {
  mount(
    h(AskBackendEntry, {
      ask: {
        ...DEFAULT_LLM_SETTINGS.ask,
        backend: 'openrouter',
        models: { ...DEFAULT_LLM_SETTINGS.ask.models, openrouter: 'example/previous-model' },
      },
      disabled: false,
      localStatus: null,
      llmapiModels: null,
      openRouterModels: {
        status: 'ok',
        models: [{ id: 'example/current-model', name: 'Current Model', family: 'example', deprecated: false }],
      },
      onBackend: () => undefined,
      onModel: () => undefined,
      onEffort: () => undefined,
    }),
  );
  const select = byTestId('ai-ask-openrouter-model') as HTMLSelectElement;
  expect(select.value).toBe('example/previous-model');
  expect([...select.options].map((option) => option.textContent)).toEqual([
    'z-ai/glm-5.3 (default)',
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
  const optionTexts = () =>
    [...(byTestId('ai-ask-llmapi-model') as HTMLSelectElement).options].map((o) => o.textContent);

  it('offers the default first, then the gateway models grouped by family, and names llmapi.ai and its upstreams', () => {
    mount(
      h(AskBackendEntry, {
        ask: llmapi(null),
        disabled: false,
        localStatus: null,
        llmapiModels: LIST,
        onBackend: () => undefined,
        onModel: () => undefined,
        onEffort: () => undefined,
      }),
    );
    expect(optionTexts()).toEqual([
      DEFAULT_MODEL_LABEL.llmapi,
      'Gemini 3.8 Flash · gemini-3.8-flash',
      'GPT-5.2 Codex · gpt-5.2-codex (deprecated)',
      'GPT-6 Sol · gpt-6-sol',
    ]);
    expect(DEFAULT_MODEL_LABEL.llmapi).toBe(`${DEFAULT_LLMAPI_MODEL} (default)`);
    expect([...container.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['gemini-flash', 'openai']);
    expect((byTestId('ai-ask-llmapi-model') as HTMLSelectElement).value).toBe('');
    expect(document.querySelector('[data-testid="ai-ask-model"]')).toBeNull();
    const hint = byTestId('ai-ask-backend-hint').textContent ?? '';
    expect(hint).toContain("are sent to llmapi.ai and the model's provider.");
    expect(hint).toContain('Ask and Inbox priority matching both use this provider.');
  });

  it('keeps a saved model the list no longer has, marked as not listed', () => {
    mount(
      h(AskBackendEntry, {
        ask: llmapi('old-model'),
        disabled: false,
        localStatus: null,
        llmapiModels: LIST,
        onBackend: () => undefined,
        onModel: () => undefined,
        onEffort: () => undefined,
      }),
    );
    expect((byTestId('ai-ask-llmapi-model') as HTMLSelectElement).value).toBe('old-model');
    expect(optionTexts()).toContain('old-model (not listed)');
    expect(optionTexts()).toContain('GPT-6 Sol · gpt-6-sol');
  });

  it('says the list is unavailable and still offers the saved model and the default', () => {
    mount(
      h(AskBackendEntry, {
        ask: llmapi('gpt-6-sol'),
        disabled: false,
        localStatus: null,
        llmapiModels: { status: 'unavailable' },
        onBackend: () => undefined,
        onModel: () => undefined,
        onEffort: () => undefined,
      }),
    );
    expect(optionTexts()).toEqual([DEFAULT_MODEL_LABEL.llmapi, 'gpt-6-sol']);
    expect((byTestId('ai-ask-llmapi-model') as HTMLSelectElement).value).toBe('gpt-6-sol');
    expect(byTestId('ai-ask-llmapi-list').textContent).toBe(LLMAPI_LIST_UNAVAILABLE);
  });

  it('says the list is loading until main answers', () => {
    mount(
      h(AskBackendEntry, {
        ask: llmapi(null),
        disabled: false,
        localStatus: null,
        llmapiModels: null,
        onBackend: () => undefined,
        onModel: () => undefined,
        onEffort: () => undefined,
      }),
    );
    expect(byTestId('ai-ask-llmapi-list').textContent).toBe(LLMAPI_LIST_LOADING);
  });

  it('saves a picked model into the LLM API slot, and the default as null', async () => {
    const { set, models, probe } = stubBrief({ ask: llmapi(null) });
    mount(h(AiSettingsSection));
    await settle();
    expect(models).toHaveBeenCalledTimes(1);
    expect(probe).not.toHaveBeenCalled();
    const select = byTestId('ai-ask-llmapi-model') as HTMLSelectElement;
    act(() => {
      select.value = 'gpt-6-sol';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(set).toHaveBeenLastCalledWith({ ask: { models: { llmapi: 'gpt-6-sol' } } });
    act(() => {
      select.value = '';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(set).toHaveBeenLastCalledWith({ ask: { models: { llmapi: null } } });
  });

  it('asks llmapi.ai for nothing while Claude or Bonsai is selected, and reads a failed request as unavailable', async () => {
    const { models } = stubBrief(DEFAULT_LLM_SETTINGS);
    mount(h(AiSettingsSection));
    await settle();
    expect(models).not.toHaveBeenCalled();
    const select = byTestId('ai-ask-backend') as HTMLSelectElement;
    models.mockImplementationOnce(async () => {
      throw new Error('ipc down');
    });
    act(() => {
      select.value = 'llmapi';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    await settle();
    expect(models).toHaveBeenCalledTimes(1);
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
  const options = () => [...(byTestId('ai-ask-llmapi-effort') as HTMLSelectElement).options].map((o) => o.textContent);
  // The shipped default model, by default or by name, shows its shipped effort as the default.
  const defaultFor = (id: string) =>
    id === DEFAULT_LLMAPI_MODEL && DEFAULT_LLMAPI_EFFORT !== null
      ? `${DEFAULT_LLMAPI_EFFORT} (default)`
      : 'Model default';
  const entry = (a: LlmSettings['ask'], list: LlmapiModelList | null) =>
    h(AskBackendEntry, {
      ask: a,
      disabled: false,
      localStatus: null,
      llmapiModels: list,
      onBackend: () => undefined,
      onModel: () => undefined,
      onEffort: () => undefined,
    });

  it("offers the model's default and exactly the levels the gateway lists for the chosen model", () => {
    mount(entry(ask('gpt-6-sol', null), LIST));
    expect(options()).toEqual([defaultFor('gpt-6-sol'), 'none', 'low', 'medium', 'high', 'xhigh']);
    mount(entry(ask(null, null), LIST));
    // The default model with no saved effort: its shipped effort (or the model's own default), then the levels the list gives it.
    const defaultLevels =
      LIST.status === 'ok' ? (LIST.models.find((m) => m.id === DEFAULT_LLMAPI_MODEL)?.reasoningLevels ?? []) : [];
    mount(
      entry(ask(null, null), {
        status: 'ok',
        models: [
          ...(LIST.status === 'ok' ? LIST.models.filter((m) => m.id !== DEFAULT_LLMAPI_MODEL) : []),
          {
            id: DEFAULT_LLMAPI_MODEL,
            name: 'Default',
            family: 'x',
            deprecated: false,
            reasoningLevels: defaultLevels.length ? defaultLevels : ['low', 'high'],
          },
        ],
      }),
    );
    expect(options()).toEqual([
      DEFAULT_LLMAPI_EFFORT === null ? 'Model default' : `${DEFAULT_LLMAPI_EFFORT} (default)`,
      ...(defaultLevels.length ? defaultLevels : ['low', 'high']),
    ]);
  });

  it('is hidden for a model that lists no level, or while the list is loading, with nothing saved', () => {
    mount(entry(ask('gpt-5.2-codex', null), LIST));
    expect(container.querySelector('[data-testid="ai-ask-llmapi-effort"]')).toBeNull();
    mount(entry(ask('gpt-6-sol', null), null));
    expect(container.querySelector('[data-testid="ai-ask-llmapi-effort"]')).toBeNull();
  });

  it('keeps a saved level visible when the model no longer lists it or the list is unavailable', () => {
    mount(entry(ask('gpt-5.2-codex', 'low'), LIST));
    expect(options()).toEqual(['Model default', 'low (not listed)']);
    expect((byTestId('ai-ask-llmapi-effort') as HTMLSelectElement).value).toBe('low');
    mount(entry(ask('gpt-6-sol', 'none'), { status: 'unavailable' }));
    expect(options()).toEqual([defaultFor('gpt-6-sol'), 'none']);
  });

  it('saves a picked effort alone, and a new model clears it', async () => {
    const { set } = stubBrief({ ask: ask('gpt-6-sol', null) });
    mount(h(AiSettingsSection));
    await settle();
    const effort = byTestId('ai-ask-llmapi-effort') as HTMLSelectElement;
    act(() => {
      effort.value = 'none';
      effort.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(set).toHaveBeenLastCalledWith({ ask: { efforts: { llmapi: 'none' } } });
    expect((byTestId('ai-ask-llmapi-effort') as HTMLSelectElement).value).toBe('none');
    const model = byTestId('ai-ask-llmapi-model') as HTMLSelectElement;
    act(() => {
      model.value = 'gemini-3.8-flash';
      model.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect((byTestId('ai-ask-llmapi-effort') as HTMLSelectElement).value).toBe('');
  });

  it('names the context each question carries in both cloud disclosures', () => {
    mount(entry(ask(null, null), LIST));
    expect(byTestId('ai-ask-backend-hint').textContent).toContain('account names, record counts');
    mount(
      h(AskBackendEntry, {
        ask: DEFAULT_LLM_SETTINGS.ask,
        disabled: false,
        localStatus: null,
        llmapiModels: null,
        onBackend: () => undefined,
        onModel: () => undefined,
        onEffort: () => undefined,
      }),
    );
    expect(byTestId('ai-ask-backend-hint').textContent).toContain('account names, record counts');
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
    mount(
      h(AskPromptField, {
        value: 'Cite everything.',
        disabled: false,
        onChange,
        onReset: () => undefined,
      }),
    );
    expect((byTestId('ai-ask-prompt-reset') as HTMLButtonElement).disabled).toBe(false);
    typeInto(byTestId('ai-ask-prompt') as HTMLTextAreaElement, 'Cite everything, briefly.');
    expect(onChange).toHaveBeenCalledWith('Cite everything, briefly.');
  });
});

describe('AiSettingsSection', () => {
  it('loads Ask settings with Claude selected by default and no question-filter or source settings', async () => {
    const { probe } = stubBrief(DEFAULT_LLM_SETTINGS);
    mount(h(AiSettingsSection));
    await settle();
    expect((byTestId('ai-ask-backend') as HTMLSelectElement).value).toBe('anthropic');
    expect(document.querySelector('[data-testid="ai-ask-sources"]')).toBeNull();
    expect(document.querySelector('[data-testid="query-filter-settings"]')).toBeNull();
    // Claude is selected: no llama-server status check.
    expect(probe).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="ai-briefs-paused"]')).toBeNull();
  });

  // Value: protects=BUG-014 (uat-20261023-16): the AI provider tab never promises the removed missing-key fallback;
  // fails_when=a text says answers fall back to this computer or to edit .env and restart; seam=AiSettingsSection text
  it('promises no missing-key fallback or restart (BUG-014)', async () => {
    stubBrief(DEFAULT_LLM_SETTINGS);
    mount(h(AiSettingsSection));
    await settle();
    expect(byTestId('ai-settings').textContent).not.toMatch(/fall back|restart|\.env/);
  });

  it('switches to Bonsai, patching only the backend, and shows the llama-server status', async () => {
    const { set, probe } = stubBrief(DEFAULT_LLM_SETTINGS, local('ready'));
    mount(h(AiSettingsSection));
    await settle();
    const select = byTestId('ai-ask-backend') as HTMLSelectElement;
    act(() => {
      select.value = 'llamacpp';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await settle();
    expect(set).toHaveBeenCalledWith({ ask: { backend: 'llamacpp' } });
    expect(set.mock.calls[0]![0]).not.toHaveProperty('briefs');
    expect(probe).toHaveBeenCalledTimes(1);
    expect(byTestId('ai-ask-local-status').dataset.status).toBe('ready');
  });

  it("saves a model into the selected backend's slot when the field loses focus", async () => {
    const { set } = stubBrief({ ...DEFAULT_LLM_SETTINGS, ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'llamacpp' } });
    mount(h(AiSettingsSection));
    await settle();
    const model = byTestId('ai-ask-model') as HTMLInputElement;
    typeInto(model, 'bonsai-ptq1');
    act(() => {
      model.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    await settle();
    expect(set).toHaveBeenCalledWith({ ask: { models: { llamacpp: 'bonsai-ptq1' } } });
  });

  it('sends the shipped prompt when Reset to default is clicked', async () => {
    const { set } = stubBrief({
      ask: { ...DEFAULT_LLM_SETTINGS.ask, systemPrompt: 'Cite everything.' },
    });
    mount(h(AiSettingsSection));
    await settle();
    act(() => {
      byTestId('ai-ask-prompt-reset').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(set).toHaveBeenCalledWith({ ask: { systemPrompt: DEFAULT_ASK_SYSTEM_PROMPT } });
  });

  it('shows the error when the settings cannot be read', async () => {
    setBriefForTests({
      getLlmSettings: vi.fn(async () => {
        throw new Error('prefs unreadable');
      }),
      setLlmSettings: vi.fn(),
    });
    mount(h(AiSettingsSection));
    await settle();
    expect(byTestId('ai-settings').textContent).toContain('prefs unreadable');
  });
});

// Value: protects=ask-backends "Brief manages the local model" and "Local server status" (self-contained-mac-install
// 5.3): every local model state says what is happening and offers only its own action, with the size, disk and memory
// named before any download; fails_when=a state is unlabelled, Download shows while a server answers, or an action is
// offered that the state cannot take; seam=LocalModelPanel (pure)
describe('LocalModelPanel', () => {
  const actions = () => ({ onDownload: vi.fn(), onCancel: vi.fn(), onUseFound: vi.fn(), onStart: vi.fn() });
  const buttons = (): string[] =>
    [...container.querySelectorAll('button')].map((b) => b.getAttribute('data-testid') ?? '').sort();
  const show = (status: LocalAskModelStatus, controls = actions()) => {
    mount(h(LocalModelPanel, { status, disabled: false, ...controls }));
    return controls;
  };

  it('labels every state, managed or not', () => {
    const states: LocalAskState[] = [
      'external',
      'not-downloaded',
      'downloading',
      'verifying',
      'verify-failed',
      'starting',
      'loading',
      'ready',
      'not-running',
    ];
    for (const state of states) {
      for (const managed of [true, false]) {
        const text = localModelText(local(state, { managed }));
        expect(text.length, `${state} managed=${managed}`).toBeGreaterThan(10);
      }
    }
    expect(localModelText(local('external', { managed: false }))).toMatch(/Brief didn't start it/);
    expect(localModelText(local('ready'))).toMatch(/Brief's local server/);
    expect(localModelText(local('not-running', { managed: false }))).toBe(LOCAL_STATUS_LABEL['not-running']);
  });

  it('not downloaded: names the model, its size, the disk it needs and the memory note, and offers Download only', () => {
    const controls = show(local('not-downloaded'));
    const panel = byTestId('ai-ask-local-status');
    expect(panel.dataset.status).toBe('not-downloaded');
    expect(panel.textContent).toContain(BONSAI_MODEL.name);
    expect(byTestId('ai-local-needs').textContent).toContain('7.2 GB');
    expect(byTestId('ai-local-memory').textContent).toMatch(/memory/);
    expect(buttons()).toEqual(['ai-local-download']);
    act(() => byTestId('ai-local-download').click());
    expect(controls.onDownload).toHaveBeenCalledTimes(1);
  });

  it('a kept partial download offers Resume and needs only the rest of the disk space', () => {
    show(local('not-downloaded', { progress: { done: 3_000_000_000, total: BONSAI_MODEL.bytes } }));
    expect(byTestId('ai-local-download').textContent).toBe('Resume download');
    expect(byTestId('ai-local-needs').textContent).toContain('4.2 GB');
  });

  it('a found file offers Use found file beside Download', () => {
    const controls = show(local('not-downloaded', { foundPath: '/Users/me/Models/Ternary-Bonsai-2-27B/x.gguf' }));
    expect(buttons()).toEqual(['ai-local-download', 'ai-local-use-found']);
    expect(byTestId('ai-ask-local-status').textContent).toContain('/Users/me/Models/Ternary-Bonsai-2-27B/x.gguf');
    act(() => byTestId('ai-local-use-found').click());
    expect(controls.onUseFound).toHaveBeenCalledTimes(1);
  });

  it('downloading shows progress and Cancel; verifying shows progress and no action', () => {
    const controls = show(local('downloading', { progress: { done: 1_800_000_000, total: BONSAI_MODEL.bytes } }));
    expect(byTestId('ai-local-progress').textContent).toContain('1.8 GB of 7.2 GB');
    expect(buttons()).toEqual(['ai-local-cancel']);
    act(() => byTestId('ai-local-cancel').click());
    expect(controls.onCancel).toHaveBeenCalledTimes(1);
    show(local('verifying', { progress: { done: 1, total: 2 } }));
    expect(byTestId('ai-local-progress').textContent).toContain('50%');
    expect(buttons()).toEqual([]);
  });

  it('a failed download or verification shows its error and Retry', () => {
    show(local('not-downloaded', { error: 'Not enough disk space to finish the download.' }));
    expect(byTestId('ai-local-error').textContent).toBe('Not enough disk space to finish the download.');
    expect(byTestId('ai-local-download').textContent).toBe('Retry');
    show(local('verify-failed', { error: "The downloaded file didn't match." }));
    expect(byTestId('ai-local-download').textContent).toBe('Retry');
    expect(byTestId('ai-local-error').textContent).toContain("didn't match");
  });

  it("Brief's own server: starting, loading and ready offer nothing; not running offers Start", () => {
    for (const state of ['starting', 'loading', 'ready'] as const) {
      show(local(state));
      expect(buttons(), state).toEqual([]);
      expect(byTestId('ai-ask-local-status').dataset.managed).toBe('true');
    }
    const controls = show(local('not-running', { error: "Brief's local server stopped unexpectedly." }));
    expect(buttons()).toEqual(['ai-local-start']);
    act(() => byTestId('ai-local-start').click());
    expect(controls.onStart).toHaveBeenCalledTimes(1);
  });

  it('a server Brief did not start offers no Download, Start or Cancel', () => {
    for (const state of ['external', 'loading', 'not-running'] as const) {
      show(local(state, { managed: false }));
      expect(buttons(), state).toEqual([]);
      expect(byTestId('ai-ask-local-status').dataset.managed).toBe('false');
    }
  });
});

describe('AiSettingsSection local model', () => {
  it('Download calls main once and the status is read again until the model is ready', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const statuses = [
        local('not-downloaded'),
        local('downloading', { progress: { done: 1, total: 2 } }),
        local('ready'),
      ];
      const probe = vi.fn(async () => (statuses.length > 1 ? statuses.shift()! : statuses[0]!));
      const download = vi.fn(async () => undefined);
      stubBrief({ ...DEFAULT_LLM_SETTINGS, ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'llamacpp' } });
      Object.assign(brief(), { getLocalAskStatus: probe, downloadLocalAskModel: download });
      mount(h(AiSettingsSection));
      await settle();
      expect(byTestId('ai-ask-local-status').dataset.status).toBe('not-downloaded');
      expect(download).not.toHaveBeenCalled();
      act(() => byTestId('ai-local-download').click());
      await settle();
      expect(download).toHaveBeenCalledTimes(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000);
      });
      expect(byTestId('ai-ask-local-status').dataset.status).toBe('ready');
    } finally {
      vi.useRealTimers();
    }
  });
});

// Value: protects=inbox-priorities "The decision model comes from the AI provider" and "Priority matching sends text
// only to the AI provider and only when it is on", ask-backends "One AI provider" (unify-ai-provider 7.1): one AI
// provider tab with the provider and its one key, the Ask section, then the Inbox priority matching section with the
// switch, the provider's decision models only, and the background disclosure; Anthropic and Bonsai show the switch
// disabled with the note; fails_when=a chat model is offered for decisions, a decision choice saves into another
// provider's slot, the switch is operable without a saved key of the provider or on a provider without decisions, or
// a destination is hidden; seam=AiSettingsSection, brief() stubbed
describe('AI provider section (unify-ai-provider 7.1)', () => {
  const DECISIONS: AskModelList = {
    status: 'ok',
    models: [
      { id: '~typesafe/jev-latest', name: 'Jev', family: 'typesafe', deprecated: false },
      { id: 'google/gemini-decision-1', name: 'Gemini Decision 1', family: 'google', deprecated: false },
    ],
  };
  interface ProviderStub {
    backend: AskBackendId;
    key?: AskKeyStatus;
    priorityMatching?: boolean;
    decisionModels?: Partial<LlmSettings['decisionModels']>;
    decisionList?: AskModelList;
    openAiList?: AskModelList;
  }
  function stubProvider({
    backend,
    key = 'saved',
    priorityMatching = true,
    decisionModels = {},
    decisionList = DECISIONS,
    openAiList = { status: 'unavailable' },
  }: ProviderStub) {
    const stub = stubBrief({
      ask: { ...DEFAULT_LLM_SETTINGS.ask, backend },
      priorityMatching,
      decisionModels: { ...DEFAULT_LLM_SETTINGS.decisionModels, ...decisionModels },
    });
    let status: Record<KeyedAskBackendId, AskKeyStatus> = {
      anthropic: 'missing',
      llmapi: 'missing',
      openrouter: 'missing',
      openai: 'missing',
      ...(backend === 'llamacpp' ? {} : { [backend]: key }),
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
    const getDecisionModels = vi.fn(async (_provider: DecisionProviderId) => decisionList);
    const getOpenAiModels = vi.fn(async () => openAiList);
    Object.assign(brief(), {
      getAskBackendReadiness: readiness,
      saveAskKey,
      removeAskKey,
      getDecisionModels,
      getOpenAiModels,
    });
    return { ...stub, saveAskKey, removeAskKey, getDecisionModels, getOpenAiModels };
  }
  async function mountSection(focus?: 'matching'): Promise<HTMLInputElement> {
    mount(h(AiSettingsSection, focus === undefined ? {} : { focus }));
    await settle();
    await settle();
    await settle();
    return byTestId('ai-priority-matching-switch') as HTMLInputElement;
  }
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

  it('orders the provider, its key, the Ask section and the Inbox priority matching section', async () => {
    stubProvider({ backend: 'openai' });
    await mountSection();
    const order = [
      'ai-ask-backend',
      'ai-ask-key',
      'ai-ask-section',
      'ai-ask-openai-model',
      'ai-ask-prompt',
      'ai-priority-entry',
      'ai-priority-matching-switch',
      'ai-decision-model',
    ].map(byTestId);
    for (let i = 1; i < order.length; i++)
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((byTestId('ai-ask-backend') as HTMLSelectElement).labels?.[0]?.textContent).toBe('Provider');
    expect(byTestId('ai-ask-section').querySelector('h3')?.textContent).toBe('Ask');
    expect(byTestId('ai-priority-entry').querySelector('h3')?.textContent).toBe('Inbox priority matching');
    expect(byTestId('ai-ask-backend-hint').textContent).toContain(
      'Ask and Inbox priority matching both use this provider. Records they read, personal ones included, are sent to OpenAI.',
    );
    // One key field on the page: the provider's.
    expect(container.querySelectorAll('[data-testid$="-key"]')).toHaveLength(1);
  });

  // Value: protects=the provider disclosure does not claim that matching uses a provider without decision models;
  // fails_when=every cloud provider gets the "both use" sentence; why_new=unify-ai-provider review finding D
  it('with Anthropic, says that only Ask uses the provider, and keeps the records and account disclosure', async () => {
    stubProvider({ backend: 'anthropic' });
    await mountSection();
    expect(byTestId('ai-ask-backend-hint').textContent).toBe(
      "Ask uses this provider. Records it reads, personal ones included, are sent to Anthropic. Each question carries your account names, record counts and today's date.",
    );
  });

  it.each(['anthropic', 'llamacpp'] as const)(
    'with %s, disables the switch, keeps the saved value, says why and asks for no decision model',
    async (backend) => {
      const { set, get, getDecisionModels } = stubProvider({ backend });
      const sw = await mountSection();
      const name = backend === 'anthropic' ? 'Anthropic' : 'Bonsai';
      expect(sw.disabled).toBe(true);
      expect(sw.checked).toBe(false);
      expect(byTestId('ai-priority-matching').dataset.state).toBe('unavailable');
      const note = byTestId('ai-priority-matching-unavailable');
      expect(note.textContent).toBe(
        `${name} has no decision models, so matching is off. Choose LLM API, OpenRouter or OpenAI to turn it on.`,
      );
      expect(sw.getAttribute('aria-describedby')?.split(/\s+/)).toContain(note.id);
      expect(container.querySelector('[data-testid="ai-decision-model"]')).toBeNull();
      expect(getDecisionModels).not.toHaveBeenCalled();
      click(sw);
      await settle();
      expect(set).not.toHaveBeenCalled();
      expect((await get()).priorityMatching).toBe(true);
    },
  );

  it('with OpenRouter, lists only the decision models main gives, the default first and once', async () => {
    const { getDecisionModels } = stubProvider({ backend: 'openrouter' });
    const sw = await mountSection();
    expect(getDecisionModels).toHaveBeenCalledWith('openrouter');
    expect(optionTexts('ai-decision-model')).toEqual([
      '~typesafe/jev-latest (default)',
      'Gemini Decision 1 · google/gemini-decision-1',
    ]);
    expect(optionTexts('ai-decision-model')).not.toContain('z-ai/glm-5.3');
    expect((byTestId('ai-decision-model') as HTMLSelectElement).labels?.[0]?.textContent).toBe('Decision model');
    expect(byTestId('ai-decision-model-help').textContent).toBe(
      'Only OpenRouter models that answer decisions are listed.',
    );
    expect(byTestId('ai-priority-matching-disclosure').textContent).toBe(
      "Sends each Inbox message's title, text and participants, and your priorities, to OpenRouter and the model's provider in the background.",
    );
    expect(sw.checked).toBe(true);
    expect(sw.disabled).toBe(false);
    // The accessible name states the data disclosure.
    expect(sw.getAttribute('aria-label')).toBe(
      "Match Inbox messages to my priorities. Sends each Inbox message's title, text and participants, and your priorities, to OpenRouter and the model's provider in the background.",
    );
  });

  it('saves a decision model choice into the provider slot alone, and the default as null', async () => {
    const { set } = stubProvider({ backend: 'openrouter' });
    await mountSection();
    choose(byTestId('ai-decision-model') as HTMLSelectElement, 'google/gemini-decision-1');
    await settle();
    expect(set).toHaveBeenLastCalledWith({ decisionModels: { openrouter: 'google/gemini-decision-1' } });
    expect((byTestId('ai-decision-model') as HTMLSelectElement).value).toBe('google/gemini-decision-1');
    choose(byTestId('ai-decision-model') as HTMLSelectElement, '');
    await settle();
    expect(set).toHaveBeenLastCalledWith({ decisionModels: { openrouter: null } });
  });

  it('keeps the saved decision model and says the list is unavailable when main cannot read it', async () => {
    stubProvider({
      backend: 'openrouter',
      decisionModels: { openrouter: 'google/gemini-decision-1' },
      decisionList: { status: 'unavailable' },
    });
    await mountSection();
    expect((byTestId('ai-decision-model') as HTMLSelectElement).value).toBe('google/gemini-decision-1');
    expect(optionTexts('ai-decision-model')).toEqual(['~typesafe/jev-latest (default)', 'google/gemini-decision-1']);
    expect(byTestId('ai-decision-model-list').textContent).toBe(
      "OpenRouter's decision model list is unavailable right now.",
    );
  });

  it('with OpenAI, shows its key field, its Ask models from main and no reasoning effort', async () => {
    const { getOpenAiModels, saveAskKey } = stubProvider({ backend: 'openai', key: 'missing' });
    const sw = await mountSection();
    const input = byTestId('ai-ask-key-input') as HTMLInputElement;
    expect(input.labels?.[0]?.textContent).toBe('OpenAI key');
    expect(input.placeholder).toBe('Paste your OpenAI key');
    expect(byTestId('ai-ask-key-save').textContent).toBe('Save key');
    expect(byTestId('ai-ask-key-needed').textContent).toBe("Ask and matching can't run until a key is saved.");
    expect(container.querySelector('[data-testid="ai-ask-llmapi-effort"]')).toBeNull();
    expect(getOpenAiModels).toHaveBeenCalled();
    expect(optionTexts('ai-ask-openai-model')).toEqual(['gpt-6-sol (default)']);
    expect(byTestId('ai-ask-openai-list').textContent).toBe("OpenAI's model list is unavailable until a key is saved.");
    expect((byTestId('ai-ask-openai-model') as HTMLSelectElement).labels?.[0]?.textContent).toBe('Ask model');
    expect(byTestId('ai-priority-matching').dataset.state).toBe('needs-key');
    expect(sw.disabled).toBe(true);
    expect(byTestId('ai-priority-matching-needs-key').textContent).toBe('Needs an OpenAI key saved in Settings.');
    typeInto(input, 'sk-openai-typed');
    click(byTestId('ai-ask-key-save'));
    await settle();
    await settle();
    await settle();
    expect(saveAskKey).toHaveBeenCalledWith({ backend: 'openai', key: 'sk-openai-typed' });
    expect(document.body.innerHTML).not.toContain('sk-openai-typed');
    // The list is read again with the saved key.
    expect(getOpenAiModels.mock.calls.length).toBeGreaterThan(1);
    expect(byTestId('ai-priority-matching').dataset.state).toBe('on');
  });

  it("with OpenAI and a key, offers the account's chat models and the decision model it holds", async () => {
    stubProvider({
      backend: 'openai',
      openAiList: {
        status: 'ok',
        models: [
          { id: 'gpt-6-sol', name: 'gpt-6-sol', family: 'gpt', deprecated: false },
          { id: 'gpt-6-luna', name: 'gpt-6-luna', family: 'gpt', deprecated: false },
        ],
      },
      decisionList: {
        status: 'ok',
        models: [{ id: 'gpt-6-luna', name: 'gpt-6-luna', family: 'gpt', deprecated: false }],
      },
    });
    await mountSection();
    expect(optionTexts('ai-ask-openai-model')).toEqual(['gpt-6-sol (default)', 'gpt-6-luna', 'gpt-6-sol']);
    expect(optionTexts('ai-decision-model')).toEqual(['gpt-6-luna (default)']);
    expect(byTestId('ai-ask-key-status').textContent).toBe('Key saved');
    expect(byTestId('ai-ask-key-replace').textContent).toBe('Replace');
    expect(byTestId('ai-ask-key-remove').textContent).toBe('Remove');
    expect(container.querySelector('input[type="password"]')).toBeNull();
    click(byTestId('ai-ask-key-replace'));
    expect((byTestId('ai-ask-key-input') as HTMLInputElement).labels?.[0]?.textContent).toBe('OpenAI key');
  });

  it('says this OpenAI account has no decision model when the account lacks it', async () => {
    stubProvider({ backend: 'openai', decisionList: { status: 'ok', models: [] } });
    await mountSection();
    expect(byTestId('ai-decision-model-list').textContent).toBe('This OpenAI account has no decision model.');
  });

  // Value: protects=a replaced OpenAI key shows the new account's models; fails_when=the list key follows the key status
  // alone, which stays "saved" on a replace; why_new=unify-ai-provider review finding C
  it('reads the OpenAI lists again after the saved key is replaced with another', async () => {
    const { getOpenAiModels, getDecisionModels, saveAskKey } = stubProvider({ backend: 'openai' });
    await mountSection();
    const askReads = getOpenAiModels.mock.calls.length;
    const decisionReads = getDecisionModels.mock.calls.length;
    expect(askReads).toBeGreaterThan(0);
    expect(decisionReads).toBeGreaterThan(0);
    click(byTestId('ai-ask-key-replace'));
    typeInto(byTestId('ai-ask-key-input') as HTMLInputElement, 'sk-openai-other-account');
    click(byTestId('ai-ask-key-save'));
    await settle();
    await settle();
    await settle();
    expect(saveAskKey).toHaveBeenCalledWith({ backend: 'openai', key: 'sk-openai-other-account' });
    expect(getOpenAiModels.mock.calls.length).toBeGreaterThan(askReads);
    expect(getDecisionModels.mock.calls.length).toBeGreaterThan(decisionReads);
    expect(getDecisionModels).toHaveBeenLastCalledWith('openai');
  });

  it.each([
    ['llmapi', 'LLM API', "llmapi.ai and the model's provider"],
    ['openai', 'OpenAI', 'OpenAI'],
  ] as const)('with %s, names the provider in the switch texts', async (backend, name, recipient) => {
    stubProvider({ backend, key: 'environment' });
    await mountSection();
    expect(byTestId('ai-priority-matching-needs-key').textContent).toBe(
      `Needs an ${name} key saved in Settings; the key from Brief's environment isn't used.`,
    );
    expect(byTestId('ai-decision-model-help').textContent).toBe(
      `Only ${name} models that answer decisions are listed.`,
    );
    expect(byTestId('ai-priority-matching-disclosure').textContent).toContain(`to ${recipient} in the background.`);
  });

  it('turning the switch off saves priorityMatching: false alone, and a failed save puts it back', async () => {
    const { set } = stubProvider({ backend: 'llmapi' });
    const sw = await mountSection();
    click(sw);
    await settle();
    expect(set).toHaveBeenLastCalledWith({ priorityMatching: false });
    expect(sw.checked).toBe(false);
    set.mockImplementationOnce(async () => {
      throw new Error('prefs could not be written');
    });
    click(sw);
    await settle();
    expect(sw.checked).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('prefs could not be written');
  });

  it('a saved key of another provider does not make the switch operable', async () => {
    stubProvider({ backend: 'openrouter', key: 'missing' });
    Object.assign(brief(), {
      getAskBackendReadiness: vi.fn(async () => ({
        anthropic: false,
        llmapi: true,
        openrouter: false,
        openai: false,
        keyStatus: { anthropic: 'missing', llmapi: 'saved', openrouter: 'missing', openai: 'missing' },
      })),
    });
    const sw = await mountSection();
    expect(byTestId('ai-priority-matching').dataset.state).toBe('needs-key');
    expect(sw.disabled).toBe(true);
  });

  it('scrolls the matching section into view when asked to', async () => {
    const scroll = vi.fn();
    Object.assign(HTMLElement.prototype, { scrollIntoView: scroll });
    try {
      stubProvider({ backend: 'llmapi' });
      await mountSection('matching');
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.contexts[0]).toBe(byTestId('ai-priority-entry'));
    } finally {
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('is not operable while the key state is still unknown', () => {
    mount(
      h(PriorityMatchingSwitch, { provider: 'llmapi', on: true, keyStatus: null, disabled: false, onChange: vi.fn() }),
    );
    const sw = byTestId('ai-priority-matching-switch') as HTMLInputElement;
    expect(sw.disabled).toBe(true);
    expect(container.querySelector('[data-testid="ai-priority-matching-needs-key"]')).toBeNull();
  });

  // Value: protects=inbox-priorities "Matching stays inside the provider's limits and reports its state", scenario "Key
  // refused": Settings says which provider refused its key, with the switch, once, and stops when main reports another
  // state; fails_when=Settings names another provider, says it twice, or keeps it after a new key starts matching
  describe('when the provider refused its key', () => {
    type StatusRead = PriorityMatchingStatus | 'unanswered' | 'rejects' | 'throws';
    function stubStatus(read: StatusRead) {
      let listener: ((next: PriorityMatchingStatus) => void) | null = null;
      Object.assign(brief(), {
        getPriorityMatchingStatus: () => {
          if (read === 'throws') throw new Error('no status read');
          if (read === 'rejects') return Promise.reject(new Error('status read failed'));
          if (read === 'unanswered') return new Promise<never>(() => undefined);
          return Promise.resolve(read);
        },
        onPriorityMatchingStatus: (cb: (next: PriorityMatchingStatus) => void) => {
          listener = cb;
          return () => {
            listener = null;
          };
        },
      });
      return (next: PriorityMatchingStatus): void =>
        act(() => {
          listener?.(next);
        });
    }
    const refused = (): HTMLElement | null =>
      container.querySelector<HTMLElement>('[data-testid="ai-priority-matching-key-refused"]');

    it.each([
      ['llmapi', 'llmapi.ai refused the LLM API key.'],
      ['openrouter', 'OpenRouter refused the OpenRouter key.'],
      ['openai', 'OpenAI refused the OpenAI key.'],
    ] as const)('with %s, says it once, announced, with the switch, and writes nothing', async (backend, text) => {
      const { set, saveAskKey, removeAskKey } = stubProvider({ backend });
      stubStatus({ state: 'key-refused', provider: 'llmapi' });
      const sw = await mountSection();
      const said = refused();
      expect(said?.textContent).toBe(text);
      expect(priorityKeyRefusedText(backend)).toBe(text);
      expect(said?.getAttribute('role')).toBe('alert');
      expect(byTestId('ai-priority-matching').contains(said)).toBe(true);
      expect(sw.getAttribute('aria-describedby')?.split(/\s+/)).toContain(said?.id);
      expect((container.textContent ?? '').split(text).length - 1).toBe(1);
      expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
      expect(set).not.toHaveBeenCalled();
      expect(saveAskKey).not.toHaveBeenCalled();
      expect(removeAskKey).not.toHaveBeenCalled();
    });

    it.each([
      { state: 'idle' },
      { state: 'matching', done: 2, total: 5 },
      { state: 'paused' },
      { state: 'off' },
      { state: 'no-key' },
    ] as const)('says nothing for $state', async (status) => {
      stubProvider({ backend: 'llmapi' });
      stubStatus(status);
      await mountSection();
      expect(refused()).toBeNull();
      expect(container.querySelector('[role="alert"]')).toBeNull();
    });

    it.each(['unanswered', 'rejects', 'throws'] as const)(
      'says nothing while the status read is %s, and Settings still renders',
      async (read) => {
        stubProvider({ backend: 'llmapi' });
        stubStatus(read);
        const sw = await mountSection();
        expect(sw.disabled).toBe(false);
        expect(refused()).toBeNull();
      },
    );

    it('leaves when a new key starts matching again, and returns on a new refusal', async () => {
      const { saveAskKey } = stubProvider({ backend: 'openai' });
      const emit = stubStatus({ state: 'key-refused', provider: 'llmapi' });
      await mountSection();
      expect(refused()).not.toBeNull();
      click(byTestId('ai-ask-key-replace'));
      typeInto(byTestId('ai-ask-key-input') as HTMLInputElement, 'sk-openai-new');
      click(byTestId('ai-ask-key-save'));
      await settle();
      await settle();
      expect(saveAskKey).toHaveBeenCalledWith({ backend: 'openai', key: 'sk-openai-new' });
      emit({ state: 'matching', done: 0, total: 3 });
      expect(refused()).toBeNull();
      emit({ state: 'key-refused', provider: 'llmapi' });
      expect(refused()?.textContent).toBe('OpenAI refused the OpenAI key.');
    });

    it('shows one message when the key field shows its own error', async () => {
      const { saveAskKey } = stubProvider({ backend: 'llmapi' });
      saveAskKey.mockImplementationOnce(async () => {
        throw new Error("Error invoking remote method 'brief:saveAskKey': AskKeyRejected: ask-key-rejected-empty");
      });
      stubStatus({ state: 'key-refused', provider: 'llmapi' });
      await mountSection();
      expect(refused()).not.toBeNull();
      click(byTestId('ai-ask-key-replace'));
      typeInto(byTestId('ai-ask-key-input') as HTMLInputElement, 'x');
      click(byTestId('ai-ask-key-save'));
      await settle();
      await settle();
      expect(byTestId('ai-ask-key-error').textContent).toBe(KEY_REJECTION_TEXT.empty);
      expect(refused()).toBeNull();
      expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    });
  });
});
