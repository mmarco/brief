/** Connector status, preferences and LLM settings. Part of the shared types (src/shared/web/types.ts re-exports every file here). */
import { DEFAULT_ASK_SYSTEM_PROMPT } from '../askPrompt.js';
import type { MicrosoftAccountType, MailWriteConsentState } from '../microsoft.js';
import { DEFAULT_PEOPLE_PREFERENCES, type PeoplePreferences } from '../contactGroupSuggestions.js';

/**
 * Per-connector permission state, persisted in `<userData>/preferences.json`.
 * `unprompted` = we've never shown the explainer; `granted` = OS access
 * confirmed; `denied` = user said no, surface a reconnect CTA.
 */

export const PERMISSION_STATES = ['unprompted', 'granted', 'denied'] as const;
export type PermissionState = (typeof PERMISSION_STATES)[number];

/**
 * Per-connector status surfaced to the renderer. Computed lazily by main —
 * never persisted. The renderer renders a status pill per connector.
 */
export type ConnectorStatus = 'not-connected' | 'connected' | 'permission-denied' | 'error';

export interface ConnectorState {
  id: string;
  status: ConnectorStatus;
  /**
   * Human-readable message for the row. Set with status 'error' (the
   * failure), and informationally with 'not-connected' ("Sync paused") or
   * 'connected' ("already in progress") — never treat presence as failure.
   */
  error?: string;
  /**
   * URL the user can open to revoke the grant outside Brief: an
   * `x-apple.systempreferences:` deep-link to the System Settings privacy pane for Apple
   * connectors, `https://myaccount.google.com/permissions` for Gmail. Controls
   * this connector's OS-level grant. Surfaced after Disconnect so the
   * user has a one-click follow-through to fully revoke access. Only
   * present on responses to brief:disconnectConnector — listConnectorStatus
   * never sets it.
   */
  revokeUrl?: string;
  /**
   * Sources on the new model (Gmail, iMessage) only: imported data is still
   * stored while the source is disconnected, so Settings can offer to delete it.
   */
  retainedData?: boolean;
  /** Durable unfinished operations; retry keeps their original choice and scope. */
  pendingRetention?: Array<{
    operationId: string;
    mode: 'keep' | 'delete';
    accountIds: string[];
    errorCode: string | null;
  }>;
  /** Sources on the new model only: a confirmed deletion that has not finished. */
  cleanup?: 'pending' | null;
  /**
   * Gmail and Google Calendar share one Google sign-in: a credential exists
   * but lacks this row's scope, so Connect adds it (for the same account)
   * instead of signing in afresh.
   */
  scopeMissing?: boolean;
  /** Sources on the new model: the account being imported, when there is one (Gmail and Google Calendar: the Google address). */
  account?: string;
  /** Apple Mail/Notes source accounts: each may be retained or deleted independently. */
  retainedAccounts?: Array<{
    id: string;
    key?: string;
    label: string;
    count: number;
    enabled: boolean;
    cleanup: 'pending' | null;
  }>;
  /**
   * One row per account, each with its own state and actions. Apple Calendar:
   * every calendar account (EKSource) this Mac exposes or Brief has imported.
   * The Google sources (add-multiple-google-accounts): every Google account
   * Brief holds for that source, keyed by its address. `id` is empty for an
   * account Brief has never been asked to import.
   */
  accounts?: Array<{
    id: string;
    key: string;
    label: string;
    count: number;
    state:
      | 'connected'
      | 'importing'
      | 'interrupted'
      | 'available'
      | 'disconnected-retained'
      | 'cleanup-pending'
      | 'permission-denied'
      | 'account-missing'
      /** Google: the account's credential lacks this source's scope ("Add …" for that account). */
      | 'scope-missing'
      /** Google: the account's credential was revoked or expired. */
      | 'reconnect-needed'
      /** Google: cancelled; disabled with its credential kept until Connect. */
      | 'paused'
      /** WhatsApp: WhatsApp revoked Brief's linked device ("Link again"). */
      | 'link-lost'
      /** Obsidian: the vault folder is missing, moved, unmounted or on an ejected disk. */
      | 'unavailable'
      /** Obsidian: the same path now holds a different folder; Reimport reads it. */
      | 'replaced'
      /** Microsoft: the account's organization must approve Brief for this source before it can read it. */
      | 'admin-approval-needed';
    /** What went wrong, for an interrupted or reconnect-needed account. */
    message?: string;
    /**
     * Gmail (add-gmail-compose): whether the account's credential holds the
     * compose grant. Set only on a Gmail row whose credential can read Gmail;
     * it never changes the row's state.
     */
    gmailSending?: 'allowed' | 'not-enabled';
    /**
     * Gmail (complete-uat-ws03-chat-threads-stars D7): whether the account's credential holds star sync
     * (`gmail.modify`). Set beside `gmailSending`; it never changes the row's state.
     */
    gmailStarSync?: 'allowed' | 'not-enabled';
    /** Existing Google credentials require one explicit review of bundled permissions. */
    googleConsentReview?: boolean;
    /** Obsidian: the vault's privacy context, chosen by the user (D100). */
    context?: 'personal' | 'work' | 'ambiguous';
    /** Obsidian: when the last complete check finished. */
    lastCheck?: number | null;
    /** Obsidian: where to grant access when macOS refuses the folder. */
    settingsUrl?: string;
    /**
     * Slack (add-slack-source): a pause by Slack's rate limit (D119), whether
     * the user still has to choose conversations, the import window, and what
     * Free up space would delete (D120). `signsOut` says whether Disconnect
     * signs the session out (D121): true for a session Brief's own window
     * opened, false for one the user pasted from their browser (left signed
     * in), null while not known (not read yet, or no session).
     */
    slack?: {
      pausedUntil: number | null;
      needsSelection: boolean;
      windowDays: number;
      reclaim: { files: number; bytes: number; suggest: boolean } | null;
      signsOut: boolean | null;
    };
    /** Microsoft (add-microsoft-outlook-mail): a personal or work account, and the work account's tenant domain. */
    microsoft?: {
      accountType: MicrosoftAccountType;
      tenantDomain: string | null;
      mailWrite?: MailWriteConsentState;
      /**
       * Outlook (complete-uat-ws03-chat-threads-stars D7): whether the account allows star sync (Mail.ReadWrite, or a
       * compose grant). Set only while the account reads mail; it never changes the row's state.
       */
      starSync?: 'allowed' | 'not-enabled';
    };
  }>;
}

