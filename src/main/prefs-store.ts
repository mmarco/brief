/**
 * Persistent user preferences. Read and written from the Electron main
 * process; surfaced to the renderer through the `prefs:get` / `prefs:set`
 * IPC channels (registered in main/index.ts).
 *
 * Precedence is: preferences.json on disk → DEFAULT_PREFERENCES. The disk
 * file is the only place that gets written.
 *
 * The store is intentionally tiny — no schema migrations, no merge
 * semantics beyond "fill in missing fields with defaults." When the
 * Preferences shape changes, bump the file's `version` field and handle the
 * old shape in mergeDefaults. v1 `{contacts, notes}` became v2's
 * `full_disk_access`; v3 dropped the `mode` field when seed mode was
 * removed, and a stale `mode` key on disk is simply ignored; v23 dropped
 * the `contacts` and `calendars` permission keys.
 */

import {
  supportedPriorityReranker,
  type MatchingKind,
  type OpenRouterMatchingModel,
  type PriorityClassifierRoute,
  type PriorityRerankerRoute,
} from '../shared/web/types/settings';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  DEFAULT_LLM_SETTINGS,
  DEFAULT_PREFERENCES,
  type AskFeatureSettings,
  type LlmProviderId,
  type LlmSettings,
  type LlmSettingsPatch,
  type Preferences,
  type RecentEmoji,
  RECENT_EMOJI_LIMIT,
  type SetupPatch,
  type SetupState,
  SETUP_STATUSES,
  SETUP_STARTED_FROM,
} from '../shared/web/types.js';
import { SOURCE_DESCRIPTOR_KINDS, type SourceKind } from '../shared/web/sourceDescriptors.js';
import { ALLOWED_BACKFILL_DAYS, type AllowedBackfillDays } from '../shared/web/backfillWindow.js';
import { DEFAULT_ASK_SYSTEM_PROMPT, FORMER_ASK_SYSTEM_PROMPTS } from '../shared/web/askPrompt.js';
import { isAskBackendId, isLlmapiEffort, type AskBackendId } from '../shared/web/askBackends.js';
import { DECISION_PROVIDER_IDS, decisionProviderOf } from '../shared/web/decisionProviders.js';
import {
  DEFAULT_GROUP_SUGGESTION_INSTRUCTIONS,
  DEFAULT_GROUP_SUGGESTION_SETTINGS,
  type GroupSuggestionSettings,
  type GroupSuggestionSettingsPatch,
} from '../shared/web/contactGroupSuggestions.js';
import {
  DEFAULT_EMBEDDING_MODEL,
  RETIRED_EMBEDDING_MODEL_IDS,
  isEmbeddingModelId,
} from '../shared/web/embeddingModels.js';
import { SLACK_CUSTOM_NAME } from '../shared/web/sourceBody/slackEmoji.js';
import {
  AUTOMATIC_DOWNLOAD_SOURCES,
  AUTOMATIC_DOWNLOAD_LIMITS,
  type AutomaticDownloadOverrides,
  type AutomaticDownloadSource,
  type AutomaticDownloadLimit,
} from '../shared/web/messageAttachmentSize.js';

/**
 * Bumped to 2 when the permission keys moved from per-connector
 * (`contacts | notes`) to per-TCC-category (`contacts | calendars |
 * full_disk_access | automation`). v1 reads still work — `mergeDefaults`
 * detects the old shape and migrates the `notes` flag into
 * `full_disk_access`, then writes the upgraded file on the next save.
 */
