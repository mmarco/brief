/**
 * Settings › Search and Assistant › AI provider: Ask and Inbox priority matching have independent routes.
 *
 *   Provider  Claude, LLM API, OpenRouter, OpenAI or Bonsai, with one disclosure line, then that provider's key: its
 *             status, and Save key, Replace and Remove (self-contained-mac-install D3). Bonsai has no key.
 *   Ask       the Ask model (LLM API, OpenRouter and OpenAI from main's lists), LLM API's reasoning effort, Bonsai's
 *             local model (self-contained-mac-install D5) and the instructions (D75).
 *   Inbox priority matching  the reranker, classifier, saved keys and two-stage background disclosure. A new
 *             classifier destination remains a draft until the person applies it with consent.
 *
 * `section="setup"` (first-run Setup) shows only the provider and its key. A new provider kind adds one id to
 * src/shared/web/askBackends.ts and shows up here.
 *
 * The bodies are pure so each state renders in a test; the section owns the IPC. A save patches only the fields it
 * names (src/main/prefs-store.ts mergeLlm).
 */

import { brief } from '../lib/brief.js';
import { ipcErrorText } from '../lib/ipcErrorText.js';
import { Button } from './ui/button.js';
import { FormField } from './ui/form-field.js';
import { refreshAskReadiness, useAskReadiness, useLocalAskStatus } from '../lib/useAskReadiness.js';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ANTHROPIC_PRIORITY_MODELS,
  PRIORITY_RERANK_MODELS,
  DEFAULT_LLMAPI_EFFORT,
  DEFAULT_LLMAPI_MODEL,
  DEFAULT_LOCAL_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  type AskFeatureSettings,
  type LlmSettings,
  type LlmSettingsPatch,
  type PriorityClassifierRoute,
  type PriorityRerankerRoute,
} from '../../../shared/web/types.js';
import { DEFAULT_ASK_SYSTEM_PROMPT } from '../../../shared/web/askPrompt.js';
import {
  ASK_BACKEND_IDS,
  ASK_BACKEND_LABELS,
  ASK_KEY_REJECTED_CODES,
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
  type LocalAskStatus,
} from '../../../shared/web/askBackends.js';
import { DECISION_PROVIDER_IDS, type DecisionProviderId } from '../../../shared/web/decisionProviders.js';
import { BONSAI_MODEL, formatGigabytes, type LocalAskModelStatus } from '../../../shared/web/localAskModels.js';
import { priorityKeyRefusedText } from './priorities/priorityMatchingText.js';
import { usePriorityMatchingStatus } from './priorities/usePriorityMatchingStatus.js';
import type { PriorityContextSettings, PriorityContextSettingsPatch } from '../../../shared/web/types/priorities.js';
import '../styles/settings.css';

/** The placeholder in the model box: empty means that backend's own default. */
export const DEFAULT_MODEL_LABEL: Record<AskBackendId, string> = {
  anthropic: 'claude-sonnet-5 (default)',
  llmapi: `${DEFAULT_LLMAPI_MODEL} (default)`,
  openrouter: `${DEFAULT_OPENROUTER_MODEL} (default)`,
  openai: `${DEFAULT_OPENAI_MODEL} (default)`,
  llamacpp: `${DEFAULT_LOCAL_MODEL} (default)`,
};

/** Who receives what Ask and matching send. LLM API and OpenRouter forward to the provider that serves the model. */
const RECIPIENT: Record<KeyedAskBackendId, string> = {
  anthropic: 'Anthropic',
  llmapi: "llmapi.ai and the model's provider",
  openrouter: "OpenRouter and the model's provider",
  openai: 'OpenAI',
};

/** Ask's selection no longer changes either matching destination. */
const cloudHint = (backend: KeyedAskBackendId): string =>
  `Ask uses this provider. Records it reads, personal ones included, are sent to ${RECIPIENT[backend]}. Each question carries your account names, record counts and today's date.`;

/** The provider's one disclosure line, under the provider select. */
export const BACKEND_HINT: Record<AskBackendId, string> = {
  anthropic: cloudHint('anthropic'),
  llmapi: cloudHint('llmapi'),
  openrouter: cloudHint('openrouter'),
  openai: cloudHint('openai'),
  llamacpp:
    "Runs on this computer through llama-server (PrismML llama.cpp): one you already run, or Brief's own with a model it downloads; nothing leaves the device. Slower than Claude: expect minutes per answer.",
};

/** Where the selected cloud backend's key comes from (REV-24, D3); the key itself never reaches the window. */
export const KEY_STATUS_LABEL: Record<AskKeyStatus, string> = {
  saved: 'Key saved',
  environment: "Using the key from Brief's environment",
  missing: 'No key',
  unreadable: "Saved key can't be read on this Mac; save it again",
};

