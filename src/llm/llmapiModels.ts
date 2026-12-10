/**
 * llmapi.ai's model list for Settings' LLM API dropdown (openspec
 * add-llmapi-ask-backend, design D6). Runs in main: the renderer's CSP allows
 * no outside origin, and provider I/O belongs to main.
 *
 *   GET https://api.llmapi.ai/v1/models   (public: no key, no user data)
 *     ├─ Ask: keep an entry when it is active, outputs text only, and at least
 *     │  one upstream supports tools AND streaming (166 of 406 on 2026-09-25),
 *     │  with the reasoning efforts it lists (benchmark-fast-ask-models D3)
 *     └─ matching: keep an active entry whose `kind` is "decision" (3 on
 *        2026-12-05; unify-ai-provider D7). Both lists share one cached read.
 *
 * The reply is untrusted JSON: every field is narrowed where it is read, and
 * strings and the entry count are capped. Anything unexpected reads as
 * `unavailable`, which Settings shows while keeping the saved choice. A
 * successful list is cached for an hour per process; a failure is not, so
 * reopening Settings tries again.
 */

import { decisionContextWindow } from './decisions/types.js';
import {
  isLlmapiEffort,
  LLMAPI_EFFORT_LEVELS,
  type AskModelList,
  type AskModelOption,
  type LlmapiEffort,
  type LlmapiModelList,
  type LlmapiModelOption,
} from '../shared/web/askBackends.js';
import { LLMAPI_ORIGIN } from './providers/llmapi.js';
import { createModelCatalog, type ModelCatalogOptions } from './modelCatalog.js';
export {
  MODEL_CATALOG_DEADLINE_MS as LLMAPI_MODELS_DEADLINE_MS,
  MODEL_CATALOG_CACHE_MS as LLMAPI_MODELS_CACHE_MS,
} from './modelCatalog.js';

export const LLMAPI_MODELS_URL = `${LLMAPI_ORIGIN}/v1/models`;
/** The contract's cap for a saved model id (setLlmSettings). */
const MAX_ID = 256;
const MAX_LABEL = 128;
const MAX_ENTRIES = 2_000;

/** One cached entry: an Ask model or a decision model. `use` stays in main; the lists drop it. */
type CatalogEntry = LlmapiModelOption & { use: 'ask' | 'decision' };

const catalog = createModelCatalog<CatalogEntry>(LLMAPI_MODELS_URL, (raw) => {
  const ask = parseModels(raw);
  const decision = parseDecisionModels(raw);
  if (ask === null || decision === null) return null;
  return [
    ...ask.map((model) => ({ ...model, use: 'ask' as const })),
    ...decision.map((model) => ({ ...model, reasoningLevels: [], use: 'decision' as const })),
  ];
});

export const resetLlmapiModelsCache = catalog.reset;

/** The Ask dropdown's models. */
export async function readLlmapiModels(opts?: ModelCatalogOptions): Promise<LlmapiModelList> {
  const list = await catalog.read(opts);
  if (list.status !== 'ok') return list;
  return { status: 'ok', models: list.models.filter((m) => m.use === 'ask').map(({ use: _use, ...model }) => model) };
}

/** The decision model dropdown's models (unify-ai-provider D7), from the same cached read. */
export async function readLlmapiDecisionModels(opts?: ModelCatalogOptions): Promise<AskModelList> {
  const list = await catalog.read(opts);
  if (list.status !== 'ok') return list;
  return {
    status: 'ok',
    models: list.models
      .filter((m) => m.use === 'decision')
      .map(({ id, name, family, deprecated, contextTokens }) => ({
        id,
        name,
        family,
        deprecated,
        ...decisionContextWindow(contextTokens),
      })),
  };
}

/** The active decision models (`kind: "decision"`), or null when the reply is not a model list at all. */
export function parseDecisionModels(raw: unknown): AskModelOption[] | null {
  const data = isRecord(raw) ? raw['data'] : undefined;
  if (!Array.isArray(data)) return null;
  const out: AskModelOption[] = [];
  const seen = new Set<string>();
  for (const entry of data) {
    if (out.length >= MAX_ENTRIES) break;
    if (!isRecord(entry) || entry['kind'] !== 'decision') continue;
    const id = typeof entry['id'] === 'string' ? entry['id'].trim() : '';
    if (id === '' || id.length > MAX_ID || seen.has(id)) continue;
    if (entry['deactivated_at'] !== undefined && entry['deactivated_at'] !== null) continue;
    seen.add(id);
    out.push({
      ...decisionContextWindow(entry['context_length']),
      id,
      name: label(entry['name']) ?? id.slice(0, MAX_LABEL),
      family: label(entry['family']) ?? 'Other',
      deprecated: entry['deprecated_at'] !== undefined && entry['deprecated_at'] !== null,
    });
  }
  return out;
}

/** The usable models, or null when the reply is not a model list at all. */
export function parseModels(raw: unknown): LlmapiModelOption[] | null {
  const data = isRecord(raw) ? raw['data'] : undefined;
  if (!Array.isArray(data)) return null;
  const out: LlmapiModelOption[] = [];
  const seen = new Set<string>();
  for (const entry of data) {
    if (out.length >= MAX_ENTRIES) break;
    // A decision model answers yes/no questions, not Ask (unify-ai-provider D7).
    if (!isRecord(entry) || entry['kind'] === 'decision') continue;
    const id = typeof entry['id'] === 'string' ? entry['id'].trim() : '';
    if (id === '' || id.length > MAX_ID || seen.has(id)) continue;
    if (entry['deactivated_at'] !== undefined && entry['deactivated_at'] !== null) continue;
    const architecture = isRecord(entry['architecture']) ? entry['architecture'] : {};
    const outputs = architecture['output_modalities'];
    if (!Array.isArray(outputs) || outputs.length !== 1 || outputs[0] !== 'text') continue;
    const providers = Array.isArray(entry['providers']) ? entry['providers'] : [];
    if (!providers.some((p) => isRecord(p) && p['tools'] === true && p['streaming'] === true)) continue;
    seen.add(id);
    out.push({
      id,
      name: label(entry['name']) ?? id.slice(0, MAX_LABEL),
      family: label(entry['family']) ?? 'Other',
      deprecated: entry['deprecated_at'] !== undefined && entry['deprecated_at'] !== null,
      reasoningLevels: reasoningLevels(entry['reasoning_levels']),
    });
  }
  return out;
}

/** The known effort names the gateway lists, deduplicated in its order; anything else is dropped. */
function reasoningLevels(value: unknown): LlmapiEffort[] {
  if (!Array.isArray(value)) return [];
  const out: LlmapiEffort[] = [];
  for (const level of value.slice(0, LLMAPI_EFFORT_LEVELS.length * 2)) {
    if (isLlmapiEffort(level) && !out.includes(level)) out.push(level);
  }
  return out;
}

function label(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed.slice(0, MAX_LABEL);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