/**
 * Persisted user preferences. Lives at `<userData>/preferences.json`.
 *
 * Permissions are keyed on the macOS TCC category, NOT the connector
 * name. One key serves multiple connectors:
 *
 *   - `contacts`         → Privacy_Contacts (Apple Contacts)
 *   - `calendars`        → Privacy_Calendars (Apple Calendar — Inc 8+)
 *   - `full_disk_access` → Privacy_AllFiles (Apple Notes, iMessage, Mail)
 *   - `automation`       → Privacy_Automation (currently unused — we're
 *                          read-only; reserved for future write paths)
 *
 * `fda_check_pending` is a one-shot flag set when the user clicks
 * "Restart Brief" in the FDA explainer. On the next boot, main runs an
 * FDA probe and surfaces the result via boot banner state.
 */
export type TccCategory = 'contacts' | 'calendars' | 'full_disk_access' | 'automation';

export interface Preferences {
  permissions: Record<TccCategory, PermissionState>;
  /**
   * One-shot flag set by the renderer just before requesting an
   * `app.relaunch()`. Read on next boot to know whether to navigate to
   * /settings + run an FDA probe + show a result banner. Cleared after
   * boot evaluation.
   */
  fda_check_pending?: boolean;
  /**
   * The search embedding selection (PREFS_VERSION 6; Nomic only since v10).
   * `qwenRetired`: a pre-v10 profile had Qwen3-Embedding 8B selected, which is
   * no longer supported; Settings says so until Nomic is enabled.
   */
  sourceEmbeddings?: {
    enabled: boolean;
    selectedModel: 'nomic-embed-text-v1.5';
    activeModel: 'nomic-embed-text-v1.5' | null;
    pendingModel: 'nomic-embed-text-v1.5' | null;
    qwenRetired?: boolean;
  };
  /**
   * Per-feature LLM settings (PREFS_VERSION 5, D74). Absent means
   * DEFAULT_LLM_SETTINGS: Anthropic for every feature, each provider's default
   * model, and the shipped Ask prompt.
   */
  llm?: LlmSettings;
  /**
   * First-run Setup (PREFS_VERSION 18, self-contained-mac-install D6): null until the person first changes something
   * on the Setup page, and on every older file.
   */
  setup?: SetupState | null;
  /**
   * People (PREFS_VERSION 19, refresh-people-and-suggest-groups D3): automatic Group suggestions, off by default on
   * new and upgraded profiles, with their own grouping prompt and route consent.
   */
  people?: PeoplePreferences;
  /**
   * The emoji the person chose most recently in Brief, newest first (PREFS_VERSION 20, add-emoji-reactions-and-picker
   * D7): at most RECENT_EMOJI_LIMIT entries. A custom entry carries its Slack account, so that it shows only in a picker
   * of that account. A v19 file reads as an empty list.
   */
  recentEmoji?: RecentEmoji[];
}

