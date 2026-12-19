/** Settings requests (ipc-boundary spec): preferences, first-run Setup's choices, per-feature LLM settings, the cloud Ask keys, the user's Ollama, llmapi.ai's model list and allowlisted external links. */
import { addRecentEmoji, readPrefs, updatePrefs, updateSetup } from '../prefs-store.js';
import { isAllowedExternalUrl } from '../externalUrls.js';
import { DEFAULT_LLM_SETTINGS, type LlmSettings } from '../../shared/web/types.js';
import { matchingRoutes } from '../../shared/web/matchingRoutes.js';
import type { DecisionProviderId } from '../../shared/web/decisionProviders.js';
import type { OpenAiModels } from '../../llm/openAiModels.js';
import type { AskBackendReadiness, AskModelList, LlmapiModelList } from '../../shared/web/askBackends.js';
import { askBackendKeyPresent } from '../../llm/askRoute.js';
import { ASK_KEY_ENV_NAMES } from '../../llm/askRoute';
import { checkRoute } from '../fileIndex/provider';
import { visionVersion, type ProviderSaveResult } from '../../shared/web/providerSettings';
import type { KeyedAskBackendId } from '../../shared/web/askBackends';
import type { fileIndexRuntime } from '../fileIndex/runtime';
import type { AskKeyStore } from '../askKeys.js';
import type { DomainHandlers } from './registry.js';
import type { SourceKind } from '../../shared/web/sourceDescriptors.js';
import type { AllowedBackfillDays } from '../../shared/web/backfillWindow.js';
import type { Db } from '../../db/index.js';
import { priorityContextSettings, setPriorityContextSettings } from '../../db/inbox/priorities.js';
import { writeWithoutHolding } from '../../db/writeRetry.js';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readOllamaCatalog } from '../../llm/ollamaModels.js';
import type { OllamaCatalog } from '../../shared/web/ollama.js';
import { setAutomaticDownloadPolicy } from '../../shared/web/messageAttachmentSize.js';

/** Ollama's download page: "Get Ollama" (simplify-ai-provider-settings D4). */
export const OLLAMA_DOWNLOAD_URL = 'https://ollama.com/download';

/** What Settings' Ollama row needs from the system. Every field but `openPath` has a default. */
export interface OllamaSettingsDeps {
  catalog: (refresh: boolean) => Promise<OllamaCatalog>;
  exists: (path: string) => boolean;
  homeDir: () => string;
  platform: NodeJS.Platform;
  /** Electron's `shell.openPath`: '' on success, else the error text. */
  openPath: (path: string) => Promise<string>;
}

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type SettingsRequest = keyof ReturnType<typeof createSettingsIpc>;

export interface SettingsIpcDeps {
  fileIndex?: Pick<ReturnType<typeof fileIndexRuntime>, 'handlers' | 'commitVision'>;
  prefsPath: () => string;
  db?: () => Db | null | undefined;
  onPriorityContextNarrowed?: (db: Db) => void;
  onPriorityContextChanged?: () => void;
  /** llmapi.ai's public model list (src/llm/llmapiModels.ts); never sends the key. */
  llmapiModels: () => Promise<LlmapiModelList>;
  /** OpenRouter's public model list. The request carries no credentials. */
  openRouterModels: () => Promise<AskModelList>;
  /** OpenRouter chat models whose published endpoints support structured outputs. */
  openRouterStructuredModels: () => Promise<AskModelList>;
  /** The decision models one provider serves (unify-ai-provider D7). */
  decisionModels: (provider: DecisionProviderId) => Promise<AskModelList>;
  /** The OpenAI account's Ask models, read with the key main holds; reset on every key save or removal. */
  openAiModels: Pick<OpenAiModels, 'askModels' | 'reset'>;
  /** Ask's keys (self-contained-mac-install D3): saved in Settings, else Brief's environment. Never returned. */
  askKeys: Pick<AskKeyStore, 'resolveRouterEnv' | 'keyStatus' | 'save' | 'remove'>;
  openExternal: (url: string) => Promise<void>;
  /** The Ask selection or a key changed: Group suggestions re-check readiness and consent (refresh-people-and-suggest-groups D3). */
  onAskSettingsChanged?: () => void;
  onSummaryRouteChanged?: () => void;
  /**
   * The vendor, its key, its Matching model, the Shortlist model, consent or the switch changed: priority matching
   * rechecks readiness and its generation. Other Ask changes leave the matching generation alone.
   */
  onPrioritySettingsChanged?: () => void;
  onAutomaticDownloadsChanged?: (
    overrides: import('../../shared/web/messageAttachmentSize.js').AutomaticDownloadOverrides,
  ) => void;
  /** The user's Ollama: its catalog and its app (D4). */
  ollama?: Partial<OllamaSettingsDeps> | undefined;
}

