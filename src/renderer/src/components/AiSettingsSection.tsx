/**
 * Settings › Search and Assistant › AI provider (openspec simplify-ai-provider-settings D6): one AI vendor drives Ask,
 * Inbox priority matching, row summaries and group suggestions. The screen shows only what the selected vendor
 * supports, in the order of the approved designs (Subframe "AI provider · one vendor unlocks its options").
 *
 *   AI vendor  OpenRouter, Claude, OpenAI, Ollama · this Mac or LLM API (ASK_BACKEND_IDS), one disclosure line, then
 *              the vendor's key (self-contained-mac-install D3) or Ollama's status row (D4, D12). OpenRouter adds its
 *              two links.
 *   Ask        the Model (from main's lists, Ollama's installed models), LLM API's reasoning effort and the
 *              instructions (D75).
 *   Inbox priority matching  the switch, OpenRouter's Shortlist model, the Matching model, the disclosure that names
 *              the vendor, "Allow background matching" for cloud vendors (D8: a vendor change keeps it) and the two
 *              Slack history choices.
 *
 * `section="setup"` (first-run Setup) shows only the vendor part. A new vendor adds one id to
 * src/shared/web/askBackends.ts and shows up in the row.
 *
 * The bodies are pure so each state renders in a test; the section owns the IPC. A save patches only the fields it
 * names (src/main/prefs-store.ts mergeLlm).
 */

import { DiscardPrompt, ProviderGuard } from './ProviderGuard';
import { providerChanges, historyChanges, editModel } from './providerDraft';
import type { VisionDraft } from './settings/FileAnalysis';
import { brief } from '../lib/brief.js';
import { ActiveProvider, ProviderVision, providerName, useFileSettings } from './settings/FileAnalysis';
import { ipcErrorText } from '../lib/ipcErrorText.js';
import { Button } from './ui/button.js';
import { FormField } from './ui/form-field.js';
import { Segmented } from './ui/segmented.js';
import { refreshAskReadiness, refreshOllamaCatalog, useAskReadiness } from '../lib/useAskReadiness.js';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ANTHROPIC_PRIORITY_MODELS,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_LLMAPI_EFFORT,
  DEFAULT_LLMAPI_MODEL,
  DEFAULT_MATCHING_MODELS,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  DEFAULT_SHORTLIST_MODEL,
  PRIORITY_RERANK_MODELS,
  type AskFeatureSettings,
  type LlmSettings,
  type LlmSettingsPatch,
  type MatchingKind,
  type OpenRouterMatchingModel,
} from '../../../shared/web/types.js';
import { DEFAULT_ASK_SYSTEM_PROMPT } from '../../../shared/web/askPrompt.js';
import {
  ASK_BACKEND_IDS,
  ASK_BACKEND_LABELS,
  ASK_KEY_REJECTED_CODES,
  isLocalVendor,
  openRouterCerebrasModel,
  type AskBackendId,
  type AskBackendReadiness,
  type AskKeyRejectedReason,
  type AskKeyStatus,
  type AskModelList,
  type AskModelOption,
  type KeyedAskBackendId,
  type LlmapiEffort,
  type LlmapiModelList,
} from '../../../shared/web/askBackends.js';
import type { DecisionProviderId } from '../../../shared/web/decisionProviders.js';
import {
  newestOllamaModel,
  type OllamaCatalog,
  type OllamaModel,
  type OllamaState,
} from '../../../shared/web/ollama.js';
import { priorityKeyRefusedText } from './priorities/priorityMatchingText.js';
import { usePriorityMatchingStatus } from './priorities/usePriorityMatchingStatus.js';
import type { PriorityContextSettings, PriorityContextSettingsPatch } from '../../../shared/web/types/priorities.js';
import '../styles/settings.css';

/** A Claude model's name from Brief's list, or its id when the list does not hold it. */
const claudeModelName = (id: string): string => ANTHROPIC_PRIORITY_MODELS.find((m) => m.id === id)?.name ?? id;

/** The first option of a model list: empty means that vendor's own default. */
export const DEFAULT_MODEL_LABEL: Record<AskBackendId, string> = {
  openrouter: `${DEFAULT_OPENROUTER_MODEL} (default)`,
  anthropic: `${claudeModelName(DEFAULT_ANTHROPIC_MODEL)} (default)`,
  openai: `${DEFAULT_OPENAI_MODEL} (default)`,
  ollama: 'The most recently modified installed model',
  llmapi: `${DEFAULT_LLMAPI_MODEL} (default)`,
};

/** The section label of the vendor row. */
export const VENDOR_ROW_LABEL = 'AI vendor';

/**
 * A cloud vendor's line. It names the account metadata sent with each question, as the main ask-backends spec requires
 * ("OpenRouter disclosure in Settings", "Context snapshot with each question", "OpenAI provider").
 */
const cloudHint = (name: string, recipient: string): string =>
  `Everything below uses ${name}. Records it reads, personal ones included, are sent to ${recipient}. Each question carries your account names, record counts and today's date.`;

/** The vendor's one disclosure line, under the vendor row: everything below the row uses this vendor. */
export const BACKEND_HINT: Record<AskBackendId, string> = {
  openrouter: cloudHint('OpenRouter', "OpenRouter and the model's provider"),
  anthropic: cloudHint('Anthropic', 'Anthropic'),
  openai: cloudHint('OpenAI', 'OpenAI'),
  ollama: 'Everything below uses the Ollama on this Mac and the models you installed. Nothing leaves the device.',
  llmapi: cloudHint('llmapi.ai', "llmapi.ai and the model's provider"),
};

/**
 * Setup's cloud vendor line adds this: Setup has no matching section, and saving a key there can start background
 * matching once a priority exists.
 */
export const SETUP_MATCHING_HINT =
  'Inbox priority matching also sends new messages there in the background once you add a priority.';

/** Where the selected cloud vendor's key comes from (REV-24, D3); the key itself never reaches the window. */
export const KEY_STATUS_LABEL: Record<AskKeyStatus, string> = {
  saved: 'Key saved',
  environment: "Using the key from Brief's environment",
  missing: 'No key',
  unreadable: "Saved key can't be read on this Mac; save it again",
};

/** What a vendor without a usable key means. */
export const KEY_NEEDED_TEXT: Record<KeyedAskBackendId, string> = {
  anthropic: "Ask can't run until a key is saved.",
  llmapi: "Ask can't run until a key is saved.",
  openrouter: "Ask can't run until a key is saved.",
  openai: "Ask can't run until a key is saved.",
};

/** The key field's label per cloud vendor. */
export const KEY_FIELD_LABEL: Record<KeyedAskBackendId, string> = {
  anthropic: 'Anthropic key',
  llmapi: 'LLM API key',
  openrouter: 'OpenRouter key',
  openai: 'OpenAI key',
};

/** Why main refused a key; any other failure reads as KEY_SAVE_FAILED. */
export const KEY_REJECTION_TEXT: Record<AskKeyRejectedReason, string> = {
  empty: 'The key is empty. Paste the whole key, then save.',
  'encryption-unavailable': "This Mac can't encrypt the key right now, so it wasn't saved.",
};
export const KEY_SAVE_FAILED = "The key couldn't be saved.";

/** The switch's visible label. */
export const PRIORITY_MATCHING_SWITCH_TEXT = 'Match Inbox messages to my priorities';
/** The consent checkbox's visible label (D8): cloud vendors only. */
export const PRIORITY_CONSENT_TEXT = 'Allow background matching';

/**
 * A refused save's text. Electron wraps a handler's error as "Error invoking remote method '…': <Name>: <code>", so the
 * code is read from the end of the message. Other messages are never shown: only main's codes reach the window.
 */
export function askKeyErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  const code = /(?:^|: )([a-z][a-z-]+)$/.exec(message)?.[1];
  const reason = (Object.keys(ASK_KEY_REJECTED_CODES) as AskKeyRejectedReason[]).find(
    (r) => ASK_KEY_REJECTED_CODES[r] === code,
  );
  return reason === undefined ? KEY_SAVE_FAILED : KEY_REJECTION_TEXT[reason];
}

interface KeyStage {
  action: 'set' | 'remove' | null;
  change: (value: 'set' | 'remove' | 'empty' | null) => void;
  reset: number;
}
interface AskKeyFieldProps {
  stage?: KeyStage | undefined;
  preview?: boolean;
  backend: KeyedAskBackendId;
  status: AskKeyStatus;
  disabled: boolean;
  error: string | null;
  /** Absent: only the status shows, with no field or action. */
  onSave?: ((backend: KeyedAskBackendId, key: string) => void) | undefined;
  onRemove?: ((backend: KeyedAskBackendId) => void) | undefined;
}

const KEY_ID = 'ai-ask-key';