/** One recently chosen emoji: a standard character, or a custom emoji name of one Slack account. */
export type RecentEmoji = { char: string } | { custom: string; accountId: string };
/** The most recent emoji that the preferences keep. */
export const RECENT_EMOJI_LIMIT = 24;

/** Where first-run Setup stands: in progress, finished, or dismissed with Skip setup. */
export type SetupStatus = 'pending' | 'finished' | 'skipped';
export const SETUP_STATUSES: readonly SetupStatus[] = ['pending', 'finished', 'skipped'];

/**
 * Where Setup was first opened: at launch on a new Mac, or from Settings › Run setup. Only a pending first-run Setup
 * reopens at launch; a record without it reads as 'first-run'.
 */
export type SetupStartedFrom = 'first-run' | 'settings';
export const SETUP_STARTED_FROM: readonly SetupStartedFrom[] = ['first-run', 'settings'];

/**
 * The Setup page's saved choices (first-run-setup spec): the sources the person checked (intent only, nothing is
 * connected by checking), the one import window Setup passes to each connect, and when it last changed.
 */
export interface SetupState {
  status: SetupStatus;
  checked: import('../sourceDescriptors').SourceKind[];
  importWindow: import('../backfillWindow').AllowedBackfillDays | null;
  updatedAt: number;
  startedFrom: SetupStartedFrom;
}

/**
 * A partial Setup update (brief:updateSetup); main fills `updatedAt`. `startedFrom` applies only to the update that
 * creates the record; later ones keep the recorded value.
 */
export type SetupPatch = Partial<Pick<SetupState, 'status' | 'checked' | 'importWindow' | 'startedFrom'>>;

/**
 * The ONE local model (user decision 2026-09-25, replace-ollama-ask-with-bonsai):
 * the llama.cpp Ask backend's default, and what a no-key Ask downgrade runs.
 * Ternary Bonsai 2 27B replaced qwen2.5:14b on Ollama; it runs only on
 * PrismML's llama.cpp fork, which the user starts (docs/BUILD.md).
 */
export const DEFAULT_LOCAL_MODEL = 'Ternary-Bonsai-2-27B';
/**
 * The Claude backend's default model (D54): what the question box names when no Claude model is saved, and what
 * the route runs (`DEFAULT_T1_MODEL`, src/llm/askRoute.ts). `BRIEF_LLM_MODEL_T1` overrides it in the route only
 * (refine-contact-ask-presentation D5).
 */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5';
/**
 * The LLM API backend's default model (user decision 2026-09-28,
 * benchmark-fast-ask-models): OpenAI's GPT-6 Sol through the llmapi.ai
 * gateway, chosen on the recorded real-data benchmark
 * (docs/validation/ask-fast-models.md). It replaced gemini-3.8-flash
 * (add-llmapi-ask-backend), which answered about six times slower at a lower
 * judge score. `BRIEF_LLM_MODEL_LLMAPI` overrides it.
 */
export const DEFAULT_LLMAPI_MODEL = 'gpt-6-sol';
/**
 * The reasoning effort sent with the default LLM API model, or null to send
 * none (benchmark-fast-ask-models D3). It pairs with DEFAULT_LLMAPI_MODEL and
 * changes with it, only after a recorded benchmark
 * (docs/validation/ask-fast-models.md). GPT-6 models refuse tools through the
 * gateway unless an effort is sent; `none` is what was benchmarked.
 * `BRIEF_LLM_EFFORT_LLMAPI` overrides it.
 */
