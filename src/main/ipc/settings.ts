/** Settings requests (ipc-boundary spec): preferences, first-run Setup's choices, per-feature LLM settings, the cloud Ask keys, the local model (its status and Brief's own download and server), llmapi.ai's model list and allowlisted external links. */
import { addRecentEmoji, readPrefs, updatePrefs, updateSetup } from '../prefs-store.js';
import { isAllowedExternalUrl } from '../externalUrls.js';
import { DEFAULT_LLM_SETTINGS, type LlmSettings } from '../../shared/web/types.js';
import { DECISION_PROVIDER_IDS, type DecisionProviderId } from '../../shared/web/decisionProviders.js';
import type { OpenAiModels } from '../../llm/openAiModels.js';
import type { AskBackendReadiness, AskModelList, LlmapiModelList } from '../../shared/web/askBackends.js';
import { askBackendKeyPresent } from '../../llm/askRoute.js';
import type { AskKeyStore } from '../askKeys.js';
import type { LocalAskModel } from '../localAskModel.js';
import type { DomainHandlers } from './registry.js';
import type { SourceKind } from '../../shared/web/sourceDescriptors.js';
import type { AllowedBackfillDays } from '../../shared/web/backfillWindow.js';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type SettingsRequest = keyof ReturnType<typeof createSettingsIpc>;

export interface SettingsIpcDeps {
  prefsPath: () => string;
  /** The local model (self-contained-mac-install D5): Brief's own download and llama-server, or the user's server. */
  localAskModel: Pick<LocalAskModel, 'refresh' | 'download' | 'cancel' | 'useFound' | 'start' | 'stop'>;
  /** llmapi.ai's public model list (src/llm/llmapiModels.ts); never sends the key. */
  llmapiModels: () => Promise<LlmapiModelList>;
  /** OpenRouter's public model list. The request carries no credentials. */
  openRouterModels: () => Promise<AskModelList>;
  /** The decision models one provider serves (unify-ai-provider D7). */
  decisionModels: (provider: DecisionProviderId) => Promise<AskModelList>;
  /** The OpenAI account's Ask models, read with the key main holds; reset on every key save or removal. */
  openAiModels: Pick<OpenAiModels, 'askModels' | 'reset'>;
  /** Ask's keys (self-contained-mac-install D3): saved in Settings, else Brief's environment. Never returned. */
  askKeys: Pick<AskKeyStore, 'resolveRouterEnv' | 'keyStatus' | 'save' | 'remove'>;
  openExternal: (url: string) => Promise<void>;
  /** The Ask selection or a key changed: Group suggestions re-check readiness and consent (refresh-people-and-suggest-groups D3). */
  onAskSettingsChanged?: () => void;
  /**
   * A provider's key was saved, replaced or removed, or the provider, a decision model or `llm.priorityMatching`
   * changed: priority matching mirrors its on state and re-checks (unify-ai-provider D5).
   */
  onPrioritySettingsChanged?: () => void;
}

/** A long local-model action: its outcome lands in the model's status, so only an unexpected throw is logged. */
function runInBackground(work: Promise<void>): void {
  void work.catch((err: unknown) =>
    console.warn('[local-ask] action failed', err instanceof Error ? err.message : err),
  );
}

/** What priority matching reads from the LLM settings: the provider, the decision models and the switch. */
function matchingInputsChanged(before: LlmSettings, after: LlmSettings): boolean {
  return (
    before.priorityMatching !== after.priorityMatching ||
    before.ask.backend !== after.ask.backend ||
    DECISION_PROVIDER_IDS.some((id) => before.decisionModels[id] !== after.decisionModels[id])
  );
}