/**
 * The vendor's key. Saved: "Key saved" with Replace and Remove; Replace opens the field. Otherwise: the status, what a
 * missing key means, and a password field with Save key. The field is uncontrolled and emptied on every save, so the
 * key is never rendered, kept in React state or mirrored into a value attribute; it crosses to main once, inside the
 * save call.
 */
export function AskKeyField({
  backend,
  status,
  disabled,
  error,
  onSave,
  onRemove,
  preview = false,
  stage,
}: AskKeyFieldProps): JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  const [confirm, setConfirm] = useState(false);
  const [typed, setTyped] = useState(false);
  const [replacing, setReplacing] = useState(false);
  // A new status (a save, a removal) closes the field that Replace opened.
  useEffect(() => setReplacing(false), [status]);
  const submit = (): void => {
    const el = input.current;
    if (el === null || el.value === '' || onSave === undefined) return;
    const key = el.value;
    el.value = '';
    setTyped(false);
    setReplacing(false);
    onSave(backend, key);
  };
  const statusLine = (
    <span data-testid={`${KEY_ID}-status`} data-status={status}>
      {KEY_STATUS_LABEL[status]}
    </span>
  );
  const needed =
    status === 'missing' || status === 'unreadable' ? (
      <>
        {'. '}
        <span data-testid={`${KEY_ID}-needed`}>
          {preview ? `Save a key to use ${providerName(backend)} after activation.` : KEY_NEEDED_TEXT[backend]}
        </span>
      </>
    ) : null;
  const errorLine = error ? (
    <p id={`${KEY_ID}-error`} className="settings-page__error" role="alert" data-testid={`${KEY_ID}-error`}>
      {error}
    </p>
  ) : null;
  if (stage?.action === 'remove')
    return (
      <div className="settings-page__ai-key-row" role="status">
        Save to remove the key. An environment key may take over.
        <Button type="button" disabled={disabled} onClick={() => stage.change(null)}>
          Undo
        </Button>
      </div>
    );
  if (confirm && stage)
    return (
      <div className="settings-page__ai-key-row">
        Remove the saved key? Brief can still use an environment key.
        <Button type="button" variant="secondary" onClick={() => setConfirm(false)}>
          Cancel
        </Button>
        <Button
          type="button"
          data-testid="ai-key-confirm"
          onClick={() => {
            setConfirm(false);
            stage.change('remove');
          }}
        >
          Confirm removal
        </Button>
      </div>
    );
  const remove =
    onRemove !== undefined && (status === 'saved' || status === 'unreadable') ? (
      <Button
        type="button"
        variant="ghost"
        disabled={disabled}
        data-testid={`${KEY_ID}-remove`}
        onClick={() => {
          if (!stage) {
            onRemove(backend);
            return;
          }
          if (input.current) input.current.value = '';
          setTyped(false);
          stage.change(null);
          setConfirm(true);
        }}
      >
        Remove
      </Button>
    ) : null;
  if (onSave === undefined || (status === 'saved' && !replacing))
    return (
      <div className="settings-page__ai-key" data-testid={KEY_ID} data-status={status}>
        <p className="settings-page__ai-key-label">{KEY_FIELD_LABEL[backend]}</p>
        <div className="settings-page__ai-key-row">
          <p className="settings-page__ai-key-status">
            {status === 'saved' ? <span aria-hidden="true">✓ </span> : null}
            {statusLine}
            {needed}
          </p>
          {onSave !== undefined && status === 'saved' ? (
            <Button
              type="button"
              variant="secondary"
              disabled={disabled}
              data-testid={`${KEY_ID}-replace`}
              onClick={() => setReplacing(true)}
            >
              Replace
            </Button>
          ) : null}
          {remove}
        </div>
        {errorLine}
      </div>
    );
  const Wrapper = stage ? 'div' : 'form';
  return (
    <Wrapper
      className="settings-page__ai-key"
      data-testid={KEY_ID}
      data-status={status}
      onSubmit={
        stage
          ? undefined
          : (e) => {
              e.preventDefault();
              submit();
            }
      }
    >
      <FormField
        controlId={`${KEY_ID}-input`}
        label={KEY_FIELD_LABEL[backend]}
        className="settings-page__backfill-window"
        describedBy={[`${KEY_ID}-hint`, error ? `${KEY_ID}-error` : null].filter((id) => id !== null).join(' ')}
      >
        {(field) => (
          <input
            {...field}
            ref={input}
            type="password"
            name="provider-key"
            autoComplete="off"
            spellCheck={false}
            maxLength={512}
            disabled={disabled}
            placeholder={`Paste your ${KEY_FIELD_LABEL[backend]}`}
            data-testid={`${KEY_ID}-input`}
            onInput={(e) => {
              const value = e.currentTarget.value;
              setTyped(!!value);
              stage?.change(!value ? null : value.trim() ? 'set' : 'empty');
            }}
          />
        )}
      </FormField>
      <p id={`${KEY_ID}-hint`} className="settings-page__hint">
        {statusLine}
        {needed}
      </p>
      <div className="settings-page__ai-key-row">
        {!stage && (
          <Button type="submit" disabled={disabled || !typed} data-testid={`${KEY_ID}-save`}>
            Save key
          </Button>
        )}
        {replacing || (stage && typed) ? (
          <Button
            type="button"
            variant="secondary"
            disabled={disabled}
            data-testid={`${KEY_ID}-cancel`}
            onClick={() => {
              if (input.current) input.current.value = '';
              setTyped(false);
              setReplacing(false);
              stage?.change(null);
            }}
          >
            Cancel
          </Button>
        ) : null}
        {remove}
      </div>
      {errorLine}
    </Wrapper>
  );
}

/** The key field's state and actions, owned by the section. */
export interface AskKeyControls {
  stage?: KeyStage;
  busy: boolean;
  error: string | null;
  onSave: (backend: KeyedAskBackendId, key: string) => void;
  onRemove: (backend: KeyedAskBackendId) => void;
}

/** Ollama's status line ("Ollama status"): running with the count, not running, too old, or no model Ask can use. */
export function ollamaStatusText(catalog: OllamaCatalog | null): string {
  if (catalog === null) return 'Checking Ollama…';
  switch (catalog.state) {
    case 'running':
      return `Running · ${catalog.installed} ${catalog.installed === 1 ? 'model' : 'models'} installed`;
    case 'not-running':
      return 'Not running on this Mac';
    case 'too-old':
      return 'Ollama needs an update';
    case 'no-model':
      return 'Running · no installed model can answer Ask';
  }
}

/** The Ollama status row's state and actions, owned by the section. Brief starts, installs and pulls nothing (D4). */
export interface OllamaControls {
  /** null while main reads it. */
  catalog: OllamaCatalog | null;
  /** Ollama.app is installed on this Mac; always false on Windows, so only "Get Ollama" shows there. */
  appInstalled: boolean;
  checking: boolean;
  onOpen: () => void;
  onGet: () => void;
  onCheck: () => void;
}

/**
 * Ollama in place of a key: its status, then "Open Ollama" (installed but not running), "Get Ollama" (not installed,
 * or too old) and "Check again", which reads the status and both model lists again. Pure.
 */
export function OllamaStatusRow({
  catalog,
  appInstalled,
  checking,
  disabled,
  onOpen,
  onGet,
  onCheck,
}: OllamaControls & { disabled: boolean }): JSX.Element {
  const state = catalog?.state ?? null;
  const offer = state === 'not-running' ? (appInstalled ? 'open' : 'get') : state === 'too-old' ? 'get' : null;
  return (
    <div className="settings-page__ai-key" data-testid="ai-ollama-status" data-status={state ?? 'checking'}>
      <p className="settings-page__ai-key-label">Ollama</p>
      <div className="settings-page__ai-key-row">
        <p className="settings-page__ai-key-status">
          {state === null ? null : <span aria-hidden="true">{state === 'running' ? '✓ ' : '○ '}</span>}
          <span data-testid="ai-ollama-status-text">{ollamaStatusText(catalog)}</span>
        </p>
        {offer === 'open' ? (
          <Button type="button" disabled={disabled} data-testid="ai-ollama-open" onClick={onOpen}>
            Open Ollama
          </Button>
        ) : null}
        {offer === 'get' ? (
          <Button type="button" disabled={disabled} data-testid="ai-ollama-get" onClick={onGet}>
            Get Ollama
          </Button>
        ) : null}
        <Button
          type="button"
          variant="secondary"
          disabled={disabled || checking}
          data-testid="ai-ollama-check"
          onClick={onCheck}
        >
          Check again
        </Button>
      </div>
    </div>
  );
}

