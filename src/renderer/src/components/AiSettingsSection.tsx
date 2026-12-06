/**
 * Settings › Search and Assistant › AI provider (unify-ai-provider D9): one provider for Ask and Inbox priority
 * matching, top to bottom:
 *
 *   Provider  Claude, LLM API, OpenRouter, OpenAI or Bonsai, with one disclosure line, then that provider's key: its
 *             status, and Save key, Replace and Remove (self-contained-mac-install D3). Bonsai has no key.
 *   Ask       the Ask model (LLM API, OpenRouter and OpenAI from main's lists), LLM API's reasoning effort, Bonsai's
 *             local model (self-contained-mac-install D5) and the instructions (D75).
 *   Inbox priority matching  the switch, the decision model (only the provider's decision models) and the background
 *             disclosure. Anthropic and Bonsai serve no decision models: the switch is disabled with a note, and its
 *             saved value stays. Matching counts only the provider's key saved in Settings (unify-ai-provider D5).
 *
 * `section="setup"` (first-run Setup) shows only the provider and its key. A new provider kind adds one id to
 * src/shared/web/askBackends.ts and shows up here.
 *
 * The bodies are pure so each state renders in a test; the section owns the IPC. A save patches only the fields it
 * names (src/main/prefs-store.ts mergeLlm).
 */

import { brief } from '../lib/brief.js';
import { Button } from './ui/button.js';
import { FormField } from './ui/form-field.js';
import { refreshAskReadiness, useAskReadiness, useLocalAskStatus } from '../lib/useAskReadiness.js';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  DEFAULT_LLMAPI_EFFORT,
  DEFAULT_LLMAPI_MODEL,
  DEFAULT_LOCAL_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  type AskFeatureSettings,
  type LlmSettings,
  type LlmSettingsPatch,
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
import {
  DEFAULT_DECISION_MODELS,
  decisionProviderOf,
  providerHasDecisions,
  type DecisionProviderId,
} from '../../../shared/web/decisionProviders.js';
import { BONSAI_MODEL, formatGigabytes, type LocalAskModelStatus } from '../../../shared/web/localAskModels.js';
import {
  AI_PROVIDER_NAME,
  priorityKeyRefusedText,
  priorityUnavailableNote,
} from './priorities/priorityMatchingText.js';
import { usePriorityMatchingStatus } from './priorities/usePriorityMatchingStatus.js';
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

/** A provider without decision models serves Ask alone; the matching section says why matching is off there. */
const cloudHint = (backend: KeyedAskBackendId): string =>
  providerHasDecisions(backend)
    ? `Ask and Inbox priority matching both use this provider. Records they read, personal ones included, are sent to ${RECIPIENT[backend]}. Each question carries your account names, record counts and today's date.`
    : `Ask uses this provider. Records it reads, personal ones included, are sent to ${RECIPIENT[backend]}. Each question carries your account names, record counts and today's date.`;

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
  llmapi: "Ask and matching can't run until a key is saved.",
  openrouter: "Ask and matching can't run until a key is saved.",
  openai: "Ask and matching can't run until a key is saved.",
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

/** What matching sends, and to whom, in the background (inbox-priorities spec). */
export function priorityMatchingDisclosure(provider: DecisionProviderId): string {
  return `Sends each Inbox message's title, text and participants, and your priorities, to ${RECIPIENT[provider]} in the background.`;
}

/** Why the switch can't turn on: matching counts only a key saved in Settings (src/main/priorities/priorityEnabled.ts). */
export function priorityMatchingNeedsKey(provider: DecisionProviderId, status: Exclude<AskKeyStatus, 'saved'>): string {
  const needs = `Needs an ${KEY_FIELD_LABEL[provider]} saved in Settings`;
  return status === 'environment' ? `${needs}; the key from Brief's environment isn't used.` : `${needs}.`;
}

interface PriorityMatchingSwitchProps {
  /** The AI provider. One without decision models (Anthropic, Bonsai) shows the switch disabled with the note. */
  provider: AskBackendId;
  /** The stored preference, `llm.priorityMatching`. */
  on: boolean;
  /** The provider's key status; null while unknown. */
  keyStatus: AskKeyStatus | null;
  disabled: boolean;
  /** True when it says that the provider refused its key (main's `key-refused`); false or absent, it does not. */
  keyRefused?: boolean;
  onChange: (on: boolean) => void;
}

