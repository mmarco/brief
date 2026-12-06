/**
 * The OpenAI account's models for Settings (unify-ai-provider D7). Runs in main with the usable OpenAI key (a saved key
 * wins over OPENAI_API_KEY); the key never reaches the window.
 *
 *   GET https://api.openai.com/v1/models   Authorization: Bearer <key>
 *     ├─ Ask: ids that start with `gpt-` or match `^o\d`, minus embedding, audio, image, moderation, search and
 *     │  decision models (the id names them)
 *     └─ matching: OPENAI_DECISION_MODELS that the account holds; the list does not flag decision support
 *
 * Without a usable key, or when the list cannot be read, both lists are unavailable and Settings shows the saved model
 * or the default. One successful read serves both lists for an hour; a read with another key, or after reset() (main
 * calls it on every key save or removal), reads again. A failure is not cached.
 */
import { OPENAI_DECISION_MODELS } from '../shared/web/decisionProviders.js';
import type { AskModelList, AskModelOption } from '../shared/web/askBackends.js';
import { MODEL_CATALOG_CACHE_MS, MODEL_CATALOG_DEADLINE_MS } from './modelCatalog.js';
import { OPENAI_ORIGIN } from './providers/openai.js';

export const OPENAI_MODELS_URL = `${OPENAI_ORIGIN}/v1/models`;
const NOT_ASK = /embedding|tts|transcribe|audio|realtime|image|search|moderation|-decisions/;
const MAX_ID = 256;
const MAX_ENTRIES = 2_000;

export interface OpenAiModelsOptions {
  /** The usable OpenAI key, read on each call. */
  apiKey: () => string | undefined;
  fetchImpl?: typeof fetch | undefined;
  deadlineMs?: number | undefined;
  now?: (() => number) | undefined;
}

export interface OpenAiModels {
  askModels(): Promise<AskModelList>;
  decisionModels(): Promise<AskModelList>;
  /** Forget the cached list: a key was saved or removed. */
  reset(): void;
}

export function createOpenAiModels(opts: OpenAiModelsOptions): OpenAiModels {
  const now = opts.now ?? Date.now;
  let cached: { at: number; key: string; ids: string[] } | null = null;

  const accountIds = async (): Promise<string[] | null> => {
    const key = opts.apiKey()?.trim() ?? '';
    if (key === '') return null;
    if (cached !== null && cached.key === key && now() - cached.at < MODEL_CATALOG_CACHE_MS) return cached.ids;
    try {
      const res = await (opts.fetchImpl ?? fetch)(OPENAI_MODELS_URL, {
        method: 'GET',
        headers: { accept: 'application/json', authorization: `Bearer ${key}` },
        redirect: 'error',
        signal: AbortSignal.timeout(opts.deadlineMs ?? MODEL_CATALOG_DEADLINE_MS),
      });
      if (!res.ok) {
        // The error body is not read: it can echo the key.
        void res.body?.cancel().catch(() => undefined);
        return null;
      }
      const ids = parseIds(await res.json());
      if (ids === null) return null;
      cached = { at: now(), key, ids };
      return ids;
    } catch {
      return null;
    }
  };

  return {
    async askModels() {
      const ids = await accountIds();
      if (ids === null) return { status: 'unavailable' };
      return { status: 'ok', models: ids.filter(isAskModel).map(option) };
    },
    async decisionModels() {
      const ids = await accountIds();
      if (ids === null) return { status: 'unavailable' };
      return { status: 'ok', models: OPENAI_DECISION_MODELS.filter((id) => ids.includes(id)).map(option) };
    },
    reset() {
      cached = null;
    },
  };
}

function isAskModel(id: string): boolean {
  return (id.startsWith('gpt-') || /^o\d/.test(id)) && !NOT_ASK.test(id);
}

function option(id: string): AskModelOption {
  return { id, name: id, family: id.startsWith('gpt-') ? 'GPT' : 'o-series', deprecated: false };
}

/** The model ids in the account's list, or null when the reply is not a model list. */
function parseIds(raw: unknown): string[] | null {
  const data = isRecord(raw) ? raw['data'] : undefined;
  if (!Array.isArray(data)) return null;
  const ids: string[] = [];
  for (const entry of data) {
    if (ids.length >= MAX_ENTRIES) break;
    const id = isRecord(entry) ? entry['id'] : undefined;
    if (typeof id !== 'string' || id === '' || id.length > MAX_ID || /\s/.test(id) || ids.includes(id)) continue;
    ids.push(id);
  }
  return ids;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