// 4 (Increment 14) added the retired QMD preference; old files still read.
// 5 (Stage 2, D74) adds `llm`: one entry per feature that calls a model, with
// Anthropic as every default. A v4 file reads as those defaults, which is why
// mergeDefaults always returns a complete `llm` block: main and the renderer
// both read it without a fallback of their own.
// 7 (increment 12) adds `llm.queryFilters`, the local question-filter model;
// a v6 file reads as its defaults.
// 8 makes `llm.queryFilters.modelId` nullable (null = DEFAULT_QUERY_FILTER_MODEL,
// the rule Ask and Briefs already follow). Settings used to save the default as
// a literal tag, so a v7 file holding a former or the current default reads as
// null and follows the one local model from then on.
// 9 (unified-hybrid-retrieval) adds `llm.ask.sources` (relevance cutoff per
// embedding model, maximum source count; null = default) and `llm.askRerank`;
// a v8 file reads as their defaults.
// 10 (basic-rag-search) adds `features.ask` (default off), drops
// `llm.askRerank` and the per-model similarity cutoffs, caps
// `llm.ask.sources.maxSources` at 50, and maps a retired Qwen embedding
// selection to Nomic with `qwenRetired`. Older files read as those defaults.
// 11 (mcp-tool-ask) makes `llm.ask` {backend, models, systemPrompt}: a v10
// `provider: 'local'` reads as the Ollama backend and 'anthropic' as Claude,
// with the saved model in that backend's slot; `llm.queryFilters` (question
// filters are gone) and `llm.ask.sources` (no review step) are dropped; a saved
// former default Ask prompt reads as today's.
// 12 (ask-always-on) drops `features`: Ask is always on, and a saved
// `features.ask` is ignored and no longer written.
// 13 (refactor-reliability-foundation) drops `llm.briefs`: Briefs are retired,
// a saved entry is ignored and no longer written.
// 14 (integrate-hindsight-memory, since parked) added no field. The number
// stays so a file a memory-era build wrote is not read as newer than this one.
// 15 (replace-ollama-ask-with-bonsai) replaces the Ollama Ask backend with
// llama.cpp (Bonsai): a saved `ollama` backend, or a pre-v11 `local`
// provider, reads as `llamacpp` with its default model; the saved Ollama tag
// names nothing llama-server serves, so it is dropped.
// 16 (add-llmapi-ask-backend) adds `llm.ask.models.llmapi`, the llmapi.ai
// gateway's model; a v15 file reads with none saved (the gateway default).
// An older build reads a saved `llmapi` backend as unavailable and uses Claude.
// 17 (benchmark-fast-ask-models) adds `llm.ask.efforts.llmapi`, the reasoning
// effort for the LLM API model; a v16 file reads as null (none chosen). A
// change of LLM API model clears it, so a level never outlives its model.
// 18 (self-contained-mac-install D6) adds `setup`, first-run Setup's status, checked sources and import window; a v17
// file reads as null (never recorded), and an invalid entry reads as null too.
// 19 (refresh-people-and-suggest-groups D3) adds `people.groupSuggestions`: automatic Group analysis, its own grouping
// prompt and the route the user enabled it for. A v18 file reads as off with the shipped prompt and no consent.
// 20 (add-emoji-reactions-and-picker D7) adds `recentEmoji`, the emoji picker's recent list. A v19 file reads as an
// empty list, and an invalid entry is dropped.
// 21 (add-inbox-priorities D2) adds `llm.priorityMatching`, the Priority matching switch, on by default. A v20 file
// reads it as on, and a value that is not a boolean reads as on too.
// 22 (unify-ai-provider D2) adds `llm.decisionModels`, the decision model per provider that has one, and
// `llm.ask.models.openai`. A v21 file reads both as null (the provider's default) and keeps `ask.backend` as the one
// AI provider: a profile on Claude or Bonsai keeps it, and matching reads as unavailable. An empty entry reads as null.
// 23 (rebuild-priority-shortlist) separates the two matching routes from Ask and requires a new disclosure acceptance.
// 23 also (add-browser-session-sources task 17.10) drops `permissions.contacts` and `permissions.calendars`: the Apple sources
// read iCloud in the browser and ask macOS for nothing. The drop does not depend on the version: a file reads without
// them, and the next save omits them.
// 24 (simplify-ai-provider-settings D1, D5, D9) makes `llm.ask.backend` the one vendor for Ask and matching. It
// replaces `priorityReranker` and `priorityClassifier` with `matchingModels` (one Matching model per vendor, null = the
// vendor's default; OpenRouter stores the kind with the model) and `shortlistModel` (OpenRouter only). A v23 classifier
// moves to the vendor's slot only when its provider is the vendor, and a v23 reranker becomes the Shortlist model only on
// OpenRouter. The matching switch and consent read as on (default-on-matching-at-upgrade). Bonsai (`llamacpp`) and the older `ollama` and `local` read as the Ollama
// vendor with no Ollama model saved. A version 23 build reads a saved `ollama` backend as Bonsai (`llamacpp`).
// 25 adds sparse per-source automatic attachment download limits.
// 26 reserves file analysis consent for the profile's atomic usage and policy store.
// Upgrades never infer approval from existing Ask settings.
const PREFS_VERSION = 26;
/** From this version `llm` stores a Matching model per vendor, not the two matching routes. */
const VENDOR_MATCHING_VERSION = 24;
/** From this version `llm.ask` stores a backend, not a provider. */
const ASK_BACKEND_VERSION = 11;

interface OnDiskShape extends Preferences {
  version: number;
}