/**
 * The Priority matching switch. Only the provider's key saved in Settings lets it turn on; otherwise it shows off,
 * can't be used and says why, and the stored preference stays as it was. On a provider without decision models it is
 * disabled with the note. While `keyRefused`, it also says that the provider refused the key, as the Priorities page
 * does. Pure.
 */
export function PriorityMatchingSwitch({
  provider,
  on,
  keyStatus,
  disabled,
  keyRefused = false,
  onChange,
}: PriorityMatchingSwitchProps): JSX.Element {
  const decisions = decisionProviderOf(provider);
  const ready = decisions !== null && keyStatus === 'saved';
  const needsKey = decisions !== null && keyStatus !== null && keyStatus !== 'saved' ? keyStatus : null;
  const refused = decisions !== null && keyRefused;
  const describedBy = [
    decisions === null ? 'ai-priority-matching-unavailable' : null,
    needsKey !== null ? 'ai-priority-matching-needs-key' : null,
    refused ? 'ai-priority-matching-key-refused' : null,
  ].filter((id) => id !== null);
  return (
    <div
      className="settings-page__ai-switch"
      data-testid="ai-priority-matching"
      data-state={decisions === null ? 'unavailable' : needsKey !== null ? 'needs-key' : ready && on ? 'on' : 'off'}
    >
      <label className="settings-page__switch">
        <input
          type="checkbox"
          role="switch"
          aria-label={
            decisions === null
              ? undefined
              : `${PRIORITY_MATCHING_SWITCH_TEXT}. ${priorityMatchingDisclosure(decisions)}`
          }
          checked={ready && on}
          disabled={disabled || !ready}
          aria-describedby={describedBy.length > 0 ? describedBy.join(' ') : undefined}
          data-testid="ai-priority-matching-switch"
          // Never a save without a saved key, even from a synthetic click on the disabled control.
          onChange={(e) => {
            if (ready) onChange(e.target.checked);
          }}
        />
        {PRIORITY_MATCHING_SWITCH_TEXT}
      </label>
      {decisions === null ? (
        <p
          id="ai-priority-matching-unavailable"
          className="settings-page__notice"
          data-testid="ai-priority-matching-unavailable"
        >
          {priorityUnavailableNote(provider)}
        </p>
      ) : null}
      {decisions !== null && needsKey !== null ? (
        <p
          id="ai-priority-matching-needs-key"
          className="settings-page__hint"
          data-testid="ai-priority-matching-needs-key"
        >
          {priorityMatchingNeedsKey(decisions, needsKey)}
        </p>
      ) : null}
      {refused ? (
        <p
          id="ai-priority-matching-key-refused"
          className="settings-page__error"
          role="alert"
          data-testid="ai-priority-matching-key-refused"
        >
          {priorityKeyRefusedText(provider)}
        </p>
      ) : null}
    </div>
  );
}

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
                <span data-testid={`${idPrefix}-needed`}>{KEY_NEEDED_TEXT[backend]}</span>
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

const DECISION_LIST_UNAVAILABLE: Record<DecisionProviderId, string> = {
  llmapi: "llmapi.ai's decision model list is unavailable right now.",
  openrouter: "OpenRouter's decision model list is unavailable right now.",
  openai: "OpenAI's decision model list is unavailable right now.",
};

interface DecisionModelSelectProps {
  provider: DecisionProviderId;
  /** The saved decision model; null = the provider's default. */
  value: string | null;
  /** null while main reads the list. */
  list: AskModelList | null;
  /** The provider's key status: OpenAI's list needs a usable key. */
  keyStatus: AskKeyStatus | null;
  disabled: boolean;
  onModel: (modelId: string | null) => void;
}

/**
 * The decision model matching asks (inbox-priorities "The decision model comes from the AI provider"): the provider's
 * default first, then only the models main lists as decision models. A saved choice stays when the list lacks it. Pure.
 */