export const DEFAULT_LLMAPI_EFFORT: import('../askBackends').LlmapiEffort | null = 'none';
export const DEFAULT_OPENROUTER_MODEL = 'z-ai/glm-5.3';
/**
 * The OpenAI provider's default Ask model (unify-ai-provider D8): GPT-6 Sol, the model the LLM API default pair
 * benchmarked through the gateway. It is sent with reasoning effort `none`, as that pair is.
 */
export const DEFAULT_OPENAI_MODEL = 'gpt-6-sol';
export const DEFAULT_LLM_SETTINGS: LlmSettings = {
  ask: {
    backend: 'anthropic',
    models: { anthropic: null, llmapi: null, openrouter: null, openai: null, llamacpp: null },
    efforts: { llmapi: null },
    systemPrompt: DEFAULT_ASK_SYSTEM_PROMPT,
  },
  priorityMatching: true,
  decisionModels: { llmapi: null, openrouter: null, openai: null },
};

export const DEFAULT_PREFERENCES: Preferences = {
  permissions: {
    contacts: 'unprompted',
    calendars: 'unprompted',
    full_disk_access: 'unprompted',
    automation: 'unprompted',
  },
  llm: DEFAULT_LLM_SETTINGS,
  sourceEmbeddings: { enabled: false, selectedModel: 'nomic-embed-text-v1.5', activeModel: null, pendingModel: null },
  setup: null,
  people: DEFAULT_PEOPLE_PREFERENCES,
  recentEmoji: [],
};

// ─── Stage 2: LLM settings, Ask and Chats ─────────────────────────────────

/**
 * Where an answer came from, as a message records it (D74). 'anthropic' and
 * 'llmapi' (the llmapi.ai gateway, add-llmapi-ask-backend) are Tier 1,
 * 'local' is Tier 0 (llama.cpp, Bonsai).
 */
export type LlmProviderId = 'anthropic' | 'llmapi' | 'openrouter' | 'openai' | 'local';

/** Every feature that calls a model. One Settings entry each; Ask is the only one. */
export type LlmFeatureId = 'ask';

/**
 * The Ask entry (PREFS_VERSION 11, mcp-tool-ask): one selected backend, a
 * model per backend, and the editable instructions.
 */
export interface AskFeatureSettings {
  backend: import('../askBackends').AskBackendId;
  /** null = that backend's default model (claude-sonnet-5 / DEFAULT_LLMAPI_MODEL / DEFAULT_LOCAL_MODEL). */
  models: Record<import('../askBackends').AskBackendId, string | null>;
  /**
   * PREFS_VERSION 17: the LLM API reasoning effort for the saved model. null =
   * the model's own default, or DEFAULT_LLMAPI_EFFORT with the default model.
   * Cleared whenever the LLM API model changes.
   */
  efforts: { llmapi: import('../askBackends').LlmapiEffort | null };
  /** Editable in Settings; DEFAULT_ASK_SYSTEM_PROMPT restores it. */
  systemPrompt: string;
  /** A saved backend this build does not know; Settings notes it, Ask uses Claude. */
  unavailableBackend?: string;
}

export interface LlmSettings {
  ask: AskFeatureSettings;
  /**
   * The Priority matching switch (PREFS_VERSION 21, add-inbox-priorities D2): with an LLM API key saved in Settings,
   * Brief sends Inbox message text and the priorities to llmapi.ai in the background. On by default.
   */
  priorityMatching: boolean;
  /**
   * PREFS_VERSION 22 (unify-ai-provider D2): the decision model per provider that has decision models; null = that
   * provider's default (DEFAULT_DECISION_MODELS). Ask's backend is the one AI provider that matching also uses.
   */
  decisionModels: Record<import('../decisionProviders').DecisionProviderId, string | null>;
}

/** One Settings save: each feature patches on its own; Ask's models per backend. */
export interface LlmSettingsPatch {
  ask?: Partial<Pick<AskFeatureSettings, 'backend' | 'systemPrompt'>> & {
    models?: Partial<AskFeatureSettings['models']>;
    efforts?: Partial<AskFeatureSettings['efforts']>;
  };
  priorityMatching?: boolean;
  decisionModels?: Partial<LlmSettings['decisionModels']>;
}

/** Why the router did not use the feature's provider. null = it did (D48). */
export type LlmDowngradeReason = 'no-key' | 'personal-local';