interface OllamaModelSelectProps {
  controlId: string;
  label: string;
  description: string;
  /** The saved model; null = the most recently modified one in `models` (D4). */
  saved: string | null;
  models: readonly OllamaModel[];
  /** null while main reads the catalog. */
  state: OllamaState | null;
  disabled: boolean;
  onModel: (name: string) => void;
}

/**
 * One of Ollama's two model lists ("Ollama model lists"): the installed models that the list's capability allows. With
 * no saved model, the most recently modified one shows as selected. A saved model that is no longer installed stays
 * selected and is marked. Usable only while Ollama runs. Pure.
 */
export function OllamaModelSelect({
  controlId,
  label,
  description,
  saved,
  models,
  state,
  disabled,
  onModel,
}: OllamaModelSelectProps): JSX.Element {
  const names = models.map((m) => m.name);
  const value = saved ?? newestOllamaModel(models) ?? '';
  // The lists are known once Ollama answered; before that a saved name shows as it is.
  const known = state === 'running' || state === 'no-model';
  return (
    <FormField controlId={controlId} label={label} className="settings-page__backfill-window" description={description}>
      {(field) => (
        <select
          {...field}
          value={value}
          disabled={disabled || state !== 'running'}
          data-testid={controlId}
          onChange={(e) => {
            if (e.target.value !== '') onModel(e.target.value);
          }}
        >
          {value === '' ? <option value="">No installed model</option> : null}
          {value !== '' && !names.includes(value) ? (
            <option value={value}>{known ? `${value} (not installed)` : value}</option>
          ) : null}
          {names.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}

export const LLMAPI_LIST_UNAVAILABLE = "llmapi.ai's model list is unavailable right now.";
export const LLMAPI_LIST_LOADING = "Loading llmapi.ai's models…";

type CatalogBackend = 'llmapi' | 'openrouter' | 'openai';

const MODEL_LIST_COPY = {
  llmapi: { loading: LLMAPI_LIST_LOADING, unavailable: LLMAPI_LIST_UNAVAILABLE },
  openrouter: {
    loading: 'Loading OpenRouter models…',
    unavailable: 'The OpenRouter model list is unavailable right now.',
  },
  openai: { loading: "Loading OpenAI's models…", unavailable: "OpenAI's model list is unavailable right now." },
} satisfies Record<CatalogBackend, { loading: string; unavailable: string }>;

/** OpenAI's lists need the key main holds: without a usable key they are unavailable until one is saved. */
const OPENAI_LIST_NEEDS_KEY = "OpenAI's model list is unavailable until a key is saved.";

const keyUsable = (status: AskKeyStatus | null | undefined): boolean => status === 'saved' || status === 'environment';

const isCatalogBackend = (id: AskBackendId | undefined): id is CatalogBackend =>
  id === 'llmapi' || id === 'openrouter' || id === 'openai';

interface GatewayModelSelectProps {
  backend: CatalogBackend;
  /** The saved model; null = the default. */
  value: string | null;
  /** null while main reads the list. */
  list: AskModelList | null;
  /** Replaces the list's own "unavailable" line. */
  unavailableText?: string | undefined;
  disabled: boolean;
  onModel: (modelId: string | null) => void;
}

/** Families sorted by name, each with its models sorted by name. */
function groupByFamily(models: readonly AskModelOption[]): [string, AskModelOption[]][] {
  const groups = new Map<string, AskModelOption[]>();
  for (const m of models) groups.set(m.family, [...(groups.get(m.family) ?? []), m]);
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([family, list]) => [family, [...list].sort((a, b) => a.name.localeCompare(b.name))]);
}

/** "Name · id", or the id alone when the list names the model by its id. */
const optionText = (m: AskModelOption, id: string = m.id): string => (m.name === m.id ? id : `${m.name} · ${id}`);

/** A list's state for its hint line: null while main reads it. */
const listStatus = (list: AskModelList | null): 'loading' | 'ok' | 'unavailable' => list?.status ?? 'loading';

/**
 * The gateway catalog uses a native select. Keep a saved choice available when it is absent from the list.
 */
function GatewayModelSelect({
  backend,
  value,
  list,
  unavailableText,
  disabled,
  onModel,
}: GatewayModelSelectProps): JSX.Element {
  const models = list?.status === 'ok' ? list.models : [];
  const listed = value === null || models.some((m) => m.id === value);
  const modelControl = `ai-ask-${backend}-model`;
  const listHint = `ai-ask-${backend}-list`;
  const status = listStatus(list);
  function modelLabel(id: string): string {
    const model = backend === 'openrouter' ? openRouterCerebrasModel(id) : null;
    return model === null ? id : `${model} via Cerebras`;
  }
  return (
    <>
      <FormField
        controlId={modelControl}
        label="Model"
        className="settings-page__backfill-window"
        describedBy={status === 'ok' ? undefined : listHint}
      >
        {(field) => (
          <select
            {...field}
            value={value ?? ''}
            disabled={disabled}
            data-testid={modelControl}
            onChange={(e) => onModel(e.target.value === '' ? null : e.target.value)}
          >
            <option value="">{DEFAULT_MODEL_LABEL[backend]}</option>
            {value !== null && !listed && (
              <option value={value}>{`${modelLabel(value)}${status === 'ok' ? ' (not listed)' : ''}`}</option>
            )}
            {groupByFamily(models).map(([family, group]) => (
              <optgroup key={family} label={family}>
                {group.map((m) => (
                  <option key={m.id} value={m.id}>
                    {`${optionText(m, modelLabel(m.id))}${m.deprecated ? ' (deprecated)' : ''}`}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
      </FormField>
      {status !== 'ok' && (
        <p id={listHint} className="settings-page__hint" data-testid={listHint} data-status={status}>
          {status === 'unavailable' && unavailableText !== undefined
            ? unavailableText
            : MODEL_LIST_COPY[backend][status]}
        </p>
      )}
    </>
  );
}

interface LlmapiEffortSelectProps {
  /** The saved model; null = the default. */
  model: string | null;
  /** The saved effort; null = the model's default. */
  value: LlmapiEffort | null;
  list: LlmapiModelList | null;
  disabled: boolean;
  onEffort: (effort: LlmapiEffort | null) => void;
}

/**
 * The reasoning effort for LLM API's model (benchmark-fast-ask-models D3):
 * exactly the levels the gateway lists for it, plus the model's default.
 * Hidden when the model lists none, unless a saved level must stay visible.
 * Pure.
 */
export function LlmapiEffortSelect({
  model,
  value,
  list,
  disabled,
  onEffort,
}: LlmapiEffortSelectProps): JSX.Element | null {
  const modelId = model ?? DEFAULT_LLMAPI_MODEL;
  const levels = list?.status === 'ok' ? (list.models.find((m) => m.id === modelId)?.reasoningLevels ?? []) : [];
  if (levels.length === 0 && value === null) return null;
  const defaultLabel =
    modelId === DEFAULT_LLMAPI_MODEL && DEFAULT_LLMAPI_EFFORT !== null
      ? `${DEFAULT_LLMAPI_EFFORT} (default)`
      : 'Model default';
  return (
    <FormField controlId="ai-ask-llmapi-effort" label="Reasoning effort" className="settings-page__backfill-window">
      {(field) => (
        <select
          {...field}
          value={value ?? ''}
          disabled={disabled}
          data-testid="ai-ask-llmapi-effort"
          onChange={(e) => onEffort(e.target.value === '' ? null : (e.target.value as LlmapiEffort))}
        >
          <option value="">{defaultLabel}</option>
          {value !== null && !levels.includes(value) && (
            <option value={value}>{list?.status === 'ok' ? `${value} (not listed)` : value}</option>
          )}
          {levels.map((level) => (
            <option key={level} value={level}>
              {level}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}

interface AskBackendProps {
  /** First-run Setup: only the vendor row, its disclosure and its key or Ollama status. */
  setup?: boolean;
  ask: AskFeatureSettings;
  disabled: boolean;
  /** For LLM API: the gateway's model list, null while it loads. */
  llmapiModels: LlmapiModelList | null;
  /** For OpenRouter: the public list, null while it loads. */
  openRouterModels?: AskModelList | null;
  /** For OpenAI: the account's chat models, null while main reads them. */
  openAiModels?: AskModelList | null;
  /** Whether each cloud vendor's key is set and where it comes from; null or absent while unknown. */
  readiness?: AskBackendReadiness | null | undefined;
  /** The key field's state and actions; absent, only the status shows. */
  keyControls?: AskKeyControls | undefined;
  /** For Ollama: its status, lists and actions; absent, the row shows that it is checking. */
  ollama?: OllamaControls | undefined;
  /** Shown at the end of the Ask section: the instructions. */
  askExtra?: ReactNode;
  visionExtra?: ReactNode;
  saveControl?: ReactNode;
  dirty?: boolean;
  activeVendor?: AskBackendId;
  onActivate?: () => void;
  onBackend: (backend: AskBackendId) => void;
  onModel: (backend: AskBackendId, modelId: string | null) => void;
  onEffort: (effort: LlmapiEffort | null) => void;
}

const noop = (): void => undefined;

/** The vendor row with its disclosure and key or Ollama status, then the Ask section. Pure. */
export function AskBackendEntry({
  setup = false,
  ask,
  disabled,
  llmapiModels,
  openRouterModels = null,
  openAiModels = null,
  readiness,
  keyControls,
  ollama,
  askExtra,
  visionExtra,
  saveControl,
  dirty,
  activeVendor = ask.backend,
  onActivate,
  onBackend,
  onModel,
  onEffort,
}: AskBackendProps): JSX.Element {
  const vendor = ask.backend;
  const preview = vendor !== activeVendor;
  const keyed = isLocalVendor(vendor) ? null : vendor;
  const gateway = isCatalogBackend(vendor) ? vendor : null;
  const keyStatus = keyed && readiness ? readiness.keyStatus[keyed] : null;
  return (
    <>
      <div className={setup ? 'settings-page__ai-entry' : 'provider-toolbar'}>
        {setup ? (
          <p className="settings-page__ai-key-label">{VENDOR_ROW_LABEL}</p>
        ) : (
          <ActiveProvider vendor={activeVendor} />
        )}
        <div className="provider-row">
          <Segmented
            label={VENDOR_ROW_LABEL}
            size="main"
            testId="ai-ask-backend"
            value={vendor}
            onChange={onBackend}
            options={ASK_BACKEND_IDS.map((id) => ({
              value: id,
              label: !setup && id === 'ollama' ? 'Ollama' : ASK_BACKEND_LABELS[id],
              testId: `ai-ask-backend-${id}`,
              disabled,
            }))}
          />
          {!setup && (
            <div className="provider-actions">
              {saveControl}
              <Button
                variant={preview ? 'default' : 'secondary'}
                type="button"
                size="compact"
                data-testid="ai-activate-vendor"
                disabled={!preview || disabled || keyControls?.busy || dirty}
                onClick={onActivate}
              >
                {preview ? 'Activate vendor' : 'Active vendor'}
              </Button>
            </div>
          )}
        </div>
      </div>
      <div className="settings-page__ai-entry" data-testid="ai-entry-ask">
        {ask.unavailableBackend !== undefined && (
          <p className="settings-page__hint" data-testid="ai-ask-backend-unavailable">
            The saved choice “{ask.unavailableBackend}” is unavailable in this version of Brief, so everything uses
            OpenRouter until you choose a vendor.
          </p>
        )}
        <p id="ai-ask-backend-hint" className="settings-page__hint" data-testid="ai-ask-backend-hint">
          {preview
            ? keyed
              ? 'Activation routes Ask and enabled background features to this provider. Eligible files may be sent for paid analysis.'
              : 'After activation, AI requests use Ollama on this device.'
            : setup && keyed !== null
              ? `${BACKEND_HINT[vendor]} ${SETUP_MATCHING_HINT}`
              : BACKEND_HINT[vendor]}
        </p>
        {keyed !== null && keyStatus !== null ? (
          <AskKeyField
            key={keyed + String(keyControls?.stage?.reset)}
            stage={keyControls?.stage}
            preview={preview}
            backend={keyed}
            status={keyStatus}
            disabled={disabled || (keyControls?.busy ?? false)}
            error={keyControls?.error ?? null}
            onSave={keyControls?.onSave}
            onRemove={keyControls?.onRemove}
          />
        ) : null}
        {vendor === 'ollama' ? (
          <OllamaStatusRow
            catalog={ollama?.catalog ?? null}
            appInstalled={ollama?.appInstalled ?? false}
            checking={ollama?.checking ?? true}
            disabled={disabled}
            onOpen={ollama?.onOpen ?? noop}
            onGet={ollama?.onGet ?? noop}
            onCheck={ollama?.onCheck ?? noop}
          />
        ) : null}
        {vendor === 'openrouter' && (
          <p className="settings-page__hint" data-testid="ai-openrouter-links">
            <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer">
              Create an OpenRouter key
            </a>
            {' · '}
            <a href="https://openrouter.ai/models" target="_blank" rel="noreferrer">
              Browse OpenRouter models
            </a>
          </p>
        )}
      </div>
      {!setup && visionExtra}
      {!setup && !preview && (
        <section
          className="settings-page__ai-group"
          data-testid="ai-ask-section"
          aria-labelledby="ai-ask-section-heading"
        >
          <h3 id="ai-ask-section-heading">Ask</h3>
          {gateway !== null ? (
            <>
              <GatewayModelSelect
                backend={gateway}
                value={ask.models[gateway]}
                list={gateway === 'llmapi' ? llmapiModels : gateway === 'openrouter' ? openRouterModels : openAiModels}
                unavailableText={gateway === 'openai' && !keyUsable(keyStatus) ? OPENAI_LIST_NEEDS_KEY : undefined}
                disabled={disabled}
                onModel={(modelId) => onModel(gateway, modelId)}
              />
              {gateway === 'llmapi' && (
                <LlmapiEffortSelect
                  model={ask.models.llmapi}
                  value={ask.efforts.llmapi}
                  list={llmapiModels}
                  disabled={disabled}
                  onEffort={onEffort}
                />
              )}
            </>
          ) : vendor === 'ollama' ? (
            <OllamaModelSelect
              controlId="ai-ask-ollama-model"
              label="Model"
              description="Installed models that can use tools."
              saved={ask.models.ollama}
              models={ollama?.catalog?.ask ?? []}
              state={ollama?.catalog?.state ?? null}
              disabled={disabled}
              onModel={(name) => onModel('ollama', name)}
            />
          ) : (
            // Claude: Brief's list of Claude models (D6); a saved name the list lacks stays selected, not listed.
            <ListedModelSelect
              controlId="ai-ask-anthropic-model"
              label="Model"
              value={ask.models.anthropic}
              defaultId={DEFAULT_ANTHROPIC_MODEL}
              defaultLabel={DEFAULT_MODEL_LABEL.anthropic}
              models={ANTHROPIC_PRIORITY_MODELS}
              status="ok"
              statusText=""
              disabled={disabled}
              onModel={(modelId) => onModel('anthropic', modelId)}
            />
          )}
          {askExtra}
        </section>
      )}
    </>
  );
}

interface PromptProps {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onReset: () => void;
  undo?: (() => void) | undefined;
  onSave?: (() => void) | undefined;
}

/** The instructions Ask sends with every question (D75), with Restore default and Save. Pure. */
export function AskPromptField({ value, disabled, onChange, onReset, onSave, undo }: PromptProps): JSX.Element {
  const isDefault = value.trim() === DEFAULT_ASK_SYSTEM_PROMPT.trim();
  return (
    <div className="settings-page__ai-prompt">
      <FormField
        controlId="ai-ask-prompt"
        label="Instructions"
        className="settings-page__backfill-window"
        description="Shared across providers. Brief adds these instructions after its fixed rules for tools and citations."
      >
        {(field) => (
          <textarea
            {...field}
            rows={6}
            value={value}
            disabled={disabled}
            placeholder="How should Ask answer?"
            data-testid="ai-ask-prompt"
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </FormField>
      <div className="settings-page__ai-key-row">
        <Button
          type="button"
          variant="secondary"
          disabled={disabled || isDefault}
          data-testid="ai-ask-prompt-reset"
          onClick={onReset}
        >
          Restore default
        </Button>
        {undo && (
          <Button type="button" disabled={disabled} variant="ghost" onClick={undo}>
            Undo
          </Button>
        )}
        {onSave !== undefined ? (
          <Button type="button" disabled={disabled} data-testid="ai-ask-prompt-save" onClick={onSave}>
            Save
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** The matching section's id: `?tab=inbox-priority-matching` and `section=matching` scroll it into view. */
export const PRIORITY_MATCHING_SECTION_ID = 'ai-priority-matching-section';

/** Who receives what matching sends; the gateways forward to the providers of the selected models. */
const MATCHING_RECIPIENT: Record<KeyedAskBackendId, string> = {
  openrouter: "OpenRouter and the selected models' providers",
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  llmapi: "llmapi.ai and the model's provider",
};

/**
 * The line directly above "Allow background matching" (D8): it names the selected vendor, what goes there and, on
 * OpenRouter, the shortlist stage. Row summaries use the vendor's Ask model on every vendor but Claude (D11).
 */
export function matchingDisclosure(vendor: AskBackendId, ollamaState: OllamaState | null): string {
  if (vendor === 'ollama')
    return ollamaState === 'running' || ollamaState === 'no-model'
      ? 'Runs on this Mac in the background. Nothing leaves the device.'
      : ollamaState === 'too-old'
        ? 'Matching waits until Ollama is updated.'
        : 'Matching waits until Ollama is running.';
  const shortlist =
    vendor === 'openrouter'
      ? ' The shortlist model ranks messages first; only the top ones reach the matching model.'
      : '';
  const summaries = vendor === 'anthropic' ? '' : ' Longer messages also go there to summarize each row.';
  return `Sends each new message's title, text and participants, with your priorities, to ${MATCHING_RECIPIENT[vendor]} in the background.${shortlist}${summaries}`;
}

/** What the two Slack history choices add, and where it goes ("Control Slack history for priority matching"). */
export function historyDisclosure(vendor: AskBackendId): string {
  const where = isLocalVendor(vendor) ? 'to the model on this Mac' : `to ${MATCHING_RECIPIENT[vendor]}`;
  return `With earlier Slack messages on, each message goes ${where} with up to 20 earlier Slack messages from the same thread or one-to-one DM, from the 168 hours before it. Include my sent replies adds your own replies to them.`;
}

interface ListedModelSelectProps {
  controlId: string;
  label: string;
  /** The saved model; null = the default. */
  value: string | null;
  defaultId: string;
  defaultLabel: string;
  models: readonly AskModelOption[];
  /** Fixed lists are always `ok`. */
  status: 'loading' | 'ok' | 'unavailable';
  statusText: string;
  disabled: boolean;
  onModel: (modelId: string | null) => void;
}

/**
 * A model list with the default first and the "(not listed)" rule GatewayModelSelect uses: a saved model the list does
 * not hold stays selected. The default model appears once, as the default. Pure.
 */
function ListedModelSelect({
  controlId,
  label,
  value,
  defaultId,
  defaultLabel,
  models,
  status,
  statusText,
  disabled,
  onModel,
}: ListedModelSelectProps): JSX.Element {
  const shown = value === null || value === defaultId ? '' : value;
  const listed = shown === '' || models.some((m) => m.id === shown);
  const hint = `${controlId}-list`;
  return (
    <>
      <FormField
        controlId={controlId}
        label={label}
        className="settings-page__backfill-window"
        describedBy={status === 'ok' ? undefined : hint}
      >
        {(field) => (
          <select
            {...field}
            value={shown}
            disabled={disabled}
            data-testid={controlId}
            onChange={(e) => onModel(e.target.value === '' ? null : e.target.value)}
          >
            <option value="">{defaultLabel}</option>
            {!listed && <option value={shown}>{`${shown}${status === 'ok' ? ' (not listed)' : ''}`}</option>}
            {models
              .filter((m) => m.id !== defaultId)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {optionText(m)}
                </option>
              ))}
          </select>
        )}
      </FormField>
      {status !== 'ok' && (
        <p id={hint} className="settings-page__hint" data-testid={hint} data-status={status}>
          {statusText}
        </p>
      )}
    </>
  );
}

const encodeOpenRouter = (model: OpenRouterMatchingModel): string => `${model.kind}:${model.id}`;
function decodeOpenRouter(value: string): OpenRouterMatchingModel | null {
  const at = value.indexOf(':');
  const kind = value.slice(0, at);
  if (at < 0 || (kind !== 'decision' && kind !== 'chat')) return null;
  return { kind: kind as MatchingKind, id: value.slice(at + 1) };
}

interface OpenRouterMatchingSelectProps {
  value: OpenRouterMatchingModel | null;
  decisionList: AskModelList | null;
  chatList: AskModelList | null;
  disabled: boolean;
  onModel: (model: OpenRouterMatchingModel | null) => void;
}

/**
 * OpenRouter's Matching model (D1): decision models and structured chat models in one list, grouped. The kind is
 * saved with the model, so a model the lists no longer hold stays selected with its stored kind (Review Focus 3).
 */
function OpenRouterMatchingSelect({
  value,
  decisionList,
  chatList,
  disabled,
  onModel,
}: OpenRouterMatchingSelectProps): JSX.Element {
  // The default decision model appears once, as the default, as in ListedModelSelect.
  const decisions = (decisionList?.status === 'ok' ? decisionList.models : []).filter(
    (m) => m.id !== DEFAULT_MATCHING_MODELS.openrouter.id,
  );
  const chats = chatList?.status === 'ok' ? chatList.models : [];
  const own = value?.kind === 'chat' ? chatList : decisionList;
  const isDefault = value === null || (value.id === DEFAULT_MATCHING_MODELS.openrouter.id && value.kind === 'decision');
  const shown = value === null || isDefault ? '' : encodeOpenRouter(value);
  const listed =
    value === null || isDefault || (value.kind === 'chat' ? chats : decisions).some((m) => m.id === value.id);
  const status =
    decisionList === null || chatList === null
      ? 'loading'
      : decisionList.status === 'ok' && chatList.status === 'ok'
        ? 'ok'
        : 'unavailable';
  return (
    <>
      <FormField
        controlId="ai-matching-model"
        label="Matching model"
        className="settings-page__backfill-window"
        describedBy={status === 'ok' ? undefined : 'ai-matching-model-list'}
      >
        {(field) => (
          <select
            {...field}
            value={shown}
            disabled={disabled}
            data-testid="ai-matching-model"
            onChange={(e) => onModel(e.target.value === '' ? null : decodeOpenRouter(e.target.value))}
          >
            <option value="">{`${DEFAULT_MATCHING_MODELS.openrouter.id} (default)`}</option>
            {!listed && value !== null && (
              <option value={shown}>{`${value.id}${own?.status === 'ok' ? ' (not listed)' : ''}`}</option>
            )}
            {decisions.length > 0 && (
              <optgroup label="Decision models">
                {decisions.map((m) => (
                  <option key={m.id} value={encodeOpenRouter({ id: m.id, kind: 'decision' })}>
                    {optionText(m)}
                  </option>
                ))}
              </optgroup>
            )}
            {chats.length > 0 && (
              <optgroup label="Chat models">
                {chats.map((m) => (
                  <option key={m.id} value={encodeOpenRouter({ id: m.id, kind: 'chat' })}>
                    {optionText(m)}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        )}
      </FormField>
      {status !== 'ok' && (
        <p
          id="ai-matching-model-list"
          className="settings-page__hint"
          data-testid="ai-matching-model-list"
          data-status={status}
        >
          {MODEL_LIST_COPY.openrouter[status]}
        </p>
      )}
    </>
  );
}

interface PriorityMatchingSectionProps {
  vendor: AskBackendId;
  on: boolean;
  consent: boolean;
  matchingModels: LlmSettings['matchingModels'];
  shortlistModel: string | null;
  /** The selected cloud vendor's key status; null for Ollama or while unknown. */
  keyStatus: AskKeyStatus | null;
  keyRefusedProvider: AskBackendId | null;
  /** OpenRouter, OpenAI and LLM API: the vendor's decision models, null while they load. */
  decisionList: AskModelList | null;
  /** OpenRouter: its structured chat models, null while they load. */
  chatList: AskModelList | null;
  /** Ollama: the installed models, null while main reads them. */
  ollama: OllamaCatalog | null;
  disabled: boolean;
  onChange: (on: boolean) => void;
  onConsent: (consent: boolean) => void;
  onShortlist: (model: string | null) => void;
  onMatchingModel: (patch: NonNullable<LlmSettingsPatch['matchingModels']>) => void;
  contextSettings: PriorityContextSettings | null;
  onContextChange: (patch: PriorityContextSettingsPatch) => void;
}

/**
 * Inbox priority matching on the selected vendor (D1, D6, D8): the switch, OpenRouter's Shortlist model, the vendor's
 * Matching model, the disclosure that names the vendor, consent for a cloud vendor, and the Slack history choices. A
 * cloud vendor needs its Settings-saved key and consent; Ollama needs neither. Pure.
 */
export function PriorityMatchingSection({
  vendor,
  on,
  consent,
  matchingModels,
  shortlistModel,
  keyStatus,
  keyRefusedProvider,
  decisionList,
  chatList,
  ollama,
  disabled,
  onChange,
  onConsent,
  onShortlist,
  onMatchingModel,
  contextSettings,
  onContextChange,
}: PriorityMatchingSectionProps): JSX.Element {
  const keyed = isLocalVendor(vendor) ? null : vendor;
  const keySaved = keyStatus === 'saved';
  const ready = keyed === null || (keySaved && consent);
  const contextEnabled = on && ready && !disabled && contextSettings !== null;
  const shortlistShown = shortlistModel === null || shortlistModel === DEFAULT_SHORTLIST_MODEL ? '' : shortlistModel;
  const shortlistListed = shortlistShown === '' || Object.hasOwn(PRIORITY_RERANK_MODELS, shortlistShown);
  const decisionStatus = listStatus(decisionList);
  const history = (
    <>
      <label className="settings-page__switch">
        <input
          type="checkbox"
          role="switch"
          checked={contextSettings?.historyEnabled ?? false}
          disabled={!contextEnabled}
          data-testid="ai-priority-history-switch"
          onChange={(event) => onContextChange({ historyEnabled: event.target.checked })}
        />
        Use earlier Slack messages for matching
      </label>
      <label className="settings-page__switch">
        <input
          type="checkbox"
          role="switch"
          checked={contextSettings?.includeSentReplies ?? false}
          disabled={!contextEnabled || !contextSettings?.historyEnabled}
          data-testid="ai-priority-sent-switch"
          onChange={(event) => onContextChange({ includeSentReplies: event.target.checked })}
        />
        Include my sent replies
      </label>
      <p className="settings-page__hint" data-testid="ai-priority-history-disclosure">
        {historyDisclosure(vendor)}
      </p>
      <label className="settings-page__switch">
        <input
          type="checkbox"
          role="switch"
          checked={contextSettings?.teamsHistoryEnabled ?? false}
          disabled={!contextEnabled}
          data-testid="ai-priority-teams-history-switch"
          onChange={(event) => onContextChange({ teamsHistoryEnabled: event.target.checked })}
        />
        Allow earlier Teams messages when Teams matching becomes available
      </label>
      <label className="settings-page__switch">
        <input
          type="checkbox"
          role="switch"
          checked={contextSettings?.teamsIncludeSentReplies ?? false}
          disabled={!contextEnabled || !contextSettings?.teamsHistoryEnabled}
          data-testid="ai-priority-teams-sent-switch"
          onChange={(event) => onContextChange({ teamsIncludeSentReplies: event.target.checked })}
        />
        Allow my sent Teams replies when Teams matching becomes available
      </label>
      <p className="settings-page__hint" data-testid="ai-priority-teams-history-disclosure">
        Teams priority matching is not available yet. Brief saves these choices but sends no Teams messages for
        matching. When matching becomes available, earlier context will be limited to 20 messages from the same direct
        chat or thread within 168 hours before the target. Sent replies need separate consent.
      </p>
    </>
  );
  return (
    <section
      id={PRIORITY_MATCHING_SECTION_ID}
      className="settings-page__ai-group"
      data-testid="ai-priority-entry"
      aria-labelledby="ai-priority-heading"
    >
      <h3 id="ai-priority-heading">Inbox priority matching</h3>
      <label className="settings-page__switch">
        <input
          type="checkbox"
          role="switch"
          checked={on}
          disabled={disabled}
          aria-describedby="ai-priority-matching-disclosure"
          data-testid="ai-priority-matching-switch"
          onChange={(e) => onChange(e.target.checked)}
        />
        {PRIORITY_MATCHING_SWITCH_TEXT}
      </label>
      {vendor === 'openrouter' && (
        <FormField controlId="ai-shortlist-model" label="Shortlist model" className="settings-page__backfill-window">
          {(field) => (
            <select
              {...field}
              value={shortlistShown}
              disabled={disabled}
              data-testid="ai-shortlist-model"
              onChange={(e) => onShortlist(e.target.value === '' ? null : e.target.value)}
            >
              <option value="">{`${PRIORITY_RERANK_MODELS[DEFAULT_SHORTLIST_MODEL]} (default)`}</option>
              {!shortlistListed && <option value={shortlistShown}>{`${shortlistShown} (not listed)`}</option>}
              {Object.entries(PRIORITY_RERANK_MODELS)
                .filter(([id]) => id !== DEFAULT_SHORTLIST_MODEL)
                .map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
            </select>
          )}
        </FormField>
      )}
      {vendor === 'openrouter' ? (
        <OpenRouterMatchingSelect
          value={matchingModels.openrouter}
          decisionList={decisionList}
          chatList={chatList}
          disabled={disabled}
          onModel={(openrouter) => onMatchingModel({ openrouter })}
        />
      ) : vendor === 'anthropic' ? (
        <ListedModelSelect
          controlId="ai-matching-model"
          label="Matching model"
          value={matchingModels.anthropic}
          defaultId={DEFAULT_MATCHING_MODELS.anthropic}
          defaultLabel={`${claudeModelName(DEFAULT_MATCHING_MODELS.anthropic)} (default)`}
          models={ANTHROPIC_PRIORITY_MODELS}
          status="ok"
          statusText=""
          disabled={disabled}
          onModel={(anthropic) => onMatchingModel({ anthropic })}
        />
      ) : vendor === 'ollama' ? (
        <OllamaModelSelect
          controlId="ai-matching-model"
          label="Matching model"
          description="Installed models that can return structured answers."
          saved={matchingModels.ollama}
          models={ollama?.matching ?? []}
          state={ollama?.state ?? null}
          disabled={disabled}
          onModel={(name) => onMatchingModel({ ollama: name })}
        />
      ) : (
        <ListedModelSelect
          controlId="ai-matching-model"
          label="Matching model"
          value={matchingModels[vendor]}
          defaultId={DEFAULT_MATCHING_MODELS[vendor]}
          defaultLabel={`${DEFAULT_MATCHING_MODELS[vendor]} (default)`}
          models={decisionList?.status === 'ok' ? decisionList.models : []}
          status={decisionStatus}
          statusText={
            decisionStatus === 'unavailable' && vendor === 'openai' && !keyUsable(keyStatus)
              ? OPENAI_LIST_NEEDS_KEY
              : decisionStatus === 'ok'
                ? ''
                : MODEL_LIST_COPY[vendor][decisionStatus]
          }
          disabled={disabled}
          onModel={(model) => onMatchingModel(vendor === 'openai' ? { openai: model } : { llmapi: model })}
        />
      )}
      <p
        id="ai-priority-matching-disclosure"
        className="settings-page__hint"
        data-testid="ai-priority-matching-disclosure"
      >
        {matchingDisclosure(vendor, ollama?.state ?? null)}
      </p>
      {keyed === null ? (
        history
      ) : (
        <>
          <label className="settings-page__switch">
            <input
              type="checkbox"
              checked={consent}
              disabled={disabled}
              aria-describedby="ai-priority-matching-disclosure"
              data-testid="ai-priority-consent"
              onChange={(event) => onConsent(event.target.checked)}
            />
            {PRIORITY_CONSENT_TEXT}
          </label>
          <div className="settings-page__ai-indent">{history}</div>
        </>
      )}
      {keyed !== null && keyStatus !== null && !keySaved && (
        <p className="settings-page__hint" data-testid="ai-priority-needs-key">
          {`Matching needs the ${KEY_FIELD_LABEL[keyed]} saved in Settings. A key from Brief's environment does not start background matching.`}
        </p>
      )}
      {keyed !== null && on && keySaved && !consent && (
        <p className="settings-page__hint" data-testid="ai-priority-paused">
          {`Matching waits until you check ${PRIORITY_CONSENT_TEXT}.`}
        </p>
      )}
      {keyRefusedProvider !== null && (
        <p className="settings-page__error" role="alert" data-testid="ai-priority-matching-key-refused">
          {priorityKeyRefusedText(keyRefusedProvider)}
        </p>
      )}
    </section>
  );
}

const UNAVAILABLE_LIST = { status: 'unavailable' } as const;

/**
 * One model list from main for `key`, null while it loads. A response for an earlier key never replaces the current
 * list; a failed read is unavailable. `read` gets the part of the key before the first colon.
 */
function useModelList<T extends AskModelList | LlmapiModelList>(
  key: string | null,
  read: (id: string) => Promise<T>,
): T | null {
  const [state, setState] = useState<{ key: string; list: T } | null>(null);
  const reader = useRef(read);
  useEffect(() => {
    reader.current = read;
  });
  useEffect(() => {
    if (key === null) return;
    let live = true;
    const id = key.split(':')[0] ?? key;
    void Promise.resolve()
      .then(() => reader.current(id))
      .then(
        (list) => {
          if (live) setState({ key, list });
        },
        () => {
          if (live) setState({ key, list: UNAVAILABLE_LIST as T });
        },
      );
    return () => {
      live = false;
    };
  }, [key]);
  return state !== null && state.key === key ? state.list : null;
}

const readAskModels = (id: string): Promise<AskModelList | LlmapiModelList> =>
  id === 'llmapi'
    ? brief().getLlmapiModels()
    : id === 'openrouter'
      ? brief().getOpenRouterModels()
      : brief().getOpenAiModels();
const readDecisionModels = (id: string): Promise<AskModelList> => brief().getDecisionModels(id as DecisionProviderId);
const readStructuredModels = (_id: string): Promise<AskModelList> => brief().getOpenRouterStructuredModels();

/**
 * A list key: OpenAI's lists are read again when its key status changes, once that status is known, and after each
 * key save, replace or removal (`keyRevision`): a replaced key keeps the status `saved` but can be another account.
 */
function listKey(id: CatalogBackend | null, readiness: AskBackendReadiness | null, keyRevision: number): string | null {
  if (id !== 'openai') return id;
  return readiness === null ? null : `openai:${readiness.keyStatus.openai}:${keyRevision}`;
}

/** A failed catalog read: nothing answered, so it reads as not running. */
const OLLAMA_UNREACHABLE: OllamaCatalog = { state: 'not-running', version: null, installed: 0, ask: [], matching: [] };

/**
 * The user's Ollama while it is the vendor: the catalog and whether the app is installed, read when Ollama is
 * selected and again on "Check again" (`refresh`). An older read never replaces a newer one. The read goes through
 * the window's shared catalog, so every Ask question box follows "Check again" without a restart (D10).
 */
function useOllama(selected: boolean): Omit<OllamaControls, 'onOpen' | 'onGet'> {
  const [catalog, setCatalog] = useState<OllamaCatalog | null>(null);
  const [appInstalled, setAppInstalled] = useState(false);
  const [checking, setChecking] = useState(false);
  const latest = useRef(0);
  const read = useCallback((refresh: boolean) => {
    const n = ++latest.current;
    setChecking(true);
    void Promise.all([
      refreshOllamaCatalog(refresh),
      Promise.resolve()
        .then(() => brief().ollamaAppInstalled())
        .catch(() => false),
    ])
      .then(
        ([next, installed]) => {
          if (n !== latest.current) return;
          setCatalog(next);
          setAppInstalled(installed);
        },
        () => {
          if (n === latest.current) setCatalog(OLLAMA_UNREACHABLE);
        },
      )
      .finally(() => {
        if (n === latest.current) setChecking(false);
      });
  }, []);
  useEffect(() => {
    if (selected) read(false);
  }, [selected, read]);
  return { catalog, appInstalled, checking, onCheck: () => read(true) };
}

export function AiSettingsSection({
  section = 'ai-provider',
  focus,
}: {
  section?: 'ai-provider' | 'setup';
  /** `matching` scrolls the Inbox priority matching section into view once the settings load. */
  focus?: 'matching' | undefined;
}): JSX.Element {
  const [settings, setSettings] = useState<LlmSettings | null>(null);
  const [viewed, setViewed] = useState<AskBackendId>();
  const { status: fileStatus, refresh: refreshFiles } = useFileSettings();
  const [contextSettings, setContextSettings] = useState<PriorityContextSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readiness = useAskReadiness();
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState<{ backend: KeyedAskBackendId; text: string } | null>(null);
  // Counts the successful key saves, replaces and removals: main forgets the account's model list on each one.
  const [keyRevision, setKeyRevision] = useState(0);
  // Only read: the status says whether the vendor refused its key; main starts matching again after a key save.
  const matchingStatus = usePriorityMatchingStatus();
  const full = section === 'ai-provider';
  const vendor = full ? (viewed ?? settings?.ask.backend) : settings?.ask.backend;
  const preview = vendor !== settings?.ask.backend;
  const gateway = full && !preview && isCatalogBackend(vendor) ? vendor : null;
  const decisionVendor = full && !preview && isCatalogBackend(vendor) ? vendor : null;

  // Read only the selected vendor's lists.
  const askList = useModelList(listKey(gateway, readiness, keyRevision), readAskModels);
  const decisionList = useModelList(listKey(decisionVendor, readiness, keyRevision), readDecisionModels);
  const chatList = useModelList(
    full && !preview && vendor === 'openrouter' ? 'openrouter' : null,
    readStructuredModels,
  );
  const ollamaState = useOllama(vendor === 'ollama');
  const ollama: OllamaControls = {
    ...ollamaState,
    onOpen: () =>
      void Promise.resolve()
        .then(() => brief().openOllama())
        .catch(noop),
    onGet: () =>
      void Promise.resolve()
        .then(() => brief().getOllama())
        .catch(noop),
  };

  useEffect(() => {
    let live = true;
    void brief()
      .getLlmSettings()
      .then((s) => {
        if (live) {
          setSettings(s);
          setBaseline(s);
        }
      })
      .catch((e: unknown) => {
        if (live) setError(ipcErrorText(e));
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!full) return;
    let live = true;
    void brief()
      .getPriorityContextSettings()
      .then(
        (saved) => {
          if (live) {
            setContextSettings(saved);
            setBaseHistory(saved);
          }
        },
        (cause: unknown) => {
          if (live) setError(ipcErrorText(cause));
        },
      );
    return () => {
      live = false;
    };
  }, [full]);

  // An old Inbox priority matching link: bring the section into view once it exists.
  const loaded = settings !== null;
  useEffect(() => {
    if (!loaded || focus !== 'matching' || !full) return;
    document.getElementById(PRIORITY_MATCHING_SECTION_ID)?.scrollIntoView?.({ block: 'start' });
  }, [loaded, focus, full]);

  const save = useCallback(
    (patch: LlmSettingsPatch) => {
      setBusy(true);
      setError(null);
      // Main returns the merged settings, so the screen shows what was stored
      // rather than what was typed: an unknown model falls back on the way in.
      void brief()
        .setLlmSettings(patch)
        .then((saved) => {
          setSettings(saved);
          setBaseline(saved);
          setConfirmed(false);
          if (full && patch.ask?.backend) void refreshFiles();
        })
        .catch((e: unknown) => setError(ipcErrorText(e)))
        .finally(() => setBusy(false));
    },
    [full, refreshFiles],
  );

  const saveContext = useCallback((patch: PriorityContextSettingsPatch) => {
    setContextSettings((current) => current && { ...current, ...patch });
  }, []);
  const [baseline, setBaseline] = useState<LlmSettings | null>(null);
  const [baseHistory, setBaseHistory] = useState<PriorityContextSettings | null>(null);
  const [vision, setVision] = useState<VisionDraft | null>(null);
  const [visionReset, setVisionReset] = useState(0);
  const [staged, setStaged] = useState<{ action: 'set' | 'remove' | 'empty'; version: string } | null>(null);
  const [reset, setReset] = useState(0);
  const [destination, setDestination] = useState<AskBackendId>();
  const [confirmed, setConfirmed] = useState(false);
  const [stale, setStale] = useState(false);
  const submitting = useRef(false);
  const alertRef = useRef<HTMLParagraphElement>(null);
  const llm = baseline && settings ? providerChanges(baseline, settings) : undefined;
  const history = historyChanges(baseHistory, contextSettings);
  const dirty = !!(llm || history || vision || staged);
  const invalid = staged?.action === 'empty' || !!(vision?.enabled && (!vision.model || staged?.action === 'remove'));
  const canSave = dirty && !invalid && !busy && !stale;
  useEffect(() => {
    if (error) alertRef.current?.focus();
  }, [error]);
  useEffect(() => {
    if (dirty || !confirmed) {
      setConfirmed(false);
      return;
    }
    const timer = setTimeout(() => setConfirmed(false), 2500);
    return () => clearTimeout(timer);
  }, [confirmed, dirty]);
  function clearDraft() {
    setSettings(baseline);
    setContextSettings(baseHistory);
    setStaged(null);
    setReset((n) => n + 1);
    setVision(null);
    setVisionReset((n) => n + 1);
    setError(null);
    setKeyError(null);
    setStale(false);
    setConfirmed(false);
  }
  async function submit(form: HTMLFormElement) {
    if (!baseline || !vendor || !canSave || submitting.current) return;
    const input = form.querySelector<HTMLInputElement>('input[name="provider-key"]');
    const credential =
      staged?.action === 'set'
        ? { action: 'set' as const, key: input?.value ?? '' }
        : staged?.action === 'remove'
          ? { action: 'remove' as const }
          : undefined;
    submitting.current = true;
    setBusy(true);
    setError(null);
    setKeyError(null);
    setConfirmed(false);
    if (input) input.value = '';
    if (staged) {
      setReset((n) => n + 1);
      setStaged(null);
    }
    try {
      const result = await brief().saveProviderSettings({
        vendor,
        active: baseline.ask.backend,
        expected: {
          ...(llm ? { llm: JSON.stringify(baseline) } : {}),
          ...(history ? { history: JSON.stringify(baseHistory) } : {}),
          ...(vision ? { vision: vision.expected } : {}),
          ...(staged ? { key: staged.version } : {}),
        },
        ...(credential ? { credential } : {}),
        ...(llm ? { llm } : {}),
        ...(history ? { history } : {}),
        ...(vision ? { vision: { enabled: vision.enabled, model: vision.model } } : {}),
      });
      if (result.llm) {
        setBaseline(result.llm);
        setSettings(result.llm);
      }
      if (result.history) {
        setBaseHistory(result.history);
        setContextSettings(result.history);
      }
      if (result.saved.includes('key')) {
        await refreshAskReadiness();
        setKeyRevision((n) => n + 1);
      }
      if (result.saved.includes('vision')) {
        setVision(null);
        await refreshFiles();
        setVisionReset((n) => n + 1);
      }
      if (result.error) {
        const labels = { history: 'history', key: 'key', vision: 'vision', llm: 'AI preferences' };
        const summary = result.saved.length ? 'Saved ' + result.saved.map((id) => labels[id]).join(', ') + '. ' : '';
        setStale(result.error === 'stale');
        const issue =
          result.error === 'stale'
            ? 'Settings changed in another window. Review your edits before reloading.'
            : result.error === 'vision'
              ? 'Could not save vision settings. Check the model, key and connection.'
              : result.error === 'key'
                ? 'Could not store the key.'
                : 'Could not save the remaining settings. Check your changes and try again.';
        setError(
          summary +
            issue +
            (credential?.action === 'set' && !result.saved.includes('key') ? ' Enter the key again.' : ''),
        );
      } else setConfirmed(true);
    } catch (cause) {
      if (credential && vendor !== 'ollama') setKeyError({ backend: vendor, text: askKeyErrorText(cause) });
      setError(
        credential ? 'Check the saved settings and re-enter the key if needed.' : 'Could not save changes. Try again.',
      );
    } finally {
      setBusy(false);
      submitting.current = false;
    }
  }

  // A key goes to main once and only statuses come back; readiness is read again so every question box follows.
  const keyAction = useCallback((backend: KeyedAskBackendId, run: () => Promise<unknown>) => {
    setKeyBusy(true);
    setKeyError(null);
    void run()
      .then(() => refreshAskReadiness())
      // After the readiness, so a save that also changes the key status reads the lists once.
      .then(() => setKeyRevision((n) => n + 1))
      .catch((e: unknown) => setKeyError({ backend, text: askKeyErrorText(e) }))
      .finally(() => setKeyBusy(false));
  }, []);

  if (settings === null) {
    return (
      <section className="settings-page__section" data-testid="ai-settings" aria-label="AI provider">
        <p className="settings-page__hint">{error ?? 'Loading…'}</p>
      </section>
    );
  }

  const backend = vendor ?? settings.ask.backend;
  const keyed = isLocalVendor(backend) ? null : backend;
  const keyControls: AskKeyControls = {
    ...(full && keyed && readiness
      ? {
          stage: {
            reset,
            action: staged?.action === 'empty' ? null : (staged?.action ?? null),
            change: (value) => {
              setKeyError(value === 'empty' ? { backend: keyed, text: KEY_REJECTION_TEXT.empty } : null);
              setStaged(
                value
                  ? {
                      action: value,
                      version:
                        staged?.version ?? readiness.keyStatus[keyed] + ':' + (readiness.keyRevision?.[keyed] ?? 0),
                    }
                  : null,
              );
            },
          },
        }
      : {}),
    busy: keyBusy,
    error: keyError?.backend === backend ? keyError.text : null,
    onSave: (b, key) => keyAction(b, () => brief().saveAskKey({ backend: b, key })),
    onRemove: (b) => keyAction(b, () => brief().removeAskKey({ backend: b })),
  };

  const fields = (
    <>
      <AskBackendEntry
        dirty={dirty || stale}
        saveControl={
          <>
            <span role="status">{busy ? 'Saving…' : confirmed ? 'Saved' : dirty ? 'Unsaved changes' : ''}</span>
            <Button type="submit" size="compact" data-testid="ai-provider-save" disabled={!canSave}>
              Save
            </Button>
          </>
        }
        setup={!full}
        activeVendor={settings.ask.backend}
        onActivate={() => {
          if (!dirty && !busy && !stale) save({ ask: { backend } });
        }}
        visionExtra={
          preview ? (
            <section className="settings-page__ai-group">
              <h3>Models for {providerName(backend)}</h3>
              <p>Ask model · {settings.ask.models[backend] || DEFAULT_MODEL_LABEL[backend]}</p>
              <p>Vision model · {fileStatus?.policy?.models?.[backend] || 'Provider default'}</p>
              <p className="settings-note">Activate this vendor to change its models.</p>
            </section>
          ) : (
            <ProviderVision
              key={visionReset}
              onDraft={setVision}
              vendor={backend}
              disabled={busy || keyBusy}
              keyRevision={keyRevision}
            />
          )
        }
        ask={preview ? { ...settings.ask, backend } : settings.ask}
        disabled={busy}
        readiness={readiness}
        keyControls={keyControls}
        ollama={ollama}
        llmapiModels={gateway === 'llmapi' ? (askList as LlmapiModelList | null) : null}
        openRouterModels={gateway === 'openrouter' ? askList : null}
        openAiModels={gateway === 'openai' ? askList : null}
        askExtra={
          <AskPromptField
            value={settings.ask.systemPrompt}
            disabled={busy}
            onChange={(systemPrompt) => setSettings({ ...settings, ask: { ...settings.ask, systemPrompt } })}
            onReset={() =>
              setSettings({ ...settings, ask: { ...settings.ask, systemPrompt: DEFAULT_ASK_SYSTEM_PROMPT } })
            }
            undo={
              baseline && baseline.ask.systemPrompt !== settings.ask.systemPrompt
                ? () => setSettings({ ...settings, ask: { ...settings.ask, systemPrompt: baseline.ask.systemPrompt } })
                : undefined
            }
          />
        }
        // In Settings the tab is a preview. First-run Setup keeps its existing picker.
        onBackend={(next) => {
          if (full && dirty && next !== backend) {
            setDestination(next);
            return;
          }
          setConfirmed(false);
          setKeyError(null);
          setError(null);
          if (full) setViewed(next);
          else save({ ask: { backend: next } });
        }}
        onModel={(b, modelId) => setSettings(editModel(baseline ?? settings, settings, b, modelId))}
        onEffort={(effort) => setSettings({ ...settings, ask: { ...settings.ask, efforts: { llmapi: effort } } })}
      />
      {full && !preview && (
        // The key field's own error and the refusal are about the same key: while the field shows its error, the
        // refusal waits, so one message is on screen.
        <PriorityMatchingSection
          vendor={backend}
          on={settings.priorityMatching}
          consent={settings.priorityMatchingConsent}
          matchingModels={settings.matchingModels}
          shortlistModel={settings.shortlistModel}
          keyStatus={keyed !== null && readiness !== null ? readiness.keyStatus[keyed] : null}
          keyRefusedProvider={
            matchingStatus?.state === 'key-refused' && keyError === null ? matchingStatus.provider : null
          }
          decisionList={decisionVendor !== null ? decisionList : null}
          chatList={vendor === 'openrouter' ? chatList : null}
          ollama={ollama.catalog}
          disabled={busy}
          onChange={(on) => setSettings({ ...settings, priorityMatching: on })}
          onConsent={(priorityMatchingConsent) => setSettings({ ...settings, priorityMatchingConsent })}
          onShortlist={(shortlistModel) => setSettings({ ...settings, shortlistModel })}
          onMatchingModel={(matchingModels) =>
            setSettings({ ...settings, matchingModels: { ...settings.matchingModels, ...matchingModels } })
          }
          contextSettings={contextSettings}
          onContextChange={saveContext}
        />
      )}

      {error !== null && (
        <p role="alert" ref={alertRef} tabIndex={-1} className="settings-page__error">
          {error}
          {stale && (
            <Button
              type="button"
              onClick={() => {
                clearDraft();
                window.location.reload();
              }}
            >
              Discard changes and reload
            </Button>
          )}
        </p>
      )}
      {vision?.enabled && staged?.action === 'remove' && (
        <p role="alert">Keep the key or turn off provider analysis before saving a vision change.</p>
      )}
    </>
  );
  return (
    <section className="settings-page__section" data-testid="ai-settings" aria-label="AI provider">
      {full ? (
        <form
          className="provider-form"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(e.currentTarget);
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
              e.preventDefault();
              if (canSave && !e.repeat) void submit(e.currentTarget);
            }
          }}
        >
          {fields}
        </form>
      ) : (
        fields
      )}
      {full && <ProviderGuard dirty={dirty} busy={busy} clear={clearDraft} />}
      {destination && (
        <DiscardPrompt
          keep={() => setDestination(undefined)}
          discard={() => {
            clearDraft();
            setViewed(destination);
            setDestination(undefined);
          }}
        />
      )}
    </section>
  );
}