export function DecisionModelSelect({
  provider,
  value,
  list,
  keyStatus,
  disabled,
  onModel,
}: DecisionModelSelectProps): JSX.Element {
  const fallback = DEFAULT_DECISION_MODELS[provider];
  const models = (list?.status === 'ok' ? list.models : [])
    .filter((m) => m.id !== fallback)
    .sort((a, b) => a.name.localeCompare(b.name));
  const saved = value !== null && value !== fallback ? value : null;
  const listed = saved === null || models.some((m) => m.id === saved);
  const status = list?.status ?? 'loading';
  const listLine =
    status === 'loading'
      ? 'Loading decision models…'
      : status === 'unavailable'
        ? provider === 'openai' && !keyUsable(keyStatus)
          ? "OpenAI's decision model list is unavailable until a key is saved."
          : DECISION_LIST_UNAVAILABLE[provider]
        : list?.status === 'ok' && list.models.length === 0
          ? provider === 'openai'
            ? 'This OpenAI account has no decision model.'
            : `${AI_PROVIDER_NAME[provider]} lists no decision model.`
          : null;
  return (
    <>
      <FormField
        controlId="ai-decision-model"
        label="Decision model"
        className="settings-page__backfill-window"
        describedBy={['ai-decision-model-help', listLine === null ? null : 'ai-decision-model-list']
          .filter((id) => id !== null)
          .join(' ')}
      >
        {(field) => (
          <select
            {...field}
            value={saved ?? ''}
            disabled={disabled}
            data-testid="ai-decision-model"
            onChange={(e) => onModel(e.target.value === '' ? null : e.target.value)}
          >
            <option value="">{`${fallback} (default)`}</option>
            {saved !== null && !listed && (
              <option value={saved}>{`${saved}${status === 'ok' ? ' (not listed)' : ''}`}</option>
            )}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {optionText(m)}
              </option>
            ))}
          </select>
        )}
      </FormField>
      {listLine !== null && (
        <p
          id="ai-decision-model-list"
          className="settings-page__hint"
          data-testid="ai-decision-model-list"
          data-status={status}
        >
          {listLine}
        </p>
      )}
      <p id="ai-decision-model-help" className="settings-page__hint" data-testid="ai-decision-model-help">
        {`Only ${AI_PROVIDER_NAME[provider]} models that answer decisions are listed.`}
      </p>
    </>
  );
}

/** The matching section's id: `?tab=inbox-priority-matching` and `section=matching` scroll it into view. */
export const PRIORITY_MATCHING_SECTION_ID = 'ai-priority-matching-section';

interface PriorityMatchingSectionProps {
  provider: AskBackendId;
  on: boolean;
  keyStatus: AskKeyStatus | null;
  keyRefused: boolean;
  /** The saved decision model of each provider. */
  decisionModels: LlmSettings['decisionModels'];
  /** The provider's decision models, null while main reads them. */
  decisionList: AskModelList | null;
  disabled: boolean;
  onChange: (on: boolean) => void;
  onDecisionModel: (provider: DecisionProviderId, modelId: string | null) => void;
}

/** Inbox priority matching: the switch, the decision model and the background disclosure, or the note. Pure. */
export function PriorityMatchingSection({
  provider,
  on,
  keyStatus,
  keyRefused,
  decisionModels,
  decisionList,
  disabled,
  onChange,
  onDecisionModel,
}: PriorityMatchingSectionProps): JSX.Element {
  const decisions = decisionProviderOf(provider);
  return (
    <section
      id={PRIORITY_MATCHING_SECTION_ID}
      className="settings-page__ai-group"
      data-testid="ai-priority-entry"
      aria-labelledby="ai-priority-heading"
    >
      <h3 id="ai-priority-heading">Inbox priority matching</h3>
      <PriorityMatchingSwitch
        provider={provider}
        on={on}
        keyStatus={keyStatus}
        disabled={disabled}
        keyRefused={keyRefused}
        onChange={onChange}
      />
      {decisions !== null && (
        <>
          <DecisionModelSelect
            provider={decisions}
            value={decisionModels[decisions]}
            list={decisionList}
            keyStatus={keyStatus}
            disabled={disabled}
            onModel={(modelId) => onDecisionModel(decisions, modelId)}
          />
          <p className="settings-page__hint" data-testid="ai-priority-matching-disclosure">
            {priorityMatchingDisclosure(decisions)}
          </p>
        </>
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
  const decisions = full && provider !== undefined ? decisionProviderOf(provider) : null;

  // Read only the selected provider's lists.
  const askList = useModelList(listKey(gateway, readiness, keyRevision), readAskModels);
  const decisionList = useModelList(listKey(decisions, readiness, keyRevision), readDecisionModels);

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
        if (live) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, []);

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
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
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
  const providerKeyStatus = backend === 'llamacpp' ? null : (readiness?.keyStatus[backend] ?? null);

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
          provider={backend}
          on={settings.priorityMatching}
          keyStatus={providerKeyStatus}
          keyRefused={matchingStatus?.state === 'key-refused' && keyError?.backend !== backend}
          decisionModels={settings.decisionModels}
          decisionList={decisionList}
          disabled={busy}
          onChange={(on) => save({ priorityMatching: on })}
          onDecisionModel={(p, modelId) => save({ decisionModels: { [p]: modelId } })}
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