export function createSettingsIpc(deps: SettingsIpcDeps) {
  return {
    getPreferences: () => readPrefs(deps.prefsPath()),
    // Model selection has separate controls; a preference patch cannot start a download.
    setPreferences: (_e, patch) =>
      updatePrefs(deps.prefsPath(), {
        ...(patch.permissions ? { permissions: patch.permissions } : {}),
        ...(patch.fda_check_pending !== undefined ? { fda_check_pending: patch.fda_check_pending } : {}),
      }),
    // First-run Setup (self-contained-mac-install D6): the page's saved choices. Recording them starts nothing.
    getSetup: () => readPrefs(deps.prefsPath()).setup ?? null,
    updateSetup: (_e, patch) =>
      updateSetup(deps.prefsPath(), {
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.checked !== undefined ? { checked: patch.checked as SourceKind[] } : {}),
        ...(patch.importWindow !== undefined ? { importWindow: patch.importWindow as AllowedBackfillDays | null } : {}),
        ...(patch.startedFrom !== undefined ? { startedFrom: patch.startedFrom } : {}),
      }),
    // The emoji picker's recent list (add-emoji-reactions-and-picker D7). Recording a choice sends nothing.
    getRecentEmoji: () => readPrefs(deps.prefsPath()).recentEmoji ?? [],
    addRecentEmoji: (_e, entry) => addRecentEmoji(deps.prefsPath(), entry),
    // Per-feature LLM settings (D74, D75).
    getLlmSettings: () => readPrefs(deps.prefsPath()).llm ?? DEFAULT_LLM_SETTINGS,
    // Brief's own llama-server runs only while Bonsai is selected (D5): choosing it starts the server when a verified
    // model is there, and choosing another backend stops it. A server Brief did not start is never touched.
    setLlmSettings: (_e, patch) => {
      const before = readPrefs(deps.prefsPath()).llm ?? DEFAULT_LLM_SETTINGS;
      const saved = updatePrefs(deps.prefsPath(), { llm: patch }).llm ?? DEFAULT_LLM_SETTINGS;
      const backend = patch.ask?.backend;
      if (backend !== undefined)
        runInBackground(backend === 'llamacpp' ? deps.localAskModel.start() : deps.localAskModel.stop());
      deps.onAskSettingsChanged?.();
      if (matchingInputsChanged(before, saved)) deps.onPrioritySettingsChanged?.();
      return saved;
    },
    /** Settings' and Ask's status for the local backend: Brief's model state and the health check. */
    getLocalAskStatus: () => deps.localAskModel.refresh(),
    // Each action starts in main and returns at once; the window follows it through getLocalAskStatus.
    downloadLocalAskModel: () => runInBackground(deps.localAskModel.download()),
    cancelLocalAskModel: () => deps.localAskModel.cancel(),
    useFoundLocalAskModel: () => runInBackground(deps.localAskModel.useFound()),
    startLocalAskModel: () => runInBackground(deps.localAskModel.start()),
    /** The LLM API dropdown's models; Settings asks only while LLM API is selected. */
    getLlmapiModels: () => deps.llmapiModels(),
    getOpenRouterModels: () => deps.openRouterModels(),
    getDecisionModels: (_e, provider) => deps.decisionModels(provider),
    getOpenAiModels: () => deps.openAiModels.askModels(),
    /** Whether each cloud backend's key is set and where it comes from, so Ask can say so before Send (REV-24); never the key itself. */
    getAskBackendReadiness: (): AskBackendReadiness => {
      const env = deps.askKeys.resolveRouterEnv();
      return {
        anthropic: askBackendKeyPresent('anthropic', env),
        llmapi: askBackendKeyPresent('llmapi', env),
        openrouter: askBackendKeyPresent('openrouter', env),
        openai: askBackendKeyPresent('openai', env),
        keyStatus: deps.askKeys.keyStatus(),
      };
    },
    // Write-only: the key arrives here once and the reply is each backend's status. A refusal throws AskKeyRejected,
    // whose message is its reason's code.
    saveAskKey: (_e, { backend, key }) => {
      const status = deps.askKeys.save(backend, key);
      deps.openAiModels.reset();
      deps.onAskSettingsChanged?.();
      deps.onPrioritySettingsChanged?.();
      return status;
    },
    removeAskKey: (_e, { backend }) => {
      const status = deps.askKeys.remove(backend);
      deps.openAiModels.reset();
      deps.onAskSettingsChanged?.();
      deps.onPrioritySettingsChanged?.();
      return status;
    },
    openExternal: async (_e, url) => {
      if (!isAllowedExternalUrl(url)) {
        console.warn('[main] brief:openExternal refused URL:', url);
        return;
      }
      await deps.openExternal(url);
    },
  } satisfies DomainHandlers;
}