/** What a provider without a usable key means. Anthropic serves no matching. */
export const KEY_NEEDED_TEXT: Record<KeyedAskBackendId, string> = {
  anthropic: "Ask can't run until a key is saved.",
  llmapi: "Ask can't run until a key is saved.",
  openrouter: "Ask can't run until a key is saved.",
  openai: "Ask can't run until a key is saved.",
};

/** The key field's label per cloud backend. */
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

interface AskKeyFieldProps {
  backend: KeyedAskBackendId;
  status: AskKeyStatus;
  disabled: boolean;
  error: string | null;
  /** Absent: only the status shows, with no field or action. */
  onSave?: ((backend: KeyedAskBackendId, key: string) => void) | undefined;
  onRemove?: ((backend: KeyedAskBackendId) => void) | undefined;
  /** Prefix of the field's ids and test ids; `ai-ask-key` by default. */
  idPrefix?: string;
  neededText?: string;
}

/**
 * The provider's key. Saved: "Key saved" with Replace and Remove; Replace opens the field. Otherwise: the status, what a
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
  idPrefix = 'ai-ask-key',
  neededText = KEY_NEEDED_TEXT[backend],
}: AskKeyFieldProps): JSX.Element {
  const input = useRef<HTMLInputElement>(null);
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
    <span data-testid={`${idPrefix}-status`} data-status={status}>
      {KEY_STATUS_LABEL[status]}
    </span>
  );
  const needed = status === 'missing' || status === 'unreadable';
  const errorLine = error ? (
    <p id={`${idPrefix}-error`} className="settings-page__error" role="alert" data-testid={`${idPrefix}-error`}>
      {error}
    </p>
  ) : null;
  const remove =
    onRemove !== undefined && (status === 'saved' || status === 'unreadable') ? (
      <Button
        type="button"
        variant="ghost"
        disabled={disabled}
        data-testid={`${idPrefix}-remove`}
        onClick={() => onRemove(backend)}
      >
        Remove
      </Button>
    ) : null;
  if (onSave === undefined || (status === 'saved' && !replacing))
    return (
      <div className="settings-page__ai-key" data-testid={idPrefix} data-status={status}>
        <p className="settings-page__ai-key-label">{KEY_FIELD_LABEL[backend]}</p>
        <div className="settings-page__ai-key-row">
          <p className="settings-page__ai-key-status">
            {status === 'saved' ? <span aria-hidden="true">✓ </span> : null}
            {statusLine}
            {needed ? (
              <>
                {'. '}
                <span data-testid={`${idPrefix}-needed`}>{neededText}</span>
              </>
            ) : null}
          </p>
          {onSave !== undefined && status === 'saved' ? (
            <Button
              type="button"
              variant="secondary"
              disabled={disabled}
              data-testid={`${idPrefix}-replace`}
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
  return (
    <form
      className="settings-page__ai-key"
      data-testid={idPrefix}
      data-status={status}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <FormField
        controlId={`${idPrefix}-input`}
        label={KEY_FIELD_LABEL[backend]}
        className="settings-page__backfill-window"
        describedBy={[`${idPrefix}-hint`, error ? `${idPrefix}-error` : null].filter((id) => id !== null).join(' ')}
      >
        {(field) => (
          <input
            {...field}
            ref={input}
            type="password"
            autoComplete="off"
            spellCheck={false}
            maxLength={512}
            disabled={disabled}
            placeholder={`Paste your ${KEY_FIELD_LABEL[backend]}`}
            data-testid={`${idPrefix}-input`}
            onInput={(e) => setTyped(e.currentTarget.value !== '')}
          />
        )}
      </FormField>
      <p id={`${idPrefix}-hint`} className="settings-page__hint">
        {statusLine}
        {needed ? (
          <>
            {'. '}
            <span data-testid={`${idPrefix}-needed`}>{KEY_NEEDED_TEXT[backend]}</span>
          </>
        ) : null}
      </p>
      <div className="settings-page__ai-key-row">
        <Button type="submit" disabled={disabled || !typed} data-testid={`${idPrefix}-save`}>
          Save key
        </Button>
        {replacing ? (
          <Button
            type="button"
            variant="secondary"
            disabled={disabled}
            data-testid={`${idPrefix}-cancel`}
            onClick={() => setReplacing(false)}
          >
            Cancel
          </Button>
        ) : null}
        {remove}
      </div>
      {errorLine}
    </form>
  );
}

/** The key field's state and actions, owned by the section. */
export interface AskKeyControls {
  errorFor?: (backend: KeyedAskBackendId) => string | null;
  busy: boolean;
  error: string | null;
  onSave: (backend: KeyedAskBackendId, key: string) => void;
  onRemove: (backend: KeyedAskBackendId) => void;
}