/**
 * Whether matching must restart: the switch, consent, or the stages that the saved vendor runs (simplify-ai-provider-
 * settings D1). The routes are compared as derived, so the vendor, its own Matching model and, on OpenRouter, the
 * Shortlist model count, and a Matching model of another vendor does not. Ask-only edits must not discard a matching
 * shortlist or restart its generation. The Ollama default is the same on both sides of one save, so null stands in.
 */
function matchingInputsChanged(before: LlmSettings, after: LlmSettings): boolean {
  return (
    before.priorityMatching !== after.priorityMatching ||
    before.priorityMatchingConsent !== after.priorityMatchingConsent ||
    JSON.stringify(matchingRoutes(before, null)) !== JSON.stringify(matchingRoutes(after, null))
  );
}

export function createSettingsIpc(deps: SettingsIpcDeps) {
  const ollama = {
    catalog: (refresh: boolean) => readOllamaCatalog({ refresh }),
    exists: existsSync,
    homeDir: homedir,
    platform: process.platform,
    ...deps.ollama,
  };
  /** The first of /Applications/Ollama.app and ~/Applications/Ollama.app that exists; none on Windows. */
  const ollamaApp = (): string | null => {
    if (ollama.platform === 'win32') return null;
    const candidates = ['/Applications/Ollama.app', join(ollama.homeDir(), 'Applications', 'Ollama.app')];
    return candidates.find((path) => ollama.exists(path)) ?? null;
  };
  // Matching reads only the saved vendor's key (D1): another vendor's key leaves it alone.
  const matchingKeyChanged = (backend: string) => {
    const settings = readPrefs(deps.prefsPath()).llm ?? DEFAULT_LLM_SETTINGS;
    if (backend === settings.ask.backend) deps.onPrioritySettingsChanged?.();
  };
  const priorityDb = (): Db => {
    const db = deps.db?.();
    if (!db) throw new Error('priorities-unavailable');
    return db;
  };
  let saving = false;
  const keyRevision: Partial<Record<KeyedAskBackendId, number>> = {};
  function keyChanged(id: KeyedAskBackendId) {
    keyRevision[id] = (keyRevision[id] ?? 0) + 1;
  }
  return {
    saveProviderSettings: async (_event, input): Promise<ProviderSaveResult> => {
      if (saving) return { saved: [], error: 'busy' };
      saving = true;
      const result: ProviderSaveResult = { saved: [] };
      let old: LlmSettings | undefined;
      let step: ProviderSaveResult['error'] = 'invalid';
      const { vendor, active, expected, credential, vision, llm, history } = input;
      try {
        const path = deps.prefsPath(),
          db = deps.db?.();
        const read = () => readPrefs(path).llm ?? DEFAULT_LLM_SETTINGS;
        old = read();
        const current = () =>
          path === deps.prefsPath() &&
          db === deps.db?.() &&
          read().ask.backend === active &&
          (!llm || JSON.stringify(read()) === expected.llm) &&
          (!history ||
            (!!db &&
              JSON.stringify(priorityContextSettings(db)) ===
                (result.history ? JSON.stringify(result.history) : expected.history))) &&
          (!vision ||
            (!!deps.fileIndex &&
              visionVersion(deps.fileIndex.handlers.fileIndexStatus().policy) === expected.vision)) &&
          (!credential ||
            (vendor !== 'ollama' &&
              deps.askKeys.keyStatus()[vendor] + ':' + (keyRevision[vendor] ?? 0) === expected.key));
        if (!current()) return { saved: [], error: 'stale' };
        if (vendor !== active && (llm || history || vision)) return { saved: [], error: 'invalid' };
        if (vision?.enabled) {
          step = 'vision';
          const env = { ...deps.askKeys.resolveRouterEnv() };
          if (vendor !== 'ollama' && credential) {
            if (credential.action === 'remove') return { saved: [], error: 'vision' };
            env[ASK_KEY_ENV_NAMES[vendor]] = credential.key;
          }
          await checkRoute({ vendor, env, model: vision.model }, AbortSignal.timeout(15000));
        } else await Promise.resolve();
        if (!current()) return { saved: [], error: 'stale' };
        // Only the database operation can be retried. Never replay a credential or preference write.
        if (history && db) {
          step = 'history';
          const saved = await writeWithoutHolding(db, () => {
            if (!current()) return null;
            return setPriorityContextSettings(db, history, () => deps.onPriorityContextNarrowed?.(db));
          });
          if (!saved) return { saved: [], error: 'stale' };
          result.history = saved;
          result.saved.push('history');
          if (!current()) return { ...result, error: 'stale' };
        }
        // Apply restrictions before enabling new work. Do not yield between these writes.
        if (vision && !vision.enabled) {
          step = 'vision';
          deps.fileIndex!.commitVision(vendor, vision);
          result.saved.push('vision');
        }

        const writeLlm = () => {
          if (!llm) return;
          step = 'llm';
          result.llm = updatePrefs(path, { llm }).llm ?? DEFAULT_LLM_SETTINGS;
          result.saved.push('llm');
        };
        const restricting = llm?.priorityMatching === false || llm?.priorityMatchingConsent === false;
        if (restricting) writeLlm();
        if (credential && vendor !== 'ollama') {
          step = 'key';
          if (credential.action === 'remove') deps.askKeys.remove(vendor);
          else deps.askKeys.save(vendor, credential.key);
          keyChanged(vendor);
          result.saved.push('key');
        }
        if (vision?.enabled) {
          step = 'vision';
          deps.fileIndex!.commitVision(vendor, vision);
          result.saved.push('vision');
        }
        if (!restricting) writeLlm();
      } catch {
        result.error = step;
      } finally {
        saving = false;
        const key = result.saved.includes('key');

        if (key) deps.openAiModels.reset();
        if (key || result.llm) deps.onAskSettingsChanged?.();
        if (result.history) deps.onPriorityContextChanged?.();
        if (
          (key && vendor === active) ||
          result.history ||
          (old && result.llm && matchingInputsChanged(old, result.llm))
        )
          deps.onPrioritySettingsChanged?.();
        if (
          (key && vendor === active) ||
          (old && result.llm && old.ask.models[active] !== result.llm.ask.models[active])
        )
          deps.onSummaryRouteChanged?.();
      }
      return result;
    },
    getPreferences: () => readPrefs(deps.prefsPath()),
    // Model selection has separate controls; a preference patch cannot start a download.
    setPreferences: (_e, patch) => {
      const saved = updatePrefs(deps.prefsPath(), {
        ...(patch.permissions ? { permissions: patch.permissions } : {}),
        ...(patch.fda_check_pending !== undefined ? { fda_check_pending: patch.fda_check_pending } : {}),
        ...(patch.automaticDownloads !== undefined ? { automaticDownloads: patch.automaticDownloads } : {}),
      });
      if (patch.automaticDownloads !== undefined) {
        setAutomaticDownloadPolicy(saved.automaticDownloads ?? {});
        deps.onAutomaticDownloadsChanged?.(saved.automaticDownloads ?? {});
      }
      return saved;
    },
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
    getPriorityContextSettings: () => priorityContextSettings(priorityDb()),
    setPriorityContextSettings: async (_e, patch) => {
      const db = priorityDb();
      const before = priorityContextSettings(db);
      const saved = await writeWithoutHolding(db, () =>
        setPriorityContextSettings(db, patch, () => deps.onPriorityContextNarrowed?.(db)),
      );
      if (saved.modeRevision !== before.modeRevision || saved.teamsModeRevision !== before.teamsModeRevision) {
        deps.onPriorityContextChanged?.();
        deps.onPrioritySettingsChanged?.();
      }
      return saved;
    },
    setLlmSettings: (_e, patch) => {
      const before = readPrefs(deps.prefsPath()).llm ?? DEFAULT_LLM_SETTINGS;
      const saved = updatePrefs(deps.prefsPath(), { llm: patch }).llm ?? DEFAULT_LLM_SETTINGS;
      deps.onAskSettingsChanged?.();
      if (matchingInputsChanged(before, saved)) deps.onPrioritySettingsChanged?.();
      const selected = saved.ask.backend;
      if (before.ask.backend !== selected || before.ask.models[selected] !== saved.ask.models[selected])
        deps.onSummaryRouteChanged?.();
      return saved;
    },
    /** The LLM API dropdown's models; Settings asks only while LLM API is selected. */
    getLlmapiModels: () => deps.llmapiModels(),
    getOpenRouterModels: () => deps.openRouterModels(),
    getOpenRouterStructuredModels: () => deps.openRouterStructuredModels(),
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
        ...(Object.keys(keyRevision).length ? { keyRevision: { ...keyRevision } } : {}),
      };
    },
    // Write-only: the key arrives here once and the reply is each backend's status. A refusal throws AskKeyRejected,
    // whose message is its reason's code.
    saveAskKey: (_e, { backend, key }) => {
      const status = deps.askKeys.save(backend, key);
      keyChanged(backend);
      deps.openAiModels.reset();
      deps.onAskSettingsChanged?.();
      matchingKeyChanged(backend);
      if (backend === (readPrefs(deps.prefsPath()).llm ?? DEFAULT_LLM_SETTINGS).ask.backend)
        deps.onSummaryRouteChanged?.();
      return status;
    },
    removeAskKey: (_e, { backend }) => {
      const status = deps.askKeys.remove(backend);
      keyChanged(backend);
      deps.openAiModels.reset();
      deps.onAskSettingsChanged?.();
      matchingKeyChanged(backend);
      if (backend === (readPrefs(deps.prefsPath()).llm ?? DEFAULT_LLM_SETTINGS).ask.backend)
        deps.onSummaryRouteChanged?.();
      return status;
    },
    /** Settings' Ollama row and the Ask lists; `true` reads Ollama again ("Check again"). */
    getOllamaCatalog: (_e, refresh) => ollama.catalog(refresh),
    ollamaAppInstalled: () => ollamaApp() !== null,
    // Opens the app the user installed; Brief starts no process of its own (D4).
    openOllama: async () => {
      const app = ollamaApp();
      if (app === null || !ollama.openPath) return;
      const failed = await ollama.openPath(app);
      if (failed !== '') throw new Error(failed);
    },
    getOllama: () => deps.openExternal(OLLAMA_DOWNLOAD_URL),
    openExternal: async (_e, url) => {
      if (!isAllowedExternalUrl(url)) {
        console.warn('[main] brief:openExternal refused URL:', url);
        return;
      }
      await deps.openExternal(url);
    },
  } satisfies DomainHandlers;
}