/** v1 (Inc 6 shipped) permissions shape. Read only — never written. */
interface V1Permissions {
  notes?: unknown;
}

/**
 * Read preferences from disk. If the file is missing, malformed, or has
 * an unknown version, return DEFAULT_PREFERENCES — never throw. A
 * corrupt prefs file should not crash boot.
 */
export function readPrefs(prefsPath: string): Preferences {
  if (!existsSync(prefsPath)) return DEFAULT_PREFERENCES;
  try {
    const raw = readFileSync(prefsPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<OnDiskShape>;
    return mergeDefaults(parsed);
  } catch {
    // Malformed JSON, unreadable, etc. The user can re-set in Settings.
    return UNREADABLE_PREFERENCES;
  }
}

/**
 * The version a preferences file stores, or null when the file is missing, cannot be read or stores no version. Read it
 * before anything saves the file: a save writes the current version.
 */
export function storedPrefsVersion(prefsPath: string): number | null {
  if (!existsSync(prefsPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(prefsPath, 'utf-8')) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const version = (parsed as { version?: unknown }).version;
    return typeof version === 'number' ? version : null;
  } catch {
    return null;
  }
}

/**
 * True for a version 23 or older file: its first start turns the matching switch, consent and both Slack history
 * choices on once (default-on-matching-at-upgrade).
 */
export function isUpgradeVersion(version: number | null): boolean {
  return version !== null && version > 0 && version < VENDOR_MATCHING_VERSION;
}

/**
 * The defaults for a file that exists but cannot be read. Such a profile is not fresh (D7), so it never reads as
 * matching consent given: saved keys must not start background sends by themselves.
 */
const UNREADABLE_PREFERENCES: Preferences = {
  ...DEFAULT_PREFERENCES,
  llm: { ...DEFAULT_LLM_SETTINGS, priorityMatchingConsent: false },
};

/**
 * Write preferences to disk. Returns the value as written so callers can
 * round-trip without a separate read.
 */
export function writePrefs(prefsPath: string, prefs: Preferences): Preferences {
  const payload: OnDiskShape = { version: PREFS_VERSION, ...prefs };
  writeFileSync(prefsPath, JSON.stringify(payload, null, 2), 'utf-8');
  return prefs;
}

/**
 * Per-call patch shape. `permissions` is allowed to be a partial of
 * the underlying record so callers can update one connector's state
 * without re-stating the others.
 */
export interface PreferencesPatch {
  automaticDownloads?: AutomaticDownloadOverrides;
  permissions?: Partial<Preferences['permissions']>;
  /**
   * Pass `true` to set the boot-time FDA-check flag. Pass `false` (or
   * omit) to clear it. The clear path is what the boot-time evaluator
   * uses after consuming the flag.
   */
  fda_check_pending?: boolean;
  /** Internal model controller only; renderer patches are filtered at IPC. */
  sourceEmbeddings?: Preferences['sourceEmbeddings'];
  /**
   * Per-feature LLM settings (D74). Each feature patches on its own, so a
   * Settings save that changes Ask's model leaves the Briefs entry alone.
   */
  llm?: LlmSettingsPatch;
  /** The whole recent emoji list. Main normalizes it: valid entries, no repeats, at most RECENT_EMOJI_LIMIT. */
  recentEmoji?: RecentEmoji[];
}

/**
 * Apply a partial update on top of the on-disk prefs. Returns the
 * merged result. Caller-supplied fields win.
 */
export function updatePrefs(prefsPath: string, patch: PreferencesPatch): Preferences {
  const current = readPrefs(prefsPath);
  const automaticDownloads =
    patch.automaticDownloads === undefined
      ? (current.automaticDownloads ?? {})
      : validateAutomaticDownloads(patch.automaticDownloads);
  const merged: Preferences = {
    permissions: { ...current.permissions, ...(patch.permissions ?? {}) },
    automaticDownloads,
  };
  if (patch.fda_check_pending === true) {
    merged.fda_check_pending = true;
  } else if (patch.fda_check_pending === false) {
    // Explicitly clear (omit the field on the merged shape).
  } else if (current.fda_check_pending === true) {
    merged.fda_check_pending = true;
  }
  merged.sourceEmbeddings = patch.sourceEmbeddings ??
    current.sourceEmbeddings ?? {
      enabled: false,
      selectedModel: DEFAULT_EMBEDDING_MODEL,
      activeModel: null,
      pendingModel: null,
    };
  merged.llm = mergeLlm(current.llm ?? DEFAULT_LLM_SETTINGS, patch.llm);
  merged.setup = current.setup ?? null;
  merged.people = current.people ?? { groupSuggestions: DEFAULT_GROUP_SUGGESTION_SETTINGS };
  merged.recentEmoji = readRecentEmoji(patch.recentEmoji ?? current.recentEmoji);
  return writePrefs(prefsPath, merged);
}

/**
 * Put one chosen emoji first in the recent list (brief:addRecentEmoji) and return the list. An earlier entry for the
 * same emoji is removed, and the list stops at RECENT_EMOJI_LIMIT. A custom emoji is the same only in the same account.
 */
export function addRecentEmoji(prefsPath: string, entry: RecentEmoji): RecentEmoji[] {
  const valid = recentEmojiEntry(entry);
  if (!valid) throw new Error('invalid-recent-emoji');
  const current = readPrefs(prefsPath);
  const recentEmoji = readRecentEmoji([valid, ...(current.recentEmoji ?? [])]);
  writePrefs(prefsPath, { ...current, recentEmoji });
  return recentEmoji;
}

/** The longest emoji character sequence a recent entry keeps (a ZWJ sequence with skin tones is about 15 units). */
const RECENT_CHAR_MAX = 64;

/** One stored entry in its exact shape, or null when it is not a valid entry. */
function recentEmojiEntry(raw: unknown): RecentEmoji | null {
  if (!raw || typeof raw !== 'object') return null;
  const keys = Object.keys(raw).sort().join(',');
  const r = raw as Record<string, unknown>;
  if (keys === 'char')
    return typeof r.char === 'string' && r.char.length > 0 && r.char.length <= RECENT_CHAR_MAX
      ? { char: r.char }
      : null;
  if (keys === 'accountId,custom')
    return typeof r.custom === 'string' &&
      SLACK_CUSTOM_NAME.test(r.custom) &&
      typeof r.accountId === 'string' &&
      r.accountId.length > 0 &&
      r.accountId.length <= 512
      ? { custom: r.custom, accountId: r.accountId }
      : null;
  return null;
}

/** The recent list as stored: valid entries only, the first of each repeat, at most RECENT_EMOJI_LIMIT. */
function readRecentEmoji(raw: unknown): RecentEmoji[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: RecentEmoji[] = [];
  for (const item of raw) {
    const entry = recentEmojiEntry(item);
    if (!entry) continue;
    const key = 'char' in entry ? `c:${entry.char}` : `s:${entry.accountId}:${entry.custom}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
    if (out.length === RECENT_EMOJI_LIMIT) break;
  }
  return out;
}

/**
 * Apply a partial Setup update (brief:updateSetup) and return the whole Setup. The first update of a profile with none
 * recorded starts a pending Setup with nothing checked and no import window, started from where the patch says
 * ('first-run' by default); later updates keep that origin.
 */
export function updateSetup(prefsPath: string, patch: SetupPatch, now: () => number = Date.now): SetupState {
  const current = readPrefs(prefsPath);
  const base: SetupState = current.setup ?? {
    status: 'pending',
    checked: [],
    importWindow: null,
    updatedAt: 0,
    startedFrom: patch.startedFrom ?? 'first-run',
  };
  const setup = readSetup({
    status: patch.status ?? base.status,
    checked: patch.checked ?? base.checked,
    importWindow: patch.importWindow !== undefined ? patch.importWindow : base.importWindow,
    updatedAt: now(),
    startedFrom: base.startedFrom,
  });
  if (!setup) throw new Error('invalid-setup');
  writePrefs(prefsPath, { ...current, setup });
  return setup;
}

function mergeDefaults(parsed: Partial<OnDiskShape> | null | undefined): Preferences {
  if (!parsed || typeof parsed !== 'object') return UNREADABLE_PREFERENCES;

  // v1 used per-connector keys (contacts | notes). v2 uses per-TCC-category
  // keys. The Notes connector was the only consumer of the v1 `notes` key,
  // and FDA covers it, so `notes` migrates into `full_disk_access`. v23
  // drops the `contacts` and `calendars` keys: they are not read, so the
  // next save does not write them.
  const incoming = (parsed.permissions ?? {}) as Partial<Preferences['permissions']> & V1Permissions;

  const v1NotesMigrated =
    incoming.full_disk_access === undefined && incoming.notes !== undefined ? validPerm(incoming.notes) : undefined;

  const fdaCheckPending = parsed.fda_check_pending === true;
  const sourceEmbeddings = readSourceEmbeddings(parsed.sourceEmbeddings);
  const llm = readLlm(parsed.llm, typeof parsed.version === 'number' ? parsed.version : 0);

  return {
    automaticDownloads: readAutomaticDownloads(parsed.automaticDownloads),
    permissions: {
      full_disk_access:
        validPerm(incoming.full_disk_access) ?? v1NotesMigrated ?? DEFAULT_PREFERENCES.permissions.full_disk_access,
      automation: validPerm(incoming.automation) ?? DEFAULT_PREFERENCES.permissions.automation,
    },
    ...(fdaCheckPending ? { fda_check_pending: true } : {}),
    sourceEmbeddings,
    llm,
    setup: readSetup(parsed.setup),
    people: {
      groupSuggestions: readGroupSuggestions(
        (parsed.people as { groupSuggestions?: unknown } | undefined)?.groupSuggestions,
      ),
    },
    recentEmoji: readRecentEmoji(parsed.recentEmoji),
  };
}

function readAutomaticDownloads(raw: unknown): AutomaticDownloadOverrides {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: AutomaticDownloadOverrides = {};
  for (const source of AUTOMATIC_DOWNLOAD_SOURCES) {
    const value = (raw as Record<string, unknown>)[source];
    if (AUTOMATIC_DOWNLOAD_LIMITS.some((limit) => limit === value) && value !== 25)
      result[source] = value as AutomaticDownloadLimit;
  }
  return result;
}

function validateAutomaticDownloads(raw: AutomaticDownloadOverrides): AutomaticDownloadOverrides {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid-automatic-downloads');
  for (const [source, limit] of Object.entries(raw))
    if (
      !AUTOMATIC_DOWNLOAD_SOURCES.includes(source as AutomaticDownloadSource) ||
      !AUTOMATIC_DOWNLOAD_LIMITS.some((allowed) => allowed === limit)
    )
      throw new Error('invalid-automatic-downloads');
  return readAutomaticDownloads(raw);
}

/** Stored Group suggestion settings; enablement never reads as on without a consented route. */
function readGroupSuggestions(raw: unknown): GroupSuggestionSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_GROUP_SUGGESTION_SETTINGS;
  const row = raw as Record<string, unknown>;
  const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);
  const consentedRoute =
    typeof row.consentedRoute === 'string' && row.consentedRoute.trim() !== '' ? row.consentedRoute.trim() : null;
  const instructions =
    typeof row.instructions === 'string' && row.instructions.trim() !== ''
      ? row.instructions
      : DEFAULT_GROUP_SUGGESTION_INSTRUCTIONS;
  return {
    enabled: row.enabled === true && consentedRoute !== null,
    instructions,
    instructionsRevision: count(row.instructionsRevision),
    consentedRoute,
    generation: count(row.generation),
  };
}

/**
 * Save People › Group suggestions (D3). Enabling needs the current route fingerprint; a blank prompt is refused and the
 * committed prompt stays. Every save advances `generation`, which fences late completions; a saved prompt also
 * advances `instructionsRevision`. Saving while disabled never enables.
 */
export function updateGroupSuggestionSettings(
  prefsPath: string,
  patch: GroupSuggestionSettingsPatch,
): GroupSuggestionSettings {
  const current = readPrefs(prefsPath);
  const base = current.people?.groupSuggestions ?? DEFAULT_GROUP_SUGGESTION_SETTINGS;
  const next: GroupSuggestionSettings = { ...base };
  if (patch.enabled === true) {
    const route = patch.consentedRoute?.trim() ?? '';
    if (route === '') throw new Error('route-consent-required');
    next.enabled = true;
    next.consentedRoute = route;
  } else if (patch.enabled === false) {
    next.enabled = false;
  }
  const instructions = patch.resetInstructions === true ? DEFAULT_GROUP_SUGGESTION_INSTRUCTIONS : patch.instructions;
  if (instructions !== undefined) {
    if (instructions.trim() === '') throw new Error('instructions-required');
    if (instructions !== base.instructions) {
      next.instructions = instructions;
      next.instructionsRevision = base.instructionsRevision + 1;
    }
  }
  next.generation = base.generation + 1;
  writePrefs(prefsPath, { ...current, people: { groupSuggestions: next } });
  return next;
}

/** A stored Setup, or null when there is none or its status is unknown; unknown sources and windows are dropped. */
function readSetup(raw: unknown): SetupState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const status = SETUP_STATUSES.find((s) => s === row.status);
  if (!status) return null;
  const checked: SourceKind[] = [];
  for (const kind of Array.isArray(row.checked) ? row.checked : [])
    if (SOURCE_DESCRIPTOR_KINDS.includes(kind as SourceKind) && !checked.includes(kind as SourceKind))
      checked.push(kind as SourceKind);
  const importWindow = ALLOWED_BACKFILL_DAYS.find((days) => days === row.importWindow) ?? null;
  const updatedAt = typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? row.updatedAt : 0;
  // Older records predate the field: they were first-run Setups.
  const startedFrom = SETUP_STARTED_FROM.find((from) => from === row.startedFrom) ?? 'first-run';
  return { status, checked, importWindow: importWindow as AllowedBackfillDays | null, updatedAt, startedFrom };
}

function readSourceEmbeddings(raw: unknown): NonNullable<Preferences['sourceEmbeddings']> {
  const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const selectedModel = isEmbeddingModelId(row.selectedModel) ? row.selectedModel : DEFAULT_EMBEDDING_MODEL;
  const activeModel = isEmbeddingModelId(row.activeModel) ? row.activeModel : null;
  const pendingModel = isEmbeddingModelId(row.pendingModel) ? row.pendingModel : null;
  // Qwen3-Embedding 8B is retired (v10): its selection reads as Nomic, disabled, with a notice.
  const qwenRetired =
    row.qwenRetired === true ||
    [row.selectedModel, row.activeModel, row.pendingModel].some(
      (id) => typeof id === 'string' && RETIRED_EMBEDDING_MODEL_IDS.includes(id),
    );
  return {
    enabled: row.enabled === true && activeModel !== null,
    selectedModel,
    activeModel,
    pendingModel,
    ...(qwenRetired && !(row.enabled === true && activeModel !== null) ? { qwenRetired: true } : {}),
  };
}

/**
 * The LLM block as stored, with every field validated against the defaults.
 *
 * A v4 file has no `llm` key at all, an older build may have written a
 * provider or backend this build does not know, and a user could hand-edit
 * the file. Any of those reads as the default for that one field rather than
 * throwing: the rule the rest of this store already follows.
 */
function readLlm(raw: unknown, version = PREFS_VERSION): LlmSettings {
  const parsed = (raw ?? {}) as Partial<Record<keyof LlmSettings | 'priorityReranker' | 'priorityClassifier', unknown>>;
  const ask = readAsk((parsed.ask ?? {}) as Record<string, unknown>, version);
  const decisionModels = readDecisionModels(parsed.decisionModels);
  const matching =
    version >= VENDOR_MATCHING_VERSION
      ? {
          matchingModels: readMatchingModels(parsed.matchingModels),
          shortlistModel: readShortlistModel(parsed.shortlistModel),
        }
      : upgradeMatching(parsed, version, ask.backend, decisionModels);
  // The upgrade to v24 turns the matching switch and consent on once, whatever was saved (owner decision 2026-12-12,
  // default-on-matching-at-upgrade). The next save writes v24, so a later choice of the user's persists. A file without
  // a version (read as 0) is not an upgrade from a known version and keeps consent off, like an unreadable file (D7).
  const upgrade = isUpgradeVersion(version);
  // A saved `briefs` entry (v12 and older) is ignored: Briefs are retired.
  return {
    ask,
    // A value that is not a boolean reads as on (v21).
    priorityMatching: upgrade
      ? true
      : typeof parsed.priorityMatching === 'boolean'
        ? parsed.priorityMatching
        : DEFAULT_LLM_SETTINGS.priorityMatching,
    // v21 and older have no decision models: each provider uses its default (v22).
    decisionModels,
    ...matching,
    // From v24 the stored value stays. Anything but true reads as not given.
    priorityMatchingConsent: upgrade || parsed.priorityMatchingConsent === true,
  };
}

/**
 * The v24 matching fields from a v23 or older file (D9). The stored classifier moves to the vendor's slot only when
 * its provider is the vendor; a v22 explicit decision choice for the vendor counts as that classifier, as v23 read it.
 * The stored reranker becomes the Shortlist model only on OpenRouter. Everything else reads as the vendor's default.
 */
function upgradeMatching(
  parsed: Partial<Record<string, unknown>>,
  version: number,
  vendor: AskBackendId,
  decisionModels: LlmSettings['decisionModels'],
): Pick<LlmSettings, 'matchingModels' | 'shortlistModel'> {
  const oldProvider = decisionProviderOf(vendor);
  const oldChoice = oldProvider === null ? null : decisionModels[oldProvider];
  const classifier: PriorityClassifierRoute | null =
    version < 23
      ? oldProvider !== null && oldChoice !== null
        ? { provider: oldProvider, kind: 'decision', model: oldChoice }
        : null
      : parsePriorityClassifier(parsed.priorityClassifier);
  const matchingModels = { ...DEFAULT_LLM_SETTINGS.matchingModels };
  if (classifier !== null && classifier.provider === vendor) {
    if (classifier.provider === 'openrouter')
      matchingModels.openrouter = { id: classifier.model, kind: classifier.kind };
    else matchingModels[classifier.provider] = classifier.model;
  }
  const reranker = version < 23 ? null : parsePriorityReranker(parsed.priorityReranker);
  return { matchingModels, shortlistModel: vendor === 'openrouter' && reranker !== null ? reranker.model : null };
}

/** v24 Matching models: an invalid entry reads as null, the vendor's default. */
function readMatchingModels(raw: unknown): LlmSettings['matchingModels'] {
  const stored = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    openrouter: readOpenRouterMatchingModel(stored['openrouter']),
    anthropic: validModelId(stored['anthropic']),
    openai: validModelId(stored['openai']),
    ollama: validOllamaModel(stored['ollama']) ?? null,
    llmapi: validModelId(stored['llmapi']),
  };
}

function readOpenRouterMatchingModel(raw: unknown): OpenRouterMatchingModel | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const id = validModelId(row.id);
  const kind = (['decision', 'chat'] as const satisfies readonly MatchingKind[]).find((k) => k === row.kind);
  return id !== null && kind !== undefined ? { id, kind } : null;
}

/** v24 Shortlist model: a supported OpenRouter rerank model, or null for the default. */
function readShortlistModel(raw: unknown): string | null {
  const model = validModelId(raw);
  return model !== null && supportedPriorityReranker(model) ? model : null;
}

/** A v23 reranker route, read only to upgrade it. */
function parsePriorityReranker(raw: unknown): PriorityRerankerRoute | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const model = validModelId(row.model);
  return row.provider === 'openrouter' && model !== null && supportedPriorityReranker(model)
    ? { provider: 'openrouter', model }
    : null;
}

/** A v23 classifier route, read only to upgrade it. */
function parsePriorityClassifier(raw: unknown): PriorityClassifierRoute | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const model = validModelId(row.model);
  if (model === null) return null;
  if (row.kind === 'decision' && DECISION_PROVIDER_IDS.includes(row.provider as (typeof DECISION_PROVIDER_IDS)[number]))
    return { provider: row.provider as (typeof DECISION_PROVIDER_IDS)[number], kind: 'decision', model };
  if (row.kind === 'chat' && (row.provider === 'openrouter' || row.provider === 'anthropic'))
    return { provider: row.provider, kind: 'chat', model };
  return null;
}

function readDecisionModels(raw: unknown): LlmSettings['decisionModels'] {
  const stored = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const models = { ...DEFAULT_LLM_SETTINGS.decisionModels };
  for (const id of DECISION_PROVIDER_IDS) models[id] = validModelId(stored[id]);
  return models;
}

function readAsk(ask: Record<string, unknown>, version: number): AskFeatureSettings {
  const prompt = typeof ask['systemPrompt'] === 'string' ? ask['systemPrompt'] : '';
  // An empty prompt would send the model no instructions at all, and a former
  // default describes the old <source> flow: both read as today's default.
  const systemPrompt =
    prompt.trim().length > 0 && !FORMER_ASK_SYSTEM_PROMPTS.includes(prompt) ? prompt : DEFAULT_ASK_SYSTEM_PROMPT;
  const models = { ...DEFAULT_LLM_SETTINGS.ask.models };
  const storedEfforts = (ask['efforts'] ?? {}) as Record<string, unknown>;
  const efforts = { llmapi: isLlmapiEffort(storedEfforts['llmapi']) ? storedEfforts['llmapi'] : null };
  if (version < ASK_BACKEND_VERSION) {
    // A saved local model is not an installed Ollama model this build knows: none is saved (D5).
    if (validProvider(ask['provider']) === 'local') return { backend: 'ollama', models, efforts, systemPrompt };
    models.anthropic = validModelId(ask['modelId']);
    return { backend: 'anthropic', models, efforts, systemPrompt };
  }
  const stored = (ask['models'] ?? {}) as Record<string, unknown>;
  models.anthropic = validModelId(stored['anthropic']);
  models.llmapi = validModelId(stored['llmapi']);
  models.openrouter = validModelId(stored['openrouter']);
  models.openai = validModelId(stored['openai']);
  // Before v24 the slot held a Bonsai file name or an old Ollama tag: neither is kept (D5).
  models.ollama = version >= VENDOR_MATCHING_VERSION ? (validOllamaModel(stored['ollama']) ?? null) : null;
  const saved = ask['backend'];
  // Bonsai (v15 to v23) and the older Ollama and local backends read as the Ollama vendor (D5).
  if (saved === 'llamacpp' || saved === 'ollama' || saved === 'local')
    return { backend: 'ollama', models, efforts, systemPrompt };
  if (isAskBackendId(saved)) return { backend: saved, models, efforts, systemPrompt };
  return {
    // A missing or unknown saved vendor reads as the default vendor; an unknown one keeps a note for Settings.
    backend: DEFAULT_LLM_SETTINGS.ask.backend,
    models,
    efforts,
    systemPrompt,
    ...(typeof saved === 'string' && saved.trim() !== '' ? { unavailableBackend: saved.trim().slice(0, 64) } : {}),
  };
}

/** Patch one feature at a time; an absent field keeps its current value. */
function mergeLlm(current: LlmSettings, patch: PreferencesPatch['llm']): LlmSettings {
  const models = { ...current.ask.models };
  for (const [id, value] of Object.entries(patch?.ask?.models ?? {})) {
    if (!isAskBackendId(id)) continue;
    // null means "back to the default"; an invalid Ollama model name keeps the current one.
    if (value === null || value === undefined) models[id] = null;
    else if (id === 'ollama') models.ollama = validOllamaModel(value) ?? current.ask.models.ollama;
    else models[id] = validModelId(value);
  }
  // A new LLM API model clears its effort (the level was chosen for the old one);
  // an explicit effort in the same patch wins.
  const patchedEffort =
    patch?.ask?.efforts !== undefined && 'llmapi' in patch.ask.efforts ? (patch.ask.efforts.llmapi ?? null) : undefined;
  const llmapiEffort =
    patchedEffort !== undefined
      ? patchedEffort
      : models.llmapi !== current.ask.models.llmapi
        ? null
        : current.ask.efforts.llmapi;
  return readLlm({
    ask: {
      backend: patch?.ask?.backend ?? current.ask.backend,
      models,
      efforts: { llmapi: llmapiEffort },
      systemPrompt: patch?.ask?.systemPrompt ?? current.ask.systemPrompt,
    },
    priorityMatching: patch?.priorityMatching ?? current.priorityMatching,
    decisionModels: mergeDecisionModels(current.decisionModels, patch?.decisionModels),
    matchingModels: { ...current.matchingModels, ...definedEntries(patch?.matchingModels) },
    // null means "back to Voyage 2.5 Lite".
    shortlistModel: patch?.shortlistModel !== undefined ? patch.shortlistModel : current.shortlistModel,
    // A vendor change never changes consent (D8): one tick covers whichever vendor is selected.
    priorityMatchingConsent: patch?.priorityMatchingConsent ?? current.priorityMatchingConsent,
  });
}

/** The patch's named entries; null means "back to that vendor's default", and an absent vendor keeps its model. */
function definedEntries<T extends object>(patch: Partial<T> | undefined): Partial<T> {
  return Object.fromEntries(Object.entries(patch ?? {}).filter(([, value]) => value !== undefined)) as Partial<T>;
}

/** null means "back to the provider's default"; an absent provider keeps its model. */
function mergeDecisionModels(
  current: LlmSettings['decisionModels'],
  patch: Partial<LlmSettings['decisionModels']> | undefined,
): LlmSettings['decisionModels'] {
  const models = { ...current };
  for (const id of DECISION_PROVIDER_IDS) {
    const value = patch?.[id];
    if (value !== undefined) models[id] = value;
  }
  return models;
}

/**
 * An installed Ollama model name, such as `qwen3:14b`. Printable, no whitespace, at most 128 characters.
 */
function validOllamaModel(v: unknown): string | undefined {
  return typeof v === 'string' && /^[^\s\p{C}]{1,128}$/u.test(v.trim()) ? v.trim() : undefined;
}

function validProvider(v: unknown): LlmProviderId | undefined {
  return v === 'anthropic' || v === 'local' ? v : undefined;
}

/** null means "the provider's default model"; so does any non-string. */
function validModelId(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

function validPerm(v: unknown): 'unprompted' | 'granted' | 'denied' | undefined {
  return v === 'unprompted' || v === 'granted' || v === 'denied' ? v : undefined;
}