export const LOCAL_STATUS_LABEL: Record<LocalAskStatus, string> = {
  ready: 'llama-server is running and the model is ready.',
  loading: 'llama-server is loading the model.',
  'not-running': 'llama-server is not running on this computer. Start it as docs/BUILD.md describes.',
};

/** What the local model is doing, beside Bonsai (D5). A server Brief does not manage keeps the three llama-server lines. */
export function localModelText(status: LocalAskModelStatus): string {
  const name = BONSAI_MODEL.name;
  if (!status.managed) {
    if (status.state === 'external')
      return "llama-server is running on this computer and the model is ready. Brief didn't start it and won't stop it.";
    if (status.state === 'ready' || status.state === 'loading' || status.state === 'not-running')
      return LOCAL_STATUS_LABEL[status.state];
  }
  switch (status.state) {
    case 'external':
      return "llama-server is running on this computer and the model is ready. Brief didn't start it and won't stop it.";
    case 'not-downloaded':
      return `${name} isn't downloaded yet. Brief can download it and run it on this Mac with its own llama-server.`;
    case 'downloading':
      return `Downloading ${name}.`;
    case 'verifying':
      return `Checking the downloaded ${name} file.`;
    case 'verify-failed':
      return `${name} failed verification, so Brief won't load it.`;
    case 'starting':
      return "Starting Brief's local server.";
    case 'loading':
      return "Brief's local server is loading the model.";
    case 'ready':
      return "Brief's local server is running and the model is ready.";
    case 'not-running':
      return "Brief's local server is not running.";
  }
}

/** Settings' local model actions; each goes to main once and the status is read again. */
export interface LocalModelControls {
  onDownload: () => void;
  onCancel: () => void;
  onUseFound: () => void;
  onStart: () => void;
}

const percent = (p: { done: number; total: number }): number =>
  p.total > 0 ? Math.min(100, Math.floor((p.done / p.total) * 100)) : 0;

/**
 * The local model's status and its one next step (D5): Download (with the size, the disk it needs and the memory it
 * takes, named before anything downloads), Cancel while downloading, Retry after a failure, Use found file, and Start
 * after Brief's own server stopped. A server Brief does not manage gets no action. Pure.
 */
