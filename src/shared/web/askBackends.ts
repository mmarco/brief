/**
 * The AI vendors Settings can pick (openspec mcp-tool-ask, add-llmapi-ask-backend, simplify-ai-provider-settings).
 * The saved Ask backend is the one vendor for Ask, matching, row summaries and group suggestions. Shared by main, the
 * prompt of preferences.json and the renderer; the backend adapters live in src/ask/backends/. The order here is the
 * order of the Settings vendor row.
 */
export const ASK_BACKEND_IDS = ['openrouter', 'anthropic', 'openai', 'ollama', 'llmapi'] as const;
export type AskBackendId = (typeof ASK_BACKEND_IDS)[number];

/** The vendors that need their own API key (complete-uat-ws06-ask-sessions, REV-24), in the vendor order. */
export const KEYED_ASK_BACKEND_IDS = ['openrouter', 'anthropic', 'openai', 'llmapi'] as const;

export const ASK_BACKEND_LABELS: Record<AskBackendId, string> = {
  openrouter: 'OpenRouter',
  anthropic: 'Claude',
  openai: 'OpenAI',
  ollama: 'Ollama · this Mac',
  llmapi: 'LLM API',
};

/** The vendors that need their own API key (complete-uat-ws06-ask-sessions, REV-24). */
export type KeyedAskBackendId = (typeof KEYED_ASK_BACKEND_IDS)[number];

/** The one vendor that runs on this Mac: it needs no key, and nothing it reads leaves the Mac. */
export function isLocalVendor(id: AskBackendId): id is 'ollama' {
  return id === 'ollama';
}

/** Main's refusal codes when the selected backend has no key: no chat, row or model request follows. */
export const ASK_KEY_MISSING_CODES = {
  anthropic: 'ask-key-missing-anthropic',
  llmapi: 'ask-key-missing-llmapi',
  openrouter: 'ask-key-missing-openrouter',
  openai: 'ask-key-missing-openai',
} as const satisfies Record<KeyedAskBackendId, string>;

/**
 * What the refusal tells the user: the one copy main's saved errors and every window surface share. A key saved in
 * Settings takes effect for the next question, so no restart is named (self-contained-mac-install D3).
 */
export const ASK_KEY_MISSING_TEXT: Record<KeyedAskBackendId, string> = {
  anthropic: 'Claude needs its Anthropic key. Save it in Settings › AI provider, or choose another provider.',
  llmapi: 'LLM API needs its LLM API key. Save it in Settings › AI provider, or choose another provider.',
  openrouter: 'Ask needs an OpenRouter key. Save it in Settings › AI provider, or choose another provider.',
  openai: 'OpenAI needs its OpenAI key. Save it in Settings › AI provider, or choose another provider.',
};

/** The refusal copy earlier versions saved on answers; still read as the refusal (no stored message is rewritten). */
export const ASK_KEY_MISSING_LEGACY_TEXT: Partial<Record<KeyedAskBackendId, string>> = {
  anthropic:
    "Claude can't answer: ANTHROPIC_API_KEY isn't set. Add it to .env and restart Brief, or choose another backend in Settings.",
  llmapi:
    "LLM API can't answer: LLMAPI_API_KEY isn't set. Add it to .env and restart Brief, or choose another backend in Settings.",
  openrouter: 'OpenRouter needs OPENROUTER_API_KEY. Set it in Brief’s environment and restart Brief.',
};

/**
 * The refusal copy saved before Settings › Ask became Settings › AI provider (unify-ai-provider); still read as the
 * refusal, because stored answers are never rewritten.
 */
export const ASK_KEY_MISSING_FORMER_TEXTS: readonly string[] = [
  'Claude needs its Anthropic key. Save it in Settings › Ask, or choose another backend.',
  'LLM API needs its LLM API key. Save it in Settings › Ask, or choose another backend.',
  'Ask needs an OpenRouter key. Save it in Settings › Ask, or choose another backend.',
];