export function LocalModelPanel({
  status,
  disabled,
  onDownload,
  onCancel,
  onUseFound,
  onStart,
}: { status: LocalAskModelStatus; disabled: boolean } & LocalModelControls): JSX.Element {
  const { state, managed, progress, foundPath, error } = status;
  const total = progress?.total ?? BONSAI_MODEL.bytes;
  const offerDownload = managed && (state === 'not-downloaded' || state === 'verify-failed');
  const partial = state === 'not-downloaded' && progress !== null && progress.done > 0 ? progress.done : 0;
  const downloadLabel =
    error !== null || state === 'verify-failed'
      ? 'Retry'
      : partial > 0
        ? 'Resume download'
        : `Download (${formatGigabytes(total)})`;
  return (
    <div
      className="settings-page__hint"
      data-testid="ai-ask-local-status"
      data-status={state}
      data-managed={managed ? 'true' : 'false'}
    >
      <p>{localModelText(status)}</p>
      {offerDownload && (
        <>
          <p data-testid="ai-local-needs">
            {`${BONSAI_MODEL.name} is about ${formatGigabytes(total)} and needs ${formatGigabytes(total - partial)} of free disk space${partial > 0 ? ` to finish (${formatGigabytes(partial)} is already downloaded)` : ''}.`}
          </p>
          <p data-testid="ai-local-memory">
            {`While Bonsai is selected, the model stays in this Mac's memory: about ${formatGigabytes(total)}, plus room for long questions. It was tested on a Mac with 32 GB.`}
          </p>
        </>
      )}
      {managed && state !== 'verify-failed' && foundPath !== null && (state === 'not-downloaded' || offerDownload) && (
        <p data-testid="ai-local-found">{`Found a copy at ${foundPath}. Brief can check it and use it in place.`}</p>
      )}
      {(state === 'downloading' || state === 'verifying') && progress !== null && (
        <p data-testid="ai-local-progress">
          <progress max={100} value={percent(progress)} />{' '}
          {state === 'downloading'
            ? `${formatGigabytes(progress.done)} of ${formatGigabytes(progress.total)} (${percent(progress)}%)`
            : `Checking the file: ${percent(progress)}%`}
        </p>
      )}
      {error !== null && (
        <p role="alert" className="settings-page__error" data-testid="ai-local-error">
          {error}
        </p>
      )}
      {offerDownload && (
        <Button type="button" disabled={disabled} data-testid="ai-local-download" onClick={onDownload}>
          {downloadLabel}
        </Button>
      )}
      {offerDownload && foundPath !== null && (
        <Button
          type="button"
          variant="secondary"
          disabled={disabled}
          data-testid="ai-local-use-found"
          onClick={onUseFound}
        >
          Use found file
        </Button>
      )}
      {managed && state === 'downloading' && (
        <Button type="button" variant="secondary" disabled={disabled} data-testid="ai-local-cancel" onClick={onCancel}>
          Cancel
        </Button>
      )}
      {managed && state === 'not-running' && (
        <Button type="button" disabled={disabled} data-testid="ai-local-start" onClick={onStart}>
          Start
        </Button>
      )}
    </div>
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
  const listStatus = `ai-ask-${backend}-list`;
  const status = list?.status ?? 'loading';
  function modelLabel(id: string): string {
    const model = backend === 'openrouter' ? openRouterCerebrasModel(id) : null;
    return model === null ? id : `${model} via Cerebras`;
  }
  return (
    <>
      <FormField
        controlId={modelControl}
        label="Ask model"
        className="settings-page__backfill-window"
        describedBy={status === 'ok' ? undefined : listStatus}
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
        <p id={listStatus} className="settings-page__hint" data-testid={listStatus} data-status={status}>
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
  setup?: boolean;
  ask: AskFeatureSettings;
  disabled: boolean;
  /** For the local backend: the local model's state (D5), null while unknown. */
  localStatus: LocalAskModelStatus | null;
  /** The local model's actions; absent, only the status shows. */
  localControls?: LocalModelControls | undefined;
  /** For LLM API: the gateway's model list, null while it loads. */
  llmapiModels: LlmapiModelList | null;
  /** For OpenRouter: the public list, null while it loads. */
  openRouterModels?: AskModelList | null;
  /** For OpenAI: the account's chat models, null while main reads them. */
  openAiModels?: AskModelList | null;
  /** Whether each cloud backend's key is set and where it comes from; null or absent while unknown. */
  readiness?: AskBackendReadiness | null | undefined;
  /** The key field's state and actions; absent, only the status shows. */
  keyControls?: AskKeyControls | undefined;
  /** Shown at the end of the Ask section: the instructions. */
  askExtra?: ReactNode;
  onBackend: (backend: AskBackendId) => void;
  onModel: (backend: AskBackendId, modelId: string | null) => void;
  onEffort: (effort: LlmapiEffort | null) => void;
}

const noop = (): void => undefined;

/** The provider with its disclosure and key, then the Ask section: its model, effort and local model. Pure. */
export function AskBackendEntry({
  setup = false,
  ask,
  disabled,
  localStatus,
  localControls,
  llmapiModels,
  openRouterModels = null,
  openAiModels = null,
  readiness,
  keyControls,
  askExtra,
  onBackend,
  onModel,
  onEffort,
}: AskBackendProps): JSX.Element {
  const savedKeyBackend = ask.backend === 'llamacpp' ? null : ask.backend;
  const gateway =
    ask.backend === 'llmapi' || ask.backend === 'openrouter' || ask.backend === 'openai' ? ask.backend : null;
  const keyStatus = savedKeyBackend && readiness ? readiness.keyStatus[savedKeyBackend] : null;
  const [draft, setDraft] = useState(ask.models[ask.backend] ?? '');
  useEffect(() => setDraft(ask.models[ask.backend] ?? ''), [ask.backend, ask.models]);
  const localPanel = ask.backend === 'llamacpp' && localStatus !== null && (
    <LocalModelPanel
      status={localStatus}
      disabled={disabled}
      onDownload={localControls?.onDownload ?? noop}
      onCancel={localControls?.onCancel ?? noop}
      onUseFound={localControls?.onUseFound ?? noop}
      onStart={localControls?.onStart ?? noop}
    />
  );
  return (
    <>
      <div className="settings-page__ai-entry" data-testid="ai-entry-ask">
        {ask.unavailableBackend !== undefined && (
          <p className="settings-page__hint" data-testid="ai-ask-backend-unavailable">
            The saved choice “{ask.unavailableBackend}” is not available in this version; Ask uses Claude.
          </p>
        )}
        <FormField
          controlId="ai-ask-backend"
          label="Provider"
          className="settings-page__backfill-window"
          describedBy="ai-ask-backend-hint"
        >
          {(field) => (
            <select
              {...field}
              value={ask.backend}
              disabled={disabled}
              data-testid="ai-ask-backend"
              onChange={(e) => onBackend(e.target.value as AskBackendId)}
            >
              {ASK_BACKEND_IDS.map((id) => (
                <option key={id} value={id}>
                  {ASK_BACKEND_LABELS[id]}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <p id="ai-ask-backend-hint" className="settings-page__hint" data-testid="ai-ask-backend-hint">
          {BACKEND_HINT[ask.backend]}
        </p>
        {savedKeyBackend !== null && keyStatus !== null ? (
          <AskKeyField
            key={savedKeyBackend}
            backend={savedKeyBackend}
            status={keyStatus}
            disabled={disabled || (keyControls?.busy ?? false)}
            error={keyControls?.error ?? null}
            onSave={keyControls?.onSave}
            onRemove={keyControls?.onRemove}
          />
        ) : null}
        {ask.backend === 'openrouter' && (
          <p className="settings-page__hint">
            <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer">
              Create an OpenRouter key
            </a>
            {' · '}
            <a href="https://openrouter.ai/models" target="_blank" rel="noreferrer">
              Browse OpenRouter models
            </a>
          </p>
        )}
        {setup && localPanel}
      </div>
      {!setup && (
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
          ) : (
            <FormField controlId="ai-ask-model" label="Ask model" className="settings-page__backfill-window">
              {(field) => (
                <input
                  {...field}
                  type="text"
                  value={draft}
                  disabled={disabled}
                  placeholder={DEFAULT_MODEL_LABEL[ask.backend]}
                  data-testid="ai-ask-model"
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => {
                    const next = draft.trim() === '' ? null : draft.trim();
                    if (next !== ask.models[ask.backend]) onModel(ask.backend, next);
                  }}
                />
              )}
            </FormField>
          )}
          {localPanel}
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
  /** Absent: no Save button (the section saves another way). */
  onSave?: (() => void) | undefined;
}

/** The instructions Ask sends with every question (D75), with Restore default and Save. Pure. */
export function AskPromptField({ value, disabled, onChange, onReset, onSave }: PromptProps): JSX.Element {
  const isDefault = value.trim() === DEFAULT_ASK_SYSTEM_PROMPT.trim();
  return (
    <div className="settings-page__ai-prompt">
      <FormField
        controlId="ai-ask-prompt"
        label="Ask instructions"
        className="settings-page__backfill-window"
        description="Sent with every question, after Brief's fixed rules for tools and citations, which you cannot edit away."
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

interface PriorityMatchingSectionProps {
  on: boolean;
  reranker: PriorityRerankerRoute;
  classifier: PriorityClassifierRoute;
  consent: boolean;
  askBackend: AskBackendId;
  readiness: AskBackendReadiness | null;
  keyControls: AskKeyControls;
  keyRefusedProvider: AskBackendId | null;
  classifierList: AskModelList | null;
  disabled: boolean;
  onChange: (on: boolean) => void;
  onReranker: (route: PriorityRerankerRoute) => void;
  onClassifier: (route: PriorityClassifierRoute, consent?: boolean) => void;
  onConsent: (consent: boolean) => void;
  contextSettings: PriorityContextSettings | null;
  onContextChange: (patch: PriorityContextSettingsPatch) => void;
}

const CLASSIFIER_DEFAULTS = {
  decision: { llmapi: 'jev-latest', openrouter: '~typesafe/jev-latest', openai: 'gpt-6-luna' },
  chat: { anthropic: 'claude-sonnet-5', openrouter: 'z-ai/glm-5.3' },
} as const;

/** Inbox matching has its own two routes, key controls and disclosure. */
export function PriorityMatchingSection({
  on,
  reranker,
  classifier,
  consent,
  askBackend,
  readiness,
  keyControls,
  keyRefusedProvider,
  classifierList,
  disabled,
  onChange,
  onReranker,
  onClassifier,
  onConsent,
  contextSettings,
  onContextChange,
}: PriorityMatchingSectionProps): JSX.Element {
  const [pendingClassifier, setPendingClassifier] = useState<PriorityClassifierRoute | null>(null);
  const shownClassifier = pendingClassifier ?? classifier;
  const draftDecisionList = useModelList(
    pendingClassifier?.kind === 'decision' ? listKey(pendingClassifier.provider, readiness, 0) : null,
    readDecisionModels,
  );
  const draftChatList = useModelList(
    pendingClassifier?.kind === 'chat' && pendingClassifier.provider === 'openrouter' ? 'openrouter' : null,
    readStructuredModels,
  );
  const shownList =
    pendingClassifier === null
      ? classifierList
      : pendingClassifier.kind === 'decision'
        ? draftDecisionList
        : draftChatList;
  const selectClassifier = (route: PriorityClassifierRoute): void => {
    if (route.provider !== classifier.provider) setPendingClassifier(route);
    else {
      setPendingClassifier(null);
      onClassifier(route);
    }
  };
  const rerankerKey = readiness?.keyStatus[reranker.provider] ?? null;
  const classifierKey = readiness?.keyStatus[classifier.provider] ?? null;
  const ready = rerankerKey === 'saved' && classifierKey === 'saved' && consent;
  const contextEnabled = on && ready && !disabled && contextSettings !== null;
  const classifierProviders =
    shownClassifier.kind === 'decision' ? DECISION_PROVIDER_IDS : (['openrouter', 'anthropic'] as const);
  const listedModels =
    shownClassifier.kind === 'chat' && shownClassifier.provider === 'anthropic'
      ? ANTHROPIC_PRIORITY_MODELS
      : shownList?.status === 'ok'
        ? shownList.models
        : [];
  const modelListed = listedModels.some((model) => model.id === shownClassifier.model);
  const matchingProviders = [...new Set([reranker.provider, shownClassifier.provider])].filter((p) => p !== askBackend);
  const summaryDisclosure =
    askBackend === 'llmapi' || askBackend === 'openrouter' || askBackend === 'openai'
      ? `In Prioritized Inbox, Brief also sends longer message text in batches to ${RECIPIENT[askBackend]} through your Assistant model to summarize each row.`
      : 'Row summaries are available when the Assistant provider is LLM API, OpenRouter or OpenAI.';
  const matchingDisclosure = `The reranker sends each eligible message's title, text, participants, and up to 2 allowed earlier excerpts with your priority text to ${RECIPIENT[reranker.provider]}. The classifier sends shortlisted targets, their allowed earlier context and your priorities to ${RECIPIENT[shownClassifier.provider]}. OpenRouter forwards requests to the providers of the selected models. Both stages run in the background; personal and work messages use the same rule. ${summaryDisclosure}`;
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
      <FormField controlId="ai-reranker-provider" label="Reranker provider" className="settings-page__backfill-window">
        {(field) => (
          <select
            {...field}
            value={reranker.provider}
            disabled={disabled}
            onChange={noop}
            data-testid="ai-reranker-provider"
          >
            <option value="openrouter">OpenRouter</option>
          </select>
        )}
      </FormField>
      <FormField controlId="ai-reranker-model" label="Reranker model" className="settings-page__backfill-window">
        {(field) => (
          <select
            {...field}
            value={reranker.model}
            disabled={disabled}
            data-testid="ai-reranker-model"
            onChange={(e) => onReranker({ provider: 'openrouter', model: e.target.value })}
          >
            {Object.entries(PRIORITY_RERANK_MODELS).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        )}
      </FormField>
      <FormField controlId="ai-classifier-kind" label="Classifier type" className="settings-page__backfill-window">
        {(field) => (
          <select
            {...field}
            value={shownClassifier.kind}
            disabled={disabled}
            data-testid="ai-classifier-kind"
            onChange={(e) =>
              selectClassifier(
                e.target.value === 'chat'
                  ? { provider: 'openrouter', kind: 'chat', model: CLASSIFIER_DEFAULTS.chat.openrouter }
                  : { provider: 'openrouter', kind: 'decision', model: CLASSIFIER_DEFAULTS.decision.openrouter },
              )
            }
          >
            <option value="decision">Decision</option>
            <option value="chat">Structured chat</option>
          </select>
        )}
      </FormField>
      <FormField
        controlId="ai-classifier-provider"
        label="Classifier provider"
        className="settings-page__backfill-window"
      >
        {(field) => (
          <select
            {...field}
            value={shownClassifier.provider}
            disabled={disabled}
            data-testid="ai-classifier-provider"
            onChange={(e) => {
              const provider = e.target.value;
              if (
                shownClassifier.kind === 'decision' &&
                (provider === 'llmapi' || provider === 'openrouter' || provider === 'openai')
              )
                selectClassifier({ kind: 'decision', provider, model: CLASSIFIER_DEFAULTS.decision[provider] });
              if (shownClassifier.kind === 'chat' && (provider === 'openrouter' || provider === 'anthropic'))
                selectClassifier({ kind: 'chat', provider, model: CLASSIFIER_DEFAULTS.chat[provider] });
            }}
          >
            {classifierProviders.map((provider) => (
              <option key={provider} value={provider}>
                {ASK_BACKEND_LABELS[provider]}
              </option>
            ))}
          </select>
        )}
      </FormField>
      <FormField controlId="ai-classifier-model" label="Classifier model" className="settings-page__backfill-window">
        {(field) => (
          <select
            {...field}
            value={shownClassifier.model}
            disabled={disabled}
            data-testid="ai-classifier-model"
            onChange={(e) => selectClassifier({ ...shownClassifier, model: e.target.value } as PriorityClassifierRoute)}
          >
            {!modelListed && (
              <option value={shownClassifier.model}>
                {shownClassifier.model}
                {shownList?.status === 'ok' ? ' (not listed)' : ''}
              </option>
            )}
            {listedModels.map((model) => (
              <option key={model.id} value={model.id}>
                {optionText(model)}
              </option>
            ))}
          </select>
        )}
      </FormField>
      {pendingClassifier !== null && (
        <div className="settings-page__hint" data-testid="ai-classifier-pending">
          <p>The new classifier destination is ready to apply. The saved route stays in use until you approve it.</p>
          <Button
            type="button"
            disabled={disabled}
            data-testid="ai-classifier-apply"
            onClick={() => {
              onClassifier(pendingClassifier, true);
              setPendingClassifier(null);
            }}
          >
            Apply destination and allow matching
          </Button>
          <Button type="button" variant="secondary" disabled={disabled} onClick={() => setPendingClassifier(null)}>
            Cancel
          </Button>
        </div>
      )}
      {matchingProviders.map((provider) => (
        <AskKeyField
          key={provider}
          idPrefix={`ai-matching-${provider}-key`}
          neededText="Priority matching needs this key saved in Settings."
          backend={provider}
          status={readiness?.keyStatus[provider] ?? 'missing'}
          disabled={disabled || keyControls.busy}
          error={keyControls.errorFor?.(provider) ?? null}
          onSave={keyControls.onSave}
          onRemove={keyControls.onRemove}
        />
      ))}
      {(rerankerKey !== 'saved' || classifierKey !== 'saved') && (
        <p className="settings-page__hint" data-testid="ai-priority-needs-key">
          Save keys for both selected providers in Settings before matching can run. Environment keys do not start
          background matching.
        </p>
      )}
      {keyRefusedProvider !== null && (
        <p className="settings-page__error" role="alert" data-testid="ai-priority-matching-key-refused">
          {priorityKeyRefusedText(keyRefusedProvider)}
        </p>
      )}
      <p
        id="ai-priority-matching-disclosure"
        className="settings-page__hint"
        data-testid="ai-priority-matching-disclosure"
      >
        {matchingDisclosure}
      </p>
      <label className="settings-page__switch">
        <input
          type="checkbox"
          checked={consent}
          disabled={disabled || pendingClassifier !== null}
          aria-describedby="ai-priority-matching-disclosure"
          data-testid="ai-priority-consent"
          onChange={(event) => onConsent(event.target.checked)}
        />
        Allow these two background matching stages
      </label>
      {!ready && on && (
        <p className="settings-page__hint" data-testid="ai-priority-paused">
          Matching waits for your acceptance and saved keys.
        </p>
      )}
      <label className="settings-page__switch">
        <input
          type="checkbox"
          role="switch"
          checked={contextSettings?.historyEnabled ?? false}
          disabled={!contextEnabled}
          data-testid="ai-priority-history-switch"
          onChange={(event) => onContextChange({ historyEnabled: event.target.checked })}
        />
        Use earlier Slack messages for priority matching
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
        {`When enabled, Brief can send up to 20 earlier Slack messages from the same thread or unthreaded one-to-one DM to both matching stages with each incoming target and your priorities. The history covers the 168 hours before the target. Include my sent replies adds your outgoing turns. Brief scores only the target.`}
      </p>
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

export function AiSettingsSection({
  section = 'ai-provider',
  focus,
}: {
  section?: 'ai-provider' | 'setup';
  /** `matching` scrolls the Inbox priority matching section into view once the settings load. */
  focus?: 'matching' | undefined;
}): JSX.Element {
  const [settings, setSettings] = useState<LlmSettings | null>(null);
  const [contextSettings, setContextSettings] = useState<PriorityContextSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readiness = useAskReadiness();
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState<{ backend: KeyedAskBackendId; text: string } | null>(null);
  // Counts the successful key saves, replaces and removals: main forgets the account's model list on each one.
  const [keyRevision, setKeyRevision] = useState(0);
  // Only read: the status says whether the provider refused its key; main starts matching again after a key save.
  const matchingStatus = usePriorityMatchingStatus();
  const provider = settings?.ask.backend;
  const local = provider === 'llamacpp';
  const full = section === 'ai-provider';
  const gateway =
    full && (provider === 'llmapi' || provider === 'openrouter' || provider === 'openai') ? provider : null;
  const classifier = settings?.priorityClassifier;
  const classifierDecision = full && classifier?.kind === 'decision' ? classifier.provider : null;
  const classifierChat =
    full && classifier?.kind === 'chat' && classifier.provider === 'openrouter' ? 'openrouter' : null;

  // Read only the selected provider's lists.
  const askList = useModelList(listKey(gateway, readiness, keyRevision), readAskModels);
  const decisionList = useModelList(listKey(classifierDecision, readiness, keyRevision), readDecisionModels);
  const chatList = useModelList(listKey(classifierChat, readiness, keyRevision), readStructuredModels);

  // The local model's status: read only while Bonsai is selected, and again after each action.
  const localModel = useLocalAskStatus(local);
  const localAction = (run: () => Promise<void>): void => {
    void Promise.resolve()
      .then(run)
      .catch(() => undefined)
      .finally(localModel.refresh);
  };
  const localControls: LocalModelControls = {
    onDownload: () => localAction(() => brief().downloadLocalAskModel()),
    onCancel: () => localAction(() => brief().cancelLocalAskModel()),
    onUseFound: () => localAction(() => brief().useFoundLocalAskModel()),
    onStart: () => localAction(() => brief().startLocalAskModel()),
  };

  useEffect(() => {
    let live = true;
    void brief()
      .getLlmSettings()
      .then((s) => {
        if (live) setSettings(s);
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
          if (live) setContextSettings(saved);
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

  const save = useCallback((patch: LlmSettingsPatch) => {
    setBusy(true);
    setError(null);
    // Main returns the merged settings, so the screen shows what was stored
    // rather than what was typed: an unknown model falls back on the way in.
    void brief()
      .setLlmSettings(patch)
      .then(setSettings)
      .catch((e: unknown) => setError(ipcErrorText(e)))
      .finally(() => setBusy(false));
  }, []);

  const saveContext = useCallback((patch: PriorityContextSettingsPatch) => {
    setBusy(true);
    setError(null);
    void brief()
      .setPriorityContextSettings(patch)
      .then(setContextSettings)
      .catch((cause: unknown) => setError(ipcErrorText(cause)))
      .finally(() => setBusy(false));
  }, []);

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

  const backend = settings.ask.backend;
  const keyControls: AskKeyControls = {
    busy: keyBusy,
    error: keyError?.backend === backend ? keyError.text : null,
    onSave: (b, key) => keyAction(b, () => brief().saveAskKey({ backend: b, key })),
    onRemove: (b) => keyAction(b, () => brief().removeAskKey({ backend: b })),
  };

  return (
    <section className="settings-page__section" data-testid="ai-settings" aria-label="AI provider">
      <AskBackendEntry
        setup={!full}
        ask={settings.ask}
        disabled={busy}
        localStatus={localModel.status}
        localControls={localControls}
        readiness={readiness}
        keyControls={keyControls}
        llmapiModels={gateway === 'llmapi' ? (askList as LlmapiModelList | null) : null}
        openRouterModels={gateway === 'openrouter' ? askList : null}
        openAiModels={gateway === 'openai' ? askList : null}
        askExtra={
          <AskPromptField
            value={settings.ask.systemPrompt}
            disabled={busy}
            onChange={(systemPrompt) => setSettings({ ...settings, ask: { ...settings.ask, systemPrompt } })}
            onReset={() => save({ ask: { systemPrompt: DEFAULT_ASK_SYSTEM_PROMPT } })}
            onSave={() => save({ ask: { systemPrompt: settings.ask.systemPrompt } })}
          />
        }
        onBackend={(next) => {
          setKeyError(null);
          save({ ask: { backend: next } });
        }}
        onModel={(b, modelId) => save({ ask: { models: { [b]: modelId } } })}
        onEffort={(effort) => save({ ask: { efforts: { llmapi: effort } } })}
      />
      {full && (
        // The key field's own error and the refusal are about the same key: while the field shows its error, the
        // refusal waits, so one message is on screen.
        <PriorityMatchingSection
          on={settings.priorityMatching}
          reranker={settings.priorityReranker}
          classifier={settings.priorityClassifier}
          consent={settings.priorityMatchingConsent}
          askBackend={backend}
          readiness={readiness}
          keyControls={{
            ...keyControls,
            errorFor: (provider) => (provider === keyError?.backend ? keyError.text : null),
          }}
          keyRefusedProvider={
            matchingStatus?.state === 'key-refused' && keyError === null ? matchingStatus.provider : null
          }
          classifierList={settings.priorityClassifier.kind === 'decision' ? decisionList : chatList}
          disabled={busy}
          onChange={(on) => save({ priorityMatching: on })}
          onReranker={(priorityReranker) => save({ priorityReranker })}
          onClassifier={(priorityClassifier, consent) =>
            save({ priorityClassifier, ...(consent === undefined ? {} : { priorityMatchingConsent: consent }) })
          }
          onConsent={(priorityMatchingConsent) => save({ priorityMatchingConsent })}
          contextSettings={contextSettings}
          onContextChange={saveContext}
        />
      )}

      {error !== null && (
        <p role="alert" className="settings-page__error">
          {error}
        </p>
      )}
    </section>
  );
}