/** The backend a refusal code names, or null for any other text. */
export function missingKeyOf(code: string): KeyedAskBackendId | null {
  if (code === ASK_KEY_MISSING_CODES.anthropic) return 'anthropic';
  if (code === ASK_KEY_MISSING_CODES.llmapi) return 'llmapi';
  if (code === ASK_KEY_MISSING_CODES.openrouter) return 'openrouter';
  if (code === ASK_KEY_MISSING_CODES.openai) return 'openai';
  return null;
}

/**
 * Where a cloud backend's key comes from (self-contained-mac-install D3): saved in Settings, Brief's environment, none,
 * or a saved key this Mac can no longer decrypt (which counts as missing).
 */
export type AskKeyStatus = 'saved' | 'environment' | 'missing' | 'unreadable';

/** Why main refused to save a key: it was blank after trimming, or this Mac cannot encrypt it. */
export type AskKeyRejectedReason = 'empty' | 'encryption-unavailable';

/** Main's message for a refused save; the renderer maps it back to its reason. Never carries the key. */
export const ASK_KEY_REJECTED_CODES = {
  empty: 'ask-key-rejected-empty',
  'encryption-unavailable': 'ask-key-rejected-encryption-unavailable',
} as const satisfies Record<AskKeyRejectedReason, string>;

/** Whether each cloud backend's key is present: presence and its source only, never the key (getAskBackendReadiness). */
export interface AskBackendReadiness {
  keyRevision?: Partial<Record<KeyedAskBackendId, number>>;
  anthropic: boolean;
  llmapi: boolean;
  openrouter: boolean;
  openai: boolean;
  keyStatus: Record<KeyedAskBackendId, AskKeyStatus>;
}

/** Bonsai's llama-server status as Settings reported it; unused since simplify-ai-provider-settings D5. */
export type LocalAskStatus = 'ready' | 'loading' | 'not-running';

export function isAskBackendId(value: unknown): value is AskBackendId {
  return typeof value === 'string' && (ASK_BACKEND_IDS as readonly string[]).includes(value);
}

/** A saved id this build does not know reads as OpenRouter, the default vendor. */
export function resolveAskBackendId(value: unknown): AskBackendId {
  return isAskBackendId(value) ? value : 'openrouter';
}

/** A text model from a gateway's public list, as shown in Ask settings. */
export interface AskModelOption {
  /** Published context window, when supplied for decision models. */
  contextTokens?: number;
  id: string;
  name: string;
  family: string;
  /** The gateway marks it deprecated; still usable, shown as such. */
  deprecated: boolean;
}

export const OPENROUTER_CEREBRAS_PROVIDER = 'cerebras';
export const OPENROUTER_CEREBRAS_SUFFIX = `@${OPENROUTER_CEREBRAS_PROVIDER}`;

/** Get the base model slug for a saved Cerebras route. */
export function openRouterCerebrasModel(selection: string): string | null {
  return selection.endsWith(OPENROUTER_CEREBRAS_SUFFIX) ? selection.slice(0, -OPENROUTER_CEREBRAS_SUFFIX.length) : null;
}

export interface LlmapiModelOption extends AskModelOption {
  /** The reasoning efforts the gateway lists for it, in its order; empty = none offered (benchmark-fast-ask-models D3). */
  reasoningLevels: LlmapiEffort[];
}

/**
 * Reasoning efforts an LLM API request can carry (`reasoning_effort`). Settings
 * offers only those the gateway lists for the chosen model; no table in code (D68).
 */
export const LLMAPI_EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type LlmapiEffort = (typeof LLMAPI_EFFORT_LEVELS)[number];

export function isLlmapiEffort(value: unknown): value is LlmapiEffort {
  return typeof value === 'string' && (LLMAPI_EFFORT_LEVELS as readonly string[]).includes(value);
}

/** The list Settings shows, or `unavailable` when it could not be read. */
export type AskModelList<Model extends AskModelOption = AskModelOption> =
  { status: 'ok'; models: Model[] } | { status: 'unavailable' };

export type LlmapiModelList = AskModelList<LlmapiModelOption>;
